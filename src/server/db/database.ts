import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import {serverConfig} from '../config.ts';
import {encryptSecret} from '../services/cryptoVault.ts';
import {computeConfigHash} from '../services/diffService.ts';

export type UserRole = 'admin' | 'read-only';
export type DeviceVendor = 'cisco_ios' | 'cisco_nxos' | 'arista_eos' | 'juniper_junos';
export type CollectorMode = 'simulated' | 'live';
export type DriftStatus = 'IN SYNC' | 'DRIFTED' | 'NO GOLDEN SET';
export type SimulationProfile =
  | 'normal'
  | 'high_cpu'
  | 'high_memory'
  | 'interface_down'
  | 'timeout'
  | 'config_drift';

export function createDatabase(dbPath: string = serverConfig.dbPath): Database.Database {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, {recursive: true});
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'read-only')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hostname TEXT NOT NULL UNIQUE,
      ip_address TEXT NOT NULL,
      vendor TEXT NOT NULL CHECK (vendor IN ('cisco_ios', 'cisco_nxos', 'arista_eos', 'juniper_junos')),
      site TEXT NOT NULL DEFAULT 'NYC-DC1',
      model TEXT NOT NULL DEFAULT 'Catalyst 9300',
      ssh_port INTEGER NOT NULL DEFAULT 22,
      snmp_port INTEGER NOT NULL DEFAULT 161,
      username_enc TEXT NOT NULL,
      password_enc TEXT NOT NULL,
      enable_secret_enc TEXT NOT NULL DEFAULT '',
      snmp_community_enc TEXT NOT NULL DEFAULT '',
      polling_enabled INTEGER NOT NULL DEFAULT 1,
      collector_mode TEXT NOT NULL DEFAULT 'simulated' CHECK (collector_mode IN ('simulated', 'live')),
      simulation_profile TEXT NOT NULL DEFAULT 'normal' CHECK (simulation_profile IN ('normal', 'high_cpu', 'high_memory', 'interface_down', 'timeout', 'config_drift')),
      status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'warning', 'critical', 'unreachable')),
      last_polled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS telemetry_samples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      cpu_pct REAL NOT NULL,
      memory_pct REAL NOT NULL,
      uptime_seconds INTEGER NOT NULL,
      interfaces_json TEXT NOT NULL,
      poll_duration_ms INTEGER NOT NULL,
      reachability TEXT NOT NULL CHECK (reachability IN ('ok', 'timeout', 'auth_error', 'error')),
      error_message TEXT,
      polled_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_telemetry_device_time
      ON telemetry_samples(device_id, polled_at DESC);

    CREATE TABLE IF NOT EXISTS config_backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      config_text TEXT NOT NULL,
      sha256_hash TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
      changed_from_prev INTEGER NOT NULL DEFAULT 1,
      captured_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_backups_device_ver
      ON config_backups(device_id, version_number DESC);

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      metric_type TEXT NOT NULL CHECK (metric_type IN ('cpu', 'memory', 'interface_down', 'poll_timeout', 'config_drift')),
      severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
      message TEXT NOT NULL,
      metric_value REAL,
      threshold_value REAL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged')),
      acknowledged_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      acknowledged_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_status_time
      ON alerts(status, created_at DESC);
  `);

  runMigrations(db);
  seedDefaults(db);
  return db;
}

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const hasMigration = (id: string): boolean => {
    const row = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?').get(id);
    return Boolean(row);
  };

  if (!hasMigration('001_golden_and_drift')) {
    const tx = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS golden_configs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          scope_type TEXT NOT NULL CHECK (scope_type IN ('device', 'group')),
          device_id INTEGER REFERENCES devices(id) ON DELETE CASCADE,
          group_key TEXT,
          source_backup_id INTEGER REFERENCES config_backups(id) ON DELETE SET NULL,
          config_text TEXT NOT NULL,
          sha256_hash TEXT NOT NULL,
          ignore_patterns_json TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS drift_results (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
          golden_config_id INTEGER REFERENCES golden_configs(id) ON DELETE SET NULL,
          backup_id INTEGER REFERENCES config_backups(id) ON DELETE SET NULL,
          status TEXT NOT NULL CHECK (status IN ('IN SYNC', 'DRIFTED', 'NO GOLDEN SET')),
          added_count INTEGER NOT NULL DEFAULT 0,
          removed_count INTEGER NOT NULL DEFAULT 0,
          ignored_lines_count INTEGER NOT NULL DEFAULT 0,
          diff_json TEXT NOT NULL DEFAULT '[]',
          checked_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_drift_device_time
          ON drift_results(device_id, checked_at DESC, id DESC);
      `);

      const deviceCols = db.prepare('PRAGMA table_info(devices)').all() as Array<{name: string}>;
      const colNames = new Set(deviceCols.map((c) => c.name));
      if (!colNames.has('golden_config_id')) {
        db.exec(
          'ALTER TABLE devices ADD COLUMN golden_config_id INTEGER REFERENCES golden_configs(id) ON DELETE SET NULL',
        );
      }
      if (!colNames.has('drift_status')) {
        db.exec(
          "ALTER TABLE devices ADD COLUMN drift_status TEXT NOT NULL DEFAULT 'NO GOLDEN SET' CHECK (drift_status IN ('IN SYNC', 'DRIFTED', 'NO GOLDEN SET'))",
        );
      }

      const alertsMeta = db
        .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='alerts'")
        .get() as {sql?: string} | undefined;

      if (alertsMeta?.sql && !alertsMeta.sql.includes('config_drift')) {
        db.exec(`
          CREATE TABLE alerts_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
            metric_type TEXT NOT NULL CHECK (metric_type IN ('cpu', 'memory', 'interface_down', 'poll_timeout', 'config_drift')),
            severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
            message TEXT NOT NULL,
            metric_value REAL,
            threshold_value REAL,
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged')),
            acknowledged_by TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            acknowledged_at TEXT
          );
          INSERT INTO alerts_migrated (id, device_id, metric_type, severity, message, metric_value, threshold_value, status, acknowledged_by, created_at, acknowledged_at)
          SELECT id, device_id, metric_type, severity, message, metric_value, threshold_value, status, acknowledged_by, created_at, acknowledged_at FROM alerts;
          DROP TABLE alerts;
          ALTER TABLE alerts_migrated RENAME TO alerts;
          CREATE INDEX IF NOT EXISTS idx_alerts_status_time ON alerts(status, created_at DESC);
        `);
      }

      db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('001_golden_and_drift');
    });
    tx();
  }

  if (!hasMigration('002_change_requests_and_audit')) {
    const tx = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS change_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          reason TEXT NOT NULL,
          request_type TEXT NOT NULL CHECK (request_type IN ('remediate_golden', 'push_config', 'restore_backup')),
          target_device_ids_json TEXT NOT NULL,
          config_text TEXT NOT NULL,
          diff_preview_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXECUTING', 'SUCCESS', 'FAILED', 'ROLLED_BACK')),
          is_emergency INTEGER NOT NULL DEFAULT 0,
          requested_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          requested_by TEXT NOT NULL,
          approved_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          approved_by TEXT,
          rejected_by TEXT,
          rejection_reason TEXT,
          execution_log TEXT,
          requested_at TEXT NOT NULL DEFAULT (datetime('now')),
          decided_at TEXT,
          executed_at TEXT,
          completed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_cr_status_time
          ON change_requests(status, requested_at DESC);

        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          actor_username TEXT NOT NULL,
          actor_role TEXT NOT NULL,
          action TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id INTEGER,
          is_emergency INTEGER NOT NULL DEFAULT 0,
          details_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_audit_created
          ON audit_log(created_at DESC, id DESC);
      `);
      db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('002_change_requests_and_audit');
    });
    tx();
  }

  if (!hasMigration('003_cr_pre_change_backups')) {
    const tx = db.transaction(() => {
      const cols = db.prepare('PRAGMA table_info(change_requests)').all() as Array<{name: string}>;
      const colNames = new Set(cols.map((c) => c.name));
      if (!colNames.has('pre_change_backups_json')) {
        db.exec(
          "ALTER TABLE change_requests ADD COLUMN pre_change_backups_json TEXT NOT NULL DEFAULT '[]'",
        );
      }
      db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('003_cr_pre_change_backups');
    });
    tx();
  }
}

function seedDefaults(db: Database.Database): void {
  const upsertSetting = db.prepare(`
    INSERT INTO system_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO NOTHING
  `);
  upsertSetting.run('poll_interval_seconds', String(serverConfig.pollIntervalSeconds));
  upsertSetting.run('cpu_alert_threshold', String(serverConfig.cpuAlertThreshold));
  upsertSetting.run('memory_alert_threshold', String(serverConfig.memoryAlertThreshold));
  upsertSetting.run(
    'drift_ignore_regexes',
    JSON.stringify(['^\\s*!?\\s*ntp clock-period\\s+', '^\\s*!?\\s*version\\s+\\d+\\.\\d+']),
  );
}

export function seedSampleFleet(db: Database.Database): void {
  const deviceCount = db.prepare('SELECT COUNT(*) as count FROM devices').get() as {count: number};
  if (deviceCount.count > 0) return;

  const key = serverConfig.credentialEncryptionKey;
  const now = Date.now();

  const devices = [
    {
      hostname: 'core-sw-01.nyc',
      ip_address: '10.10.0.11',
      vendor: 'cisco_ios',
      site: 'NYC-DC1',
      model: 'Catalyst 9500-48Y4C',
      profile: 'normal',
      status: 'online',
      cpu: 34.2,
      mem: 48.6,
      uptime: 4128900,
    },
    {
      hostname: 'dist-sw-02.nyc',
      ip_address: '10.10.0.12',
      vendor: 'cisco_ios',
      site: 'NYC-DC1',
      model: 'Catalyst 9300-48P',
      profile: 'high_cpu',
      status: 'critical',
      cpu: 94.1,
      mem: 68.4,
      uptime: 1894200,
    },
    {
      hostname: 'leaf-sw-08.sfo',
      ip_address: '10.20.4.18',
      vendor: 'arista_eos',
      site: 'SFO-DC2',
      model: 'DCS-7050SX3-48YC8',
      profile: 'normal',
      status: 'online',
      cpu: 22.8,
      mem: 41.0,
      uptime: 7420500,
    },
    {
      hostname: 'edge-rtr-01.lon',
      ip_address: '10.30.1.5',
      vendor: 'juniper_junos',
      site: 'LON-POP1',
      model: 'MX204',
      profile: 'high_memory',
      status: 'critical',
      cpu: 58.3,
      mem: 92.7,
      uptime: 5621000,
    },
    {
      hostname: 'spine-sw-03.fra',
      ip_address: '10.40.0.3',
      vendor: 'cisco_nxos',
      site: 'FRA-DC1',
      model: 'Nexus 9336C-FX2',
      profile: 'normal',
      status: 'online',
      cpu: 27.5,
      mem: 51.2,
      uptime: 6180400,
    },
    {
      hostname: 'access-sw-14.tok',
      ip_address: '10.50.8.24',
      vendor: 'cisco_ios',
      site: 'TOK-BR1',
      model: 'Catalyst 9200L-24T',
      profile: 'interface_down',
      status: 'warning',
      cpu: 19.4,
      mem: 44.1,
      uptime: 912300,
    },
  ] as const;

  const insertDevice = db.prepare(`
    INSERT INTO devices (
      hostname, ip_address, vendor, site, model, ssh_port, snmp_port,
      username_enc, password_enc, enable_secret_enc, snmp_community_enc,
      polling_enabled, collector_mode, simulation_profile, status, last_polled_at
    ) VALUES (?, ?, ?, ?, ?, 22, 161, ?, ?, ?, ?, 1, 'simulated', ?, ?, ?)
  `);

  const insertSample = db.prepare(`
    INSERT INTO telemetry_samples (
      device_id, cpu_pct, memory_pct, uptime_seconds, interfaces_json,
      poll_duration_ms, reachability, error_message, polled_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'ok', NULL, ?)
  `);

  const insertBackup = db.prepare(`
    INSERT INTO config_backups (
      device_id, version_number, config_text, sha256_hash, byte_size,
      trigger_type, changed_from_prev, captured_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertAlert = db.prepare(`
    INSERT INTO alerts (
      device_id, metric_type, severity, message, metric_value, threshold_value, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)
  `);

  for (const dev of devices) {
    const lastPollIso = new Date(now - 45_000).toISOString();
    const res = insertDevice.run(
      dev.hostname,
      dev.ip_address,
      dev.vendor,
      dev.site,
      dev.model,
      encryptSecret('netops-svc', key),
      encryptSecret('LabSwitch!2026', key),
      encryptSecret('Enable!2026', key),
      encryptSecret('noc-ro-v2c', key),
      dev.profile,
      dev.status,
      lastPollIso,
    );
    const deviceId = Number(res.lastInsertRowid);

    // Seed 5 telemetry samples spaced 120s apart
    for (let i = 4; i >= 0; i--) {
      const ts = new Date(now - i * 120_000 - 45_000).toISOString();
      const jitter = (i % 3) * 1.4 - 1.0;
      const cpuVal = Math.min(99.5, Math.max(5, Number((dev.cpu + (i === 0 ? 0 : jitter)).toFixed(1))));
      const memVal = Math.min(99.5, Math.max(10, Number((dev.mem + (i === 0 ? 0 : jitter * 0.6)).toFixed(1))));
      const interfaces = [
        {name: 'GigabitEthernet1/0/1', oper_status: 'up', admin_status: 'up', speed_mbps: 1000, description: 'UPLINK-CORE-01'},
        {name: 'GigabitEthernet1/0/2', oper_status: 'up', admin_status: 'up', speed_mbps: 1000, description: 'UPLINK-CORE-02'},
        {
          name: 'GigabitEthernet1/0/3',
          oper_status: dev.profile === 'interface_down' ? 'down' : 'up',
          admin_status: 'up',
          speed_mbps: 1000,
          description: 'AGG-TRUNK-A',
        },
        {name: 'TenGigabitEthernet1/1/1', oper_status: 'up', admin_status: 'up', speed_mbps: 10000, description: 'SPINE-PO1'},
      ];
      insertSample.run(
        deviceId,
        cpuVal,
        memVal,
        dev.uptime - i * 120,
        JSON.stringify(interfaces),
        142 + i * 11,
        ts,
      );
    }

    // Seed 2 config backup versions with real diffable changes
    const v1Config = buildSeedConfig(dev.hostname, dev.ip_address, dev.vendor, 1);
    const v2Config = buildSeedConfig(dev.hostname, dev.ip_address, dev.vendor, 2);

    insertBackup.run(
      deviceId,
      1,
      v1Config,
      computeConfigHash(v1Config),
      Buffer.byteLength(v1Config, 'utf8'),
      'scheduled',
      1,
      new Date(now - 86_400_000).toISOString(),
    );
    insertBackup.run(
      deviceId,
      2,
      v2Config,
      computeConfigHash(v2Config),
      Buffer.byteLength(v2Config, 'utf8'),
      'scheduled',
      1,
      new Date(now - 3_600_000).toISOString(),
    );

    if (dev.profile === 'high_cpu') {
      insertAlert.run(
        deviceId,
        'cpu',
        'critical',
        `CPU utilization reached ${dev.cpu}% (threshold > 90%)`,
        dev.cpu,
        90,
        new Date(now - 180_000).toISOString(),
      );
    } else if (dev.profile === 'high_memory') {
      insertAlert.run(
        deviceId,
        'memory',
        'critical',
        `Memory utilization reached ${dev.mem}% (threshold > 90%)`,
        dev.mem,
        90,
        new Date(now - 300_000).toISOString(),
      );
    } else if (dev.profile === 'interface_down') {
      insertAlert.run(
        deviceId,
        'interface_down',
        'warning',
        'Interface GigabitEthernet1/0/3 (AGG-TRUNK-A) operational status is down',
        0,
        1,
        new Date(now - 420_000).toISOString(),
      );
    }

    if (dev.hostname === 'core-sw-01.nyc') {
      const b2Row = db
        .prepare('SELECT id FROM config_backups WHERE device_id = ? AND version_number = 2')
        .get(deviceId) as {id: number} | undefined;
      const gRes = db
        .prepare(
          `INSERT INTO golden_configs (
            name, scope_type, device_id, source_backup_id, config_text, sha256_hash, created_by
          ) VALUES (?, 'device', ?, ?, ?, ?, 'system-seed')`,
        )
        .run(
          'NYC Core Baseline v2',
          deviceId,
          b2Row?.id ?? null,
          v2Config,
          computeConfigHash(v2Config),
        );
      const goldenId = Number(gRes.lastInsertRowid);
      db.prepare("UPDATE devices SET golden_config_id = ?, drift_status = 'IN SYNC' WHERE id = ?").run(
        goldenId,
        deviceId,
      );
      db.prepare(
        `INSERT INTO drift_results (
          device_id, golden_config_id, backup_id, status, added_count, removed_count, ignored_lines_count, diff_json, checked_at
        ) VALUES (?, ?, ?, 'IN SYNC', 0, 0, 1, '[]', ?)`,
      ).run(deviceId, goldenId, b2Row?.id ?? null, new Date(now - 60_000).toISOString());
    } else if (dev.hostname === 'spine-sw-03.fra') {
      const b1Row = db
        .prepare('SELECT id FROM config_backups WHERE device_id = ? AND version_number = 1')
        .get(deviceId) as {id: number} | undefined;
      const b2Row = db
        .prepare('SELECT id FROM config_backups WHERE device_id = ? AND version_number = 2')
        .get(deviceId) as {id: number} | undefined;
      const gRes = db
        .prepare(
          `INSERT INTO golden_configs (
            name, scope_type, device_id, source_backup_id, config_text, sha256_hash, created_by
          ) VALUES (?, 'device', ?, ?, ?, ?, 'system-seed')`,
        )
        .run(
          'FRA Spine Golden v1',
          deviceId,
          b1Row?.id ?? null,
          v1Config,
          computeConfigHash(v1Config),
        );
      const goldenId = Number(gRes.lastInsertRowid);
      db.prepare(
        "UPDATE devices SET golden_config_id = ?, drift_status = 'DRIFTED', simulation_profile = 'config_drift' WHERE id = ?",
      ).run(goldenId, deviceId);
      db.prepare(
        `INSERT INTO drift_results (
          device_id, golden_config_id, backup_id, status, added_count, removed_count, ignored_lines_count, diff_json, checked_at
        ) VALUES (?, ?, ?, 'DRIFTED', 2, 2, 1, '[]', ?)`,
      ).run(deviceId, goldenId, b2Row?.id ?? null, new Date(now - 60_000).toISOString());
      insertAlert.run(
        deviceId,
        'config_drift',
        'warning',
        `Configuration drift detected against golden baseline "FRA Spine Golden v1" (+2 / -2 lines)`,
        4,
        0,
        new Date(now - 60_000).toISOString(),
      );
    }
  }
}

function buildSeedConfig(hostname: string, ip: string, vendor: string, version: number): string {
  if (vendor === 'juniper_junos') {
    return [
      `## Last commit: ${version === 1 ? '2026-12-01 14:20:00 UTC' : '2026-12-02 20:10:00 UTC'} by netops-svc`,
      `system {`,
      `    host-name ${hostname};`,
      `    domain-name netvault.internal;`,
      `    ntp {`,
      `        server 10.10.0.5;`,
      version === 2 ? `        server 10.10.0.6 prefer;` : `        server 10.10.0.6;`,
      `    }`,
      `}`,
      `interfaces {`,
      `    xe-0/0/0 {`,
      `        description "WAN-BACKBONE-PRIMARY";`,
      `        mtu ${version === 1 ? '1500' : '9192'};`,
      `        unit 0 {`,
      `            family inet {`,
      `                address ${ip}/24;`,
      `            }`,
      `        }`,
      `    }`,
      `}`,
      `snmp {`,
      `    location "LON-POP1";`,
      `    trap-group netvault-noc {`,
      `        targets { 10.10.0.50; }`,
      `    }`,
      `}`,
    ].join('\n');
  }

  return [
    `!`,
    `! NetVault Automated Running Config Snapshot (v${version})`,
    `hostname ${hostname}`,
    `!`,
    `ip domain-name netvault.internal`,
    `aaa new-model`,
    `username netops-svc privilege 15 secret 9 $9$REDACTED_HASH`,
    `!`,
    `interface GigabitEthernet1/0/1`,
    ` description UPLINK-CORE-01`,
    ` switchport mode trunk`,
    ` switchport trunk allowed vlan ${version === 1 ? '10,20,30,100' : '10,20,30,100,140'}`,
    ` logging event link-status`,
    `!`,
    `interface GigabitEthernet1/0/2`,
    ` description UPLINK-CORE-02`,
    ` switchport mode trunk`,
    ` spanning-tree guard root`,
    `!`,
    `interface Vlan10`,
    ` description MGMT-OOB`,
    ` ip address ${ip} 255.255.255.0`,
    ` no shutdown`,
    `!`,
    `ntp server 10.10.0.5 prefer`,
    version === 2 ? `logging host 10.10.0.50 transport udp port 514` : `! logging host pending`,
    `snmp-server trap-source Vlan10`,
    `line vty 0 4`,
    ` transport input ssh`,
    `!`,
    `end`,
  ].join('\n');
}
