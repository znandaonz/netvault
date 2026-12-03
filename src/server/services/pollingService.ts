import type Database from 'better-sqlite3';
import {serverConfig} from '../config.ts';
import {
  defaultDeviceCollector,
  type CollectedDeviceData,
  type DecryptedCredentials,
  type DeviceCollectorFn,
  type DeviceRecordForPoll,
} from '../collectors/deviceCollector.ts';
import {decryptSecret} from './cryptoVault.ts';
import {computeConfigHash} from './diffService.ts';
import {evaluateAndRecordDrift} from './driftService.ts';

export interface PollDeviceOptions {
  triggerType?: 'scheduled' | 'manual';
  captureBackup?: boolean;
  collector?: DeviceCollectorFn;
  timeoutMs?: number;
}

export interface PollDeviceResult {
  deviceId: number;
  hostname: string;
  status: 'online' | 'warning' | 'critical' | 'unreachable';
  reachability: string;
  cpuPct: number;
  memoryPct: number;
  backupCreated: boolean;
  driftStatus: 'IN SYNC' | 'DRIFTED' | 'NO GOLDEN SET';
  alertsTriggered: number;
  errorMessage: string | null;
}

interface RawDeviceRow extends DeviceRecordForPoll {
  username_enc: string;
  password_enc: string;
  enable_secret_enc: string;
  snmp_community_enc: string;
  polling_enabled: number;
}

function getSystemThresholds(db: Database.Database): {
  cpuThreshold: number;
  memoryThreshold: number;
  pollIntervalSeconds: number;
} {
  const rows = db.prepare('SELECT key, value FROM system_settings').all() as Array<{
    key: string;
    value: string;
  }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    cpuThreshold: Number(map.get('cpu_alert_threshold')) || serverConfig.cpuAlertThreshold,
    memoryThreshold: Number(map.get('memory_alert_threshold')) || serverConfig.memoryAlertThreshold,
    pollIntervalSeconds:
      Number(map.get('poll_interval_seconds')) || serverConfig.pollIntervalSeconds,
  };
}

function upsertOpenAlert(
  db: Database.Database,
  deviceId: number,
  metricType: 'cpu' | 'memory' | 'interface_down' | 'poll_timeout' | 'config_drift',
  severity: 'warning' | 'critical',
  message: string,
  metricValue: number | null,
  thresholdValue: number | null,
): boolean {
  const existing = db
    .prepare(
      "SELECT id FROM alerts WHERE device_id = ? AND metric_type = ? AND status = 'open' LIMIT 1",
    )
    .get(deviceId, metricType) as {id: number} | undefined;

  if (existing) {
    db.prepare(
      'UPDATE alerts SET severity = ?, message = ?, metric_value = ?, threshold_value = ? WHERE id = ?',
    ).run(severity, message, metricValue, thresholdValue, existing.id);
    return false;
  }

  db.prepare(
    `INSERT INTO alerts (device_id, metric_type, severity, message, metric_value, threshold_value, status)
     VALUES (?, ?, ?, ?, ?, ?, 'open')`,
  ).run(deviceId, metricType, severity, message, metricValue, thresholdValue);
  return true;
}

function safeDecryptCredentials(row: RawDeviceRow): DecryptedCredentials {
  const key = serverConfig.credentialEncryptionKey;
  const tryDecrypt = (val: string) => {
    if (!val) return '';
    try {
      return decryptSecret(val, key);
    } catch {
      return '';
    }
  };
  return {
    username: tryDecrypt(row.username_enc),
    password: tryDecrypt(row.password_enc),
    enableSecret: tryDecrypt(row.enable_secret_enc),
    snmpCommunity: tryDecrypt(row.snmp_community_enc),
  };
}

