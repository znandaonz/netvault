import type Database from 'better-sqlite3';
import {serverConfig} from '../config.ts';
import type {CollectorMode, DeviceVendor, SimulationProfile, UserRole} from '../db/database.ts';
import type {DeviceRecordForPoll} from '../collectors/deviceCollector.ts';
import {recordAuditLog} from './auditService.ts';
import {defaultConfigPush, type ConfigPushFn} from './configPushService.ts';
import {decryptSecret} from './cryptoVault.ts';
import {computeConfigHash, evaluateConfigDrift, type DiffLine} from './diffService.ts';
import {evaluateAndRecordDrift, getGlobalIgnoreRegexes} from './driftService.ts';

export class ChangeRequestError extends Error {
  constructor(
    public readonly statusCode: 400 | 401 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'ChangeRequestError';
  }
}

export interface ActorContext {
  userId: number;
  username: string;
  role: UserRole;
}

export type ChangeRequestType = 'remediate_golden' | 'push_config' | 'restore_backup';
export type ChangeRequestStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXECUTING'
  | 'SUCCESS'
  | 'FAILED'
  | 'ROLLED_BACK';

export interface DiffPreviewItem {
  deviceId: number;
  hostname: string;
  addedCount: number;
  removedCount: number;
  lines: DiffLine[];
}

interface PreChangeBackupRef {
  deviceId: number;
  hostname: string;
  backupId: number | null;
  versionNumber: number | null;
  previousProfile: SimulationProfile;
}

interface RawChangeRequestRow {
  id: number;
  title: string;
  reason: string;
  request_type: ChangeRequestType;
  target_device_ids_json: string;
  config_text: string;
  diff_preview_json: string;
  pre_change_backups_json?: string;
  status: ChangeRequestStatus;
  is_emergency: number;
  requested_by_id: number | null;
  requested_by: string;
  approved_by_id: number | null;
  approved_by: string | null;
  rejected_by: string | null;
  rejection_reason: string | null;
  execution_log: string | null;
  requested_at: string;
  decided_at: string | null;
  executed_at: string | null;
  completed_at: string | null;
}

interface DeviceDbRow extends DeviceRecordForPoll {
  username_enc: string;
  password_enc: string;
  enable_secret_enc: string;
  snmp_community_enc: string;
}

function assertAdmin(actor: ActorContext): void {
  if (actor.role !== 'admin') {
    throw new ChangeRequestError(401, 'Admin role required for change control mutations');
  }
}

function insertBackupSnapshot(
  db: Database.Database,
  deviceId: number,
  configText: string,
  capturedAtIso: string,
): {backupId: number; versionNumber: number} {
  const lastBackup = db
    .prepare(
      'SELECT version_number, sha256_hash FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
    )
    .get(deviceId) as {version_number: number; sha256_hash: string} | undefined;

  const newHash = computeConfigHash(configText);
  const nextVersion = (lastBackup?.version_number || 0) + 1;
  const changed = lastBackup ? (lastBackup.sha256_hash !== newHash ? 1 : 0) : 1;

  const insertRes = db
    .prepare(
      `INSERT INTO config_backups (
        device_id, version_number, config_text, sha256_hash, byte_size, trigger_type, changed_from_prev, captured_at
      ) VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)`,
    )
    .run(
      deviceId,
      nextVersion,
      configText,
      newHash,
      Buffer.byteLength(configText, 'utf8'),
      changed,
      capturedAtIso,
    );

  return {
    backupId: Number(insertRes.lastInsertRowid),
    versionNumber: nextVersion,
  };
}

