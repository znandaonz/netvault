import {describe, expect, it} from 'vitest';
import {createDatabase} from '../db/database.ts';
import {encryptSecret, decryptSecret} from '../services/cryptoVault.ts';
import {diffConfigs} from '../services/diffService.ts';
import {pollAllDevices, pollSingleDevice} from '../services/pollingService.ts';
import type {DeviceCollectorFn} from '../collectors/deviceCollector.ts';

function insertTestDevice(db: ReturnType<typeof createDatabase>, hostname = 'test-sw-01.nyc') {
  const key = 'unit-test-encryption-key-32-bytes';
  const res = db
    .prepare(
      `INSERT INTO devices (
        hostname, ip_address, vendor, site, model, ssh_port, snmp_port,
        username_enc, password_enc, enable_secret_enc, snmp_community_enc,
        polling_enabled, collector_mode, simulation_profile, status
      ) VALUES (?, '10.99.0.10', 'cisco_ios', 'NYC-DC1', 'Catalyst 9300', 22, 161, ?, ?, '', '', 1, 'simulated', 'normal', 'online')`,
    )
    .run(hostname, encryptSecret('noc-svc', key), encryptSecret('secret123', key));
  return Number(res.lastInsertRowid);
}

describe('CryptoVault', () => {
  it('encrypts and decrypts secrets using AES-256-GCM and rejects wrong keys', () => {
    const masterKey = 'super-secret-master-key-for-noc';
    const ciphertext = encryptSecret('SwitchPass!2026', masterKey);
    expect(ciphertext).not.toContain('SwitchPass!2026');
    expect(decryptSecret(ciphertext, masterKey)).toBe('SwitchPass!2026');
    expect(() => decryptSecret(ciphertext, 'wrong-master-key')).toThrow();
  });
});