export async function pollSingleDevice(
  db: Database.Database,
  deviceId: number,
  options: PollDeviceOptions = {},
): Promise<PollDeviceResult> {
  const row = db
    .prepare(
      `SELECT d.id, d.hostname, d.ip_address, d.vendor, d.site, d.ssh_port, d.snmp_port,
              d.collector_mode, d.simulation_profile, d.username_enc, d.password_enc,
              d.enable_secret_enc, d.snmp_community_enc, d.polling_enabled,
              (SELECT uptime_seconds FROM telemetry_samples WHERE device_id = d.id ORDER BY polled_at DESC, id DESC LIMIT 1) as last_uptime_seconds
       FROM devices d WHERE d.id = ?`,
    )
    .get(deviceId) as RawDeviceRow | undefined;

  if (!row) {
    throw new Error(`Device ${deviceId} not found`);
  }

  const collector = options.collector ?? defaultDeviceCollector;
  const timeoutMs = options.timeoutMs ?? serverConfig.pollTimeoutMs;
  const triggerType = options.triggerType ?? 'scheduled';
  const thresholds = getSystemThresholds(db);
  const credentials = safeDecryptCredentials(row);

  let collected: CollectedDeviceData;
  try {
    collected = await Promise.race([
      collector(row, credentials, timeoutMs),
      new Promise<CollectedDeviceData>((_, reject) =>
        setTimeout(() => reject(new Error(`Collector exceeded ${timeoutMs}ms timeout`)), timeoutMs + 250),
      ),
    ]);
  } catch (err) {
    collected = {
      reachability: 'timeout',
      cpuPct: 0,
      memoryPct: 0,
      uptimeSeconds: 0,
      interfaces: [],
      runningConfig: null,
      pollDurationMs: timeoutMs,
      errorMessage: err instanceof Error ? err.message : 'Unknown collector failure',
    };
  }

  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO telemetry_samples (
      device_id, cpu_pct, memory_pct, uptime_seconds, interfaces_json,
      poll_duration_ms, reachability, error_message, polled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    collected.cpuPct,
    collected.memoryPct,
    collected.uptimeSeconds,
    JSON.stringify(collected.interfaces),
    collected.pollDurationMs,
    collected.reachability,
    collected.errorMessage,
    nowIso,
  );

  let alertsTriggered = 0;
  let newStatus: 'online' | 'warning' | 'critical' | 'unreachable' = 'online';

  if (collected.reachability !== 'ok') {
    newStatus = 'unreachable';
    if (
      upsertOpenAlert(
        db,
        row.id,
        'poll_timeout',
        'critical',
        collected.errorMessage || `Device ${row.hostname} failed reachability check`,
        null,
        null,
      )
    ) {
      alertsTriggered += 1;
    }
  } else {
    if (collected.cpuPct > thresholds.cpuThreshold) {
      newStatus = 'critical';
      if (
        upsertOpenAlert(
          db,
          row.id,
          'cpu',
          'critical',
          `CPU utilization reached ${collected.cpuPct}% (threshold > ${thresholds.cpuThreshold}%)`,
          collected.cpuPct,
          thresholds.cpuThreshold,
        )
      ) {
        alertsTriggered += 1;
      }
    }

    if (collected.memoryPct > thresholds.memoryThreshold) {
      newStatus = 'critical';
      if (
        upsertOpenAlert(
          db,
          row.id,
          'memory',
          'critical',
          `Memory utilization reached ${collected.memoryPct}% (threshold > ${thresholds.memoryThreshold}%)`,
          collected.memoryPct,
          thresholds.memoryThreshold,
        )
      ) {
        alertsTriggered += 1;
      }
    }

    const downInterfaces = collected.interfaces.filter(
      (iface) => iface.admin_status === 'up' && iface.oper_status === 'down',
    );
    if (downInterfaces.length > 0) {
      if (newStatus === 'online') {
        newStatus = 'warning';
      }
      const names = downInterfaces.map((i) => i.name).join(', ');
      if (
        upsertOpenAlert(
          db,
          row.id,
          'interface_down',
          'warning',
          `Interface ${names} operational status is down`,
          downInterfaces.length,
          0,
        )
      ) {
        alertsTriggered += 1;
      }
    }
  }

  let backupCreated = false;
  let driftStatus: 'IN SYNC' | 'DRIFTED' | 'NO GOLDEN SET' = 'NO GOLDEN SET';
  const currentDevRow = db
    .prepare('SELECT drift_status FROM devices WHERE id = ?')
    .get(row.id) as {drift_status: 'IN SYNC' | 'DRIFTED' | 'NO GOLDEN SET'} | undefined;
  if (currentDevRow) {
    driftStatus = currentDevRow.drift_status;
  }

  if (collected.reachability === 'ok' && collected.runningConfig) {
    const sha256 = computeConfigHash(collected.runningConfig);
    const latestBackup = db
      .prepare(
        'SELECT id, version_number, sha256_hash FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
      )
      .get(row.id) as {id: number; version_number: number; sha256_hash: string} | undefined;

    const changedFromPrev = !latestBackup || latestBackup.sha256_hash !== sha256;
    const shouldInsert = changedFromPrev || Boolean(options.captureBackup);
    let activeBackupId = latestBackup?.id ?? null;

    if (shouldInsert) {
      const nextVersion = (latestBackup?.version_number || 0) + 1;
      const insertRes = db
        .prepare(
          `INSERT INTO config_backups (
            device_id, version_number, config_text, sha256_hash, byte_size,
            trigger_type, changed_from_prev, captured_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          row.id,
          nextVersion,
          collected.runningConfig,
          sha256,
          Buffer.byteLength(collected.runningConfig, 'utf8'),
          triggerType,
          changedFromPrev ? 1 : 0,
          nowIso,
        );
      activeBackupId = Number(insertRes.lastInsertRowid);
      backupCreated = true;
    }

    const driftOutcome = evaluateAndRecordDrift(
      db,
      row.id,
      activeBackupId,
      collected.runningConfig,
      nowIso,
    );
    driftStatus = driftOutcome.status;
    if (driftOutcome.alertCreated) {
      alertsTriggered += 1;
    }
  }

  db.prepare('UPDATE devices SET status = ?, last_polled_at = ? WHERE id = ?').run(
    newStatus,
    nowIso,
    row.id,
  );

  return {
    deviceId: row.id,
    hostname: row.hostname,
    status: newStatus,
    reachability: collected.reachability,
    cpuPct: collected.cpuPct,
    memoryPct: collected.memoryPct,
    backupCreated,
    driftStatus,
    alertsTriggered,
    errorMessage: collected.errorMessage,
  };
}

export async function pollAllDevices(
  db: Database.Database,
  collector?: DeviceCollectorFn,
): Promise<{polledCount: number; results: PollDeviceResult[]; errors: number}> {
  const deviceIds = db
    .prepare('SELECT id FROM devices WHERE polling_enabled = 1 ORDER BY id ASC')
    .all() as Array<{id: number}>;

  const settled = await Promise.allSettled(
    deviceIds.map((d) =>
      pollSingleDevice(db, d.id, {
        triggerType: 'scheduled',
        collector,
      }),
    ),
  );

  const results: PollDeviceResult[] = [];
  let errors = 0;

  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      results.push(outcome.value);
    } else {
      errors += 1;
      console.error('[poller] unexpected per-device error:', outcome.reason);
    }
  }

  return {
    polledCount: results.length,
    results,
    errors,
  };
}

let schedulerTimer: NodeJS.Timeout | null = null;
let currentIntervalSeconds = serverConfig.pollIntervalSeconds;
let lastCycleAt: string | null = null;
let isPollingCycleRunning = false;

export function startPollingScheduler(db: Database.Database, intervalSeconds?: number): void {
  stopPollingScheduler();
  const settings = getSystemThresholds(db);
  currentIntervalSeconds = Math.max(15, intervalSeconds ?? settings.pollIntervalSeconds);

  schedulerTimer = setInterval(async () => {
    if (isPollingCycleRunning) return;
    isPollingCycleRunning = true;
    try {
      await pollAllDevices(db);
      lastCycleAt = new Date().toISOString();
    } catch (err) {
      console.error('[scheduler] cycle error:', err);
    } finally {
      isPollingCycleRunning = false;
    }
  }, currentIntervalSeconds * 1000);
}

export function stopPollingScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

export function getSchedulerStatus() {
  return {
    running: schedulerTimer !== null,
    intervalSeconds: currentIntervalSeconds,
    lastCycleAt,
    isCycleInFlight: isPollingCycleRunning,
  };
}