function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout after ${timeoutMs}ms (${label})`));
    }, timeoutMs);

    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function hydrateChangeRequest(db: Database.Database, row: RawChangeRequestRow) {
  const targetIds = JSON.parse(row.target_device_ids_json || '[]') as number[];
  const diffPreview = JSON.parse(row.diff_preview_json || '[]') as DiffPreviewItem[];

  let targetDevices: Array<{id: number; hostname: string; ip_address: string; vendor: DeviceVendor}> = [];
  if (targetIds.length > 0) {
    const placeholders = targetIds.map(() => '?').join(',');
    targetDevices = db
      .prepare(`SELECT id, hostname, ip_address, vendor FROM devices WHERE id IN (${placeholders})`)
      .all(...targetIds) as Array<{
      id: number;
      hostname: string;
      ip_address: string;
      vendor: DeviceVendor;
    }>;
  }

  return {
    id: row.id,
    title: row.title,
    reason: row.reason,
    request_type: row.request_type,
    target_device_ids: targetIds,
    target_devices: targetDevices,
    config_text: row.config_text,
    diff_preview: diffPreview,
    status: row.status,
    is_emergency: Boolean(row.is_emergency),
    requested_by_id: row.requested_by_id,
    requested_by: row.requested_by,
    approved_by_id: row.approved_by_id,
    approved_by: row.approved_by,
    rejected_by: row.rejected_by,
    rejection_reason: row.rejection_reason,
    execution_log: row.execution_log,
    requested_at: row.requested_at,
    decided_at: row.decided_at,
    executed_at: row.executed_at,
    completed_at: row.completed_at,
  };
}

export function getChangeRequestById(db: Database.Database, crId: number) {
  const row = db
    .prepare('SELECT * FROM change_requests WHERE id = ?')
    .get(crId) as RawChangeRequestRow | undefined;
  if (!row) return null;
  return hydrateChangeRequest(db, row);
}

export function createChangeRequest(
  db: Database.Database,
  input: {
    title: string;
    reason: string;
    requestType: ChangeRequestType;
    targetDeviceIds: number[];
    configText: string;
    isEmergency?: boolean;
  },
  actor: ActorContext,
) {
  assertAdmin(actor);

  const uniqueIds = Array.from(new Set(input.targetDeviceIds.map(Number))).filter(
    (n) => Number.isInteger(n) && n > 0,
  );
  if (uniqueIds.length === 0) {
    throw new ChangeRequestError(400, 'At least one target device is required');
  }
  if (!input.configText.trim()) {
    throw new ChangeRequestError(400, 'Configuration payload cannot be empty');
  }
  if (input.reason.trim().length < 3) {
    throw new ChangeRequestError(400, 'Change reason must be at least 3 characters');
  }

  const placeholders = uniqueIds.map(() => '?').join(',');
  const devices = db
    .prepare(`SELECT id, hostname FROM devices WHERE id IN (${placeholders})`)
    .all(...uniqueIds) as Array<{id: number; hostname: string}>;

  if (devices.length !== uniqueIds.length) {
    throw new ChangeRequestError(404, 'One or more target devices were not found');
  }

  const globalIgnore = getGlobalIgnoreRegexes(db);
  const diffPreview: DiffPreviewItem[] = devices.map((dev) => {
    const latestBackup = db
      .prepare(
        'SELECT config_text FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
      )
      .get(dev.id) as {config_text: string} | undefined;

    const currentText = latestBackup?.config_text ?? '';
    const evaluation = evaluateConfigDrift(currentText, input.configText, globalIgnore);
    return {
      deviceId: dev.id,
      hostname: dev.hostname,
      addedCount: evaluation.diff.addedCount,
      removedCount: evaluation.diff.removedCount,
      lines: evaluation.diff.lines.slice(0, 180),
    };
  });

  const isEmergency = Boolean(input.isEmergency);
  const res = db
    .prepare(
      `INSERT INTO change_requests (
        title, reason, request_type, target_device_ids_json, config_text,
        diff_preview_json, status, is_emergency, requested_by_id, requested_by
      ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
    )
    .run(
      input.title.trim(),
      input.reason.trim(),
      input.requestType,
      JSON.stringify(uniqueIds),
      input.configText,
      JSON.stringify(diffPreview),
      isEmergency ? 1 : 0,
      actor.userId,
      actor.username,
    );

  const crId = Number(res.lastInsertRowid);

  recordAuditLog(db, {
    actorId: actor.userId,
    actorUsername: actor.username,
    actorRole: actor.role,
    action: 'change_request.created',
    entityType: 'change_request',
    entityId: crId,
    isEmergency,
    details: {
      title: input.title.trim(),
      requestType: input.requestType,
      targetDeviceIds: uniqueIds,
      reason: input.reason.trim(),
      isEmergency,
    },
  });

  return getChangeRequestById(db, crId)!;
}