describe('Polling & Alerting Engine', () => {
  it('marks device critical and creates CPU + Memory alerts when > 90%', async () => {
    const db = createDatabase(':memory:');
    const deviceId = insertTestDevice(db);

    const highLoadCollector: DeviceCollectorFn = async () => ({
      reachability: 'ok',
      cpuPct: 94.8,
      memoryPct: 91.5,
      uptimeSeconds: 50000,
      interfaces: [
        {
          name: 'GigabitEthernet1/0/1',
          oper_status: 'up',
          admin_status: 'up',
          speed_mbps: 1000,
          description: 'UPLINK',
        },
      ],
      runningConfig: 'hostname test-sw-01.nyc\nend',
      pollDurationMs: 95,
      errorMessage: null,
    });

    const result = await pollSingleDevice(db, deviceId, {collector: highLoadCollector});
    expect(result.status).toBe('critical');
    expect(result.alertsTriggered).toBe(2);

    const alerts = db
      .prepare("SELECT metric_type, severity, status FROM alerts WHERE device_id = ? AND status = 'open'")
      .all(deviceId) as Array<{metric_type: string; severity: string; status: string}>;

    expect(alerts.map((a) => a.metric_type).sort()).toEqual(['cpu', 'memory']);
  });

  it('triggers interface_down warning alert when operational link is down', async () => {
    const db = createDatabase(':memory:');
    const deviceId = insertTestDevice(db);

    const downLinkCollector: DeviceCollectorFn = async () => ({
      reachability: 'ok',
      cpuPct: 22.0,
      memoryPct: 45.0,
      uptimeSeconds: 12000,
      interfaces: [
        {
          name: 'GigabitEthernet1/0/3',
          oper_status: 'down',
          admin_status: 'up',
          speed_mbps: 1000,
          description: 'AGG-TRUNK-A',
        },
      ],
      runningConfig: 'hostname test-sw-01.nyc\nend',
      pollDurationMs: 80,
      errorMessage: null,
    });

    const result = await pollSingleDevice(db, deviceId, {collector: downLinkCollector});
    expect(result.status).toBe('warning');
    expect(result.alertsTriggered).toBe(1);

    const alert = db
      .prepare('SELECT metric_type, severity FROM alerts WHERE device_id = ?')
      .get(deviceId) as {metric_type: string; severity: string};
    expect(alert.metric_type).toBe('interface_down');
    expect(alert.severity).toBe('warning');
  });

  it('catches device timeouts and collector exceptions without crashing pollAllDevices', async () => {
    const db = createDatabase(':memory:');
    const dev1 = insertTestDevice(db, 'healthy-sw-01.nyc');
    const dev2 = insertTestDevice(db, 'hung-sw-02.nyc');

    const flakyCollector: DeviceCollectorFn = async (device) => {
      if (device.id === dev2) {
        throw new Error('ECONNABORTED: SSH socket hangup');
      }
      return {
        reachability: 'ok',
        cpuPct: 18.0,
        memoryPct: 35.0,
        uptimeSeconds: 4000,
        interfaces: [],
        runningConfig: 'hostname healthy-sw-01.nyc\nend',
        pollDurationMs: 50,
        errorMessage: null,
      };
    };

    const summary = await pollAllDevices(db, flakyCollector);
    expect(summary.polledCount).toBe(2);
    expect(summary.errors).toBe(0);

    const dev1Row = db.prepare('SELECT status FROM devices WHERE id = ?').get(dev1) as {status: string};
    const dev2Row = db.prepare('SELECT status FROM devices WHERE id = ?').get(dev2) as {status: string};
    expect(dev1Row.status).toBe('online');
    expect(dev2Row.status).toBe('unreachable');

    const timeoutAlert = db
      .prepare('SELECT metric_type, message FROM alerts WHERE device_id = ?')
      .get(dev2) as {metric_type: string; message: string};
    expect(timeoutAlert.metric_type).toBe('poll_timeout');
    expect(timeoutAlert.message).toContain('SSH socket hangup');
  });

  it('creates new config backup versions only when config hash changes (unless manual capture)', async () => {
    const db = createDatabase(':memory:');
    const deviceId = insertTestDevice(db);

    const cfgV1 = 'hostname test-sw-01.nyc\nntp server 10.10.0.5\nend';
    const cfgV2 = 'hostname test-sw-01.nyc\nntp server 10.10.0.5\nlogging host 10.10.0.50\nend';

    await pollSingleDevice(db, deviceId, {
      collector: async () => ({
        reachability: 'ok',
        cpuPct: 20,
        memoryPct: 30,
        uptimeSeconds: 1000,
        interfaces: [],
        runningConfig: cfgV1,
        pollDurationMs: 40,
        errorMessage: null,
      }),
    });

    // Unchanged scheduled poll -> should NOT create duplicate backup
    const secondPoll = await pollSingleDevice(db, deviceId, {
      collector: async () => ({
        reachability: 'ok',
        cpuPct: 21,
        memoryPct: 31,
        uptimeSeconds: 1120,
        interfaces: [],
        runningConfig: cfgV1,
        pollDurationMs: 42,
        errorMessage: null,
      }),
    });
    expect(secondPoll.backupCreated).toBe(false);

    // Changed config -> should create v2
    const thirdPoll = await pollSingleDevice(db, deviceId, {
      collector: async () => ({
        reachability: 'ok',
        cpuPct: 22,
        memoryPct: 31,
        uptimeSeconds: 1240,
        interfaces: [],
        runningConfig: cfgV2,
        pollDurationMs: 45,
        errorMessage: null,
      }),
    });
    expect(thirdPoll.backupCreated).toBe(true);

    const backups = db
      .prepare('SELECT version_number, config_text FROM config_backups WHERE device_id = ? ORDER BY version_number ASC')
      .all(deviceId) as Array<{version_number: number; config_text: string}>;

    expect(backups).toHaveLength(2);
    const diff = diffConfigs(backups[0].config_text, backups[1].config_text);
    expect(diff.hasChanges).toBe(true);
    expect(diff.addedCount).toBe(1);
    expect(diff.removedCount).toBe(0);
  });
});