export function approveChangeRequest(
  db: Database.Database,
  crId: number,
  actor: ActorContext,
  options: {isEmergency?: boolean} = {},
) {
  assertAdmin(actor);

  const row = db
    .prepare('SELECT * FROM change_requests WHERE id = ?')
    .get(crId) as RawChangeRequestRow | undefined;
  if (!row) {
    throw new ChangeRequestError(404, 'Change request not found');
  }
  if (row.status !== 'PENDING') {
    throw new ChangeRequestError(
      409,
      `Only PENDING change requests can be approved (current status: ${row.status})`,
    );
  }

  const isSelf =
    (row.requested_by_id !== null && row.requested_by_id === actor.userId) ||
    row.requested_by === actor.username;

  const emergencyActive = Boolean(row.is_emergency) || Boolean(options.isEmergency);

  if (isSelf && !emergencyActive) {
    recordAuditLog(db, {
      actorId: actor.userId,
      actorUsername: actor.username,
      actorRole: actor.role,
      action: 'change_request.self_approve_blocked',
      entityType: 'change_request',
      entityId: crId,
      isEmergency: false,
      details: {
        requestedBy: row.requested_by,
        attemptedBy: actor.username,
        reason: 'Self-approval forbidden without emergency flag',
      },
    });
    throw new ChangeRequestError(
      401,
      'Self-approval blocked: requester cannot approve their own change request unless Emergency Override is enabled.',
    );
  }

  const nowIso = new Date().toISOString();
  const updateRes = db
    .prepare(
      `UPDATE change_requests
       SET status = 'APPROVED',
           is_emergency = ?,
           approved_by_id = ?,
           approved_by = ?,
           decided_at = ?
       WHERE id = ? AND status = 'PENDING'`,
    )
    .run(emergencyActive ? 1 : 0, actor.userId, actor.username, nowIso, crId);

  if (updateRes.changes === 0) {
    throw new ChangeRequestError(409, 'Change request state changed concurrently');
  }

  if (isSelf && emergencyActive) {
    console.warn(
      `[AUDIT-EMERGENCY] Self-approval bypass executed on CR #${crId} by ${actor.username} (reason: ${row.reason})`,
    );
    recordAuditLog(db, {
      actorId: actor.userId,
      actorUsername: actor.username,
      actorRole: actor.role,
      action: 'change_request.emergency_self_approve',
      entityType: 'change_request',
      entityId: crId,
      isEmergency: true,
      details: {
        warning: 'EMERGENCY SELF-APPROVAL OVERRIDE USED',
        requestedBy: row.requested_by,
        approvedBy: actor.username,
        reason: row.reason,
      },
    });
  } else {
    recordAuditLog(db, {
      actorId: actor.userId,
      actorUsername: actor.username,
      actorRole: actor.role,
      action: 'change_request.approved',
      entityType: 'change_request',
      entityId: crId,
      isEmergency: emergencyActive,
      details: {
        requestedBy: row.requested_by,
        approvedBy: actor.username,
      },
    });
  }

  return getChangeRequestById(db, crId)!;
}

export function rejectChangeRequest(
  db: Database.Database,
  crId: number,
  actor: ActorContext,
  rejectionReason: string,
) {
  assertAdmin(actor);

  const trimmedReason = rejectionReason.trim();
  if (trimmedReason.length < 3) {
    throw new ChangeRequestError(400, 'Rejection reason must be at least 3 characters');
  }

  const row = db
    .prepare('SELECT * FROM change_requests WHERE id = ?')
    .get(crId) as RawChangeRequestRow | undefined;
  if (!row) {
    throw new ChangeRequestError(404, 'Change request not found');
  }
  if (row.status !== 'PENDING') {
    throw new ChangeRequestError(
      409,
      `Only PENDING change requests can be rejected (current status: ${row.status})`,
    );
  }

  const nowIso = new Date().toISOString();
  const updateRes = db
    .prepare(
      `UPDATE change_requests
       SET status = 'REJECTED',
           rejected_by = ?,
           rejection_reason = ?,
           decided_at = ?
       WHERE id = ? AND status = 'PENDING'`,
    )
    .run(actor.username, trimmedReason, nowIso, crId);

  if (updateRes.changes === 0) {
    throw new ChangeRequestError(409, 'Change request state changed concurrently');
  }

  recordAuditLog(db, {
    actorId: actor.userId,
    actorUsername: actor.username,
    actorRole: actor.role,
    action: 'change_request.rejected',
    entityType: 'change_request',
    entityId: crId,
    isEmergency: Boolean(row.is_emergency),
    details: {
      rejectedBy: actor.username,
      rejectionReason: trimmedReason,
    },
  });

  return getChangeRequestById(db, crId)!;
}

export async function executeChangeRequest(
  db: Database.Database,
  crId: number,
  actor: ActorContext,
  options: {pushFn?: ConfigPushFn; timeoutMs?: number} = {},
) {
  assertAdmin(actor);

  const row = db
    .prepare('SELECT * FROM change_requests WHERE id = ?')
    .get(crId) as RawChangeRequestRow | undefined;
  if (!row) {
    throw new ChangeRequestError(404, 'Change request not found');
  }
  if (row.status !== 'APPROVED') {
    throw new ChangeRequestError(
      409,
      `Only APPROVED change requests can be executed (current status: ${row.status})`,
    );
  }

  const executedAtIso = new Date().toISOString();
  const lockRes = db
    .prepare(
      `UPDATE change_requests
       SET status = 'EXECUTING', executed_at = ?
       WHERE id = ? AND status = 'APPROVED'`,
    )
    .run(executedAtIso, crId);

  if (lockRes.changes === 0) {
    throw new ChangeRequestError(409, 'Change request is no longer in APPROVED state');
  }

  recordAuditLog(db, {
    actorId: actor.userId,
    actorUsername: actor.username,
    actorRole: actor.role,
    action: 'change_request.executing',
    entityType: 'change_request',
    entityId: crId,
    isEmergency: Boolean(row.is_emergency),
    details: {executedBy: actor.username},
  });

  const targetIds = JSON.parse(row.target_device_ids_json || '[]') as number[];
  const pushFn = options.pushFn || defaultConfigPush;
  const timeoutMs = options.timeoutMs ?? serverConfig.pollTimeoutMs;

  const preChangeRefs: PreChangeBackupRef[] = [];
  const logLines: string[] = [
    `[${executedAtIso}] Execution initiated by ${actor.username} across ${targetIds.length} device(s)`,
  ];

  let anyFailed = false;

  for (const deviceId of targetIds) {
    const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId) as
      | DeviceDbRow
      | undefined;
    if (!dev) {
      anyFailed = true;
      logLines.push(`[device#${deviceId}] ERROR: Device record not found.`);
      continue;
    }

    const latestBackup = db
      .prepare(
        'SELECT id, version_number FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
      )
      .get(dev.id) as {id: number; version_number: number} | undefined;

    preChangeRefs.push({
      deviceId: dev.id,
      hostname: dev.hostname,
      backupId: latestBackup?.id ?? null,
      versionNumber: latestBackup?.version_number ?? null,
      previousProfile: dev.simulation_profile,
    });

    const credentials = {
      username: decryptSecret(dev.username_enc, serverConfig.credentialEncryptionKey),
      password: decryptSecret(dev.password_enc, serverConfig.credentialEncryptionKey),
      enableSecret: decryptSecret(dev.enable_secret_enc, serverConfig.credentialEncryptionKey),
      snmpCommunity: decryptSecret(dev.snmp_community_enc, serverConfig.credentialEncryptionKey),
    };

    try {
      const pushRes = await runWithTimeout(
        pushFn(dev, credentials, row.config_text, timeoutMs),
        timeoutMs + 1500,
        dev.hostname,
      );

      logLines.push(pushRes.outputLog);

      if (!pushRes.ok) {
        anyFailed = true;
        logLines.push(`[${dev.hostname}] FAILED: ${pushRes.errorMessage || 'Push aborted'}`);
        continue;
      }

      // If remediating a simulated config_drift device back to golden, clear fault flag so future polls remain IN SYNC
      if (
        dev.collector_mode === 'simulated' &&
        dev.simulation_profile === 'config_drift' &&
        row.request_type === 'remediate_golden'
      ) {
        db.prepare("UPDATE devices SET simulation_profile = 'normal' WHERE id = ?").run(dev.id);
      }

      const nowIso = new Date().toISOString();
      const postConfig = pushRes.appliedConfig ?? row.config_text;
      const snap = insertBackupSnapshot(db, dev.id, postConfig, nowIso);
      const driftRes = evaluateAndRecordDrift(db, dev.id, snap.backupId, postConfig, nowIso);

      db.prepare('UPDATE devices SET last_polled_at = ? WHERE id = ?').run(nowIso, dev.id);
      logLines.push(
        `[${dev.hostname}] Post-change backup v${snap.versionNumber} captured; drift=${driftRes.status}`,
      );
    } catch (err) {
      anyFailed = true;
      const msg = err instanceof Error ? err.message : 'Unexpected push error';
      logLines.push(`[${dev.hostname}] FAILED (exception isolated): ${msg}`);
    }
  }

  const finalStatus: ChangeRequestStatus = anyFailed ? 'FAILED' : 'SUCCESS';
  const completedAtIso = new Date().toISOString();
  logLines.push(`[${completedAtIso}] Final change request status: ${finalStatus}`);

  db.prepare(
    `UPDATE change_requests
     SET status = ?,
         pre_change_backups_json = ?,
         execution_log = ?,
         completed_at = ?
     WHERE id = ?`,
  ).run(
    finalStatus,
    JSON.stringify(preChangeRefs),
    logLines.join('\n'),
    completedAtIso,
    crId,
  );

  recordAuditLog(db, {
    actorId: actor.userId,
    actorUsername: actor.username,
    actorRole: actor.role,
    action:
      finalStatus === 'SUCCESS'
        ? 'change_request.execution_succeeded'
        : 'change_request.execution_failed',
    entityType: 'change_request',
    entityId: crId,
    isEmergency: Boolean(row.is_emergency),
    details: {
      executedBy: actor.username,
      status: finalStatus,
      targetCount: targetIds.length,
    },
  });

  return getChangeRequestById(db, crId)!;
}

export async function rollbackChangeRequest(
  db: Database.Database,
  crId: number,
  actor: ActorContext,
  options: {pushFn?: ConfigPushFn; timeoutMs?: number} = {},
) {
  assertAdmin(actor);

  const row = db
    .prepare('SELECT * FROM change_requests WHERE id = ?')
    .get(crId) as RawChangeRequestRow | undefined;
  if (!row) {
    throw new ChangeRequestError(404, 'Change request not found');
  }
  if (row.status !== 'SUCCESS' && row.status !== 'FAILED') {
    throw new ChangeRequestError(
      409,
      `Rollback is only allowed from SUCCESS or FAILED state (current status: ${row.status})`,
    );
  }

  const preRefs = JSON.parse(row.pre_change_backups_json || '[]') as PreChangeBackupRef[];
  const pushFn = options.pushFn || defaultConfigPush;
  const timeoutMs = options.timeoutMs ?? serverConfig.pollTimeoutMs;
  const startedIso = new Date().toISOString();
  const rollbackLogs: string[] = [
    row.execution_log ? `${row.execution_log}\n--- ROLLBACK ---` : '--- ROLLBACK ---',
    `[${startedIso}] Rollback initiated by ${actor.username}`,
  ];

  for (const ref of preRefs) {
    const dev = db.prepare('SELECT * FROM devices WHERE id = ?').get(ref.deviceId) as
      | DeviceDbRow
      | undefined;
    if (!dev) continue;

    if (!ref.backupId) {
      rollbackLogs.push(`[${ref.hostname}] Skipped rollback: no pre-change backup snapshot recorded.`);
      continue;
    }

    const prevSnap = db
      .prepare('SELECT config_text FROM config_backups WHERE id = ?')
      .get(ref.backupId) as {config_text: string} | undefined;
    if (!prevSnap) {
      rollbackLogs.push(`[${ref.hostname}] Skipped rollback: pre-change snapshot missing.`);
      continue;
    }

    const credentials = {
      username: decryptSecret(dev.username_enc, serverConfig.credentialEncryptionKey),
      password: decryptSecret(dev.password_enc, serverConfig.credentialEncryptionKey),
      enableSecret: decryptSecret(dev.enable_secret_enc, serverConfig.credentialEncryptionKey),
      snmpCommunity: decryptSecret(dev.snmp_community_enc, serverConfig.credentialEncryptionKey),
    };

    try {
      const pushRes = await runWithTimeout(
        pushFn(dev, credentials, prevSnap.config_text, timeoutMs),
        timeoutMs + 1500,
        `${dev.hostname}-rollback`,
      );
      rollbackLogs.push(pushRes.outputLog);
      if (pushRes.ok) {
        if (dev.collector_mode === 'simulated' && ref.previousProfile) {
          db.prepare('UPDATE devices SET simulation_profile = ? WHERE id = ?').run(
            ref.previousProfile,
            dev.id,
          );
        }
        const nowIso = new Date().toISOString();
        const postSnap = insertBackupSnapshot(db, dev.id, prevSnap.config_text, nowIso);
        const driftRes = evaluateAndRecordDrift(
          db,
          dev.id,
          postSnap.backupId,
          prevSnap.config_text,
          nowIso,
        );
        rollbackLogs.push(
          `[${dev.hostname}] Restored v${ref.versionNumber ?? '?'} -> captured v${postSnap.versionNumber} (drift=${driftRes.status})`,
        );
      } else {
        rollbackLogs.push(`[${dev.hostname}] Rollback push warning: ${pushRes.errorMessage}`);
      }
    } catch (err) {
      rollbackLogs.push(
        `[${dev.hostname}] Rollback error: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
  }

  const completedIso = new Date().toISOString();
  db.prepare(
    `UPDATE change_requests
     SET status = 'ROLLED_BACK',
         execution_log = ?,
         completed_at = ?
     WHERE id = ?`,
  ).run(rollbackLogs.join('\n'), completedIso, crId);

  recordAuditLog(db, {
    actorId: actor.userId,
    actorUsername: actor.username,
    actorRole: actor.role,
    action: 'change_request.rolled_back',
    entityType: 'change_request',
    entityId: crId,
    isEmergency: Boolean(row.is_emergency),
    details: {
      rolledBackBy: actor.username,
      previousStatus: row.status,
    },
  });

  return getChangeRequestById(db, crId)!;
}
