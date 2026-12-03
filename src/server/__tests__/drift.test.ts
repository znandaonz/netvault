import {describe, expect, it} from 'vitest';
import {createDatabase} from '../db/database.ts';
import {encryptSecret} from '../services/cryptoVault.ts';
import {evaluateConfigDrift, normalizeConfigForDrift, validateIgnoreRegexes} from '../services/diffService.ts';
import {pollSingleDevice} from '../services/pollingService.ts';
import type {DeviceCollectorFn} from '../collectors/deviceCollector.ts';

function seedDevice(db: ReturnType<typeof createDatabase>, hostname = 'drift-sw-01.nyc') {
  const key = 'test-key-for-drift';
  const res = db
    .prepare(
      `INSERT INTO devices (
        hostname, ip_address, vendor, site, model, ssh_port, snmp_port,
        username_enc, password_enc, enable_secret_enc, snmp_community_enc,
        polling_enabled, collector_mode, simulation_profile, status
      ) VALUES (?, '10.10.5.10', 'cisco_ios', 'NYC-DC1', 'Catalyst 9300', 22, 161, ?, ?, '', '', 1, 'simulated', 'normal', 'online')`,
    )
    .run(hostname, encryptSecret('svc', key), encryptSecret('pass', key));
  return Number(res.lastInsertRowid);
}

describe('Phase 1: Golden Config & Drift Detection', () => {
  it('ignores timestamps, Building configuration, uptime lines, and custom regexes during drift evaluation', () => {
    const golden = [
      'Building configuration...',
      '! Last configuration change at 10:00:00 UTC Mon Dec 1 2026',
      'System uptime: 12 days, 4 hours',
      'ntp clock-period 17179869',
      'hostname core-sw-01.nyc',
      'ntp server 10.10.0.5',
      'end',
    ].join('\n');

    const runningWithOnlyNoiseChanges = [
      'Building configuration...',
      '! Last configuration change at 23:45:12 UTC Wed Dec 3 2026',
      'System uptime: 14 days, 9 hours',
      'ntp clock-period 17180123',
      'hostname core-sw-01.nyc',
      'ntp server 10.10.0.5',
      'end',
    ].join('\n');

    const evalNoiseOnly = evaluateConfigDrift(golden, runningWithOnlyNoiseChanges, [
      '^ntp clock-period\\s+',
    ]);
    expect(evalNoiseOnly.status).toBe('IN SYNC');
    expect(evalNoiseOnly.diff.hasChanges).toBe(false);
    expect(evalNoiseOnly.ignoredLinesCount).toBe(8);

    const runningWithRealDrift = [
      'Building configuration...',
      '! Last configuration change at 23:45:12 UTC Wed Dec 3 2026',
      'hostname core-sw-01.nyc',
      'ntp server 10.10.0.99',
      'end',
    ].join('\n');

    const evalDrifted = evaluateConfigDrift(golden, runningWithRealDrift, [
      '^ntp clock-period\\s+',
    ]);
    expect(evalDrifted.status).toBe('DRIFTED');
    expect(evalDrifted.diff.addedCount).toBe(1);
    expect(evalDrifted.diff.removedCount).toBe(1);
    expect(evalDrifted.diff.sideBySide.some((r) => r.rightType === 'added' && r.rightText.includes('10.10.0.99'))).toBe(true);
  });

  it('validates custom ignore regex syntax cleanly', () => {
    expect(validateIgnoreRegexes(['^!\\s*Time:', '^logging buffered']).valid).toBe(true);
    const bad = validateIgnoreRegexes(['[unclosed-bracket']);
    expect(bad.valid).toBe(false);
    expect(bad.invalidPattern).toBe('[unclosed-bracket');
    const norm = normalizeConfigForDrift('hostname sw1\nend', ['[unclosed-bracket']);
    expect(norm.normalizedText).toContain('hostname sw1');
  });

  it('evaluates drift on scheduled polls and creates an alert only when first becoming DRIFTED', async () => {
    const db = createDatabase(':memory:');
    const deviceId = seedDevice(db);

    const goldenCfg = 'hostname drift-sw-01.nyc\nntp server 10.10.0.5\nend';
    const driftedCfg = 'hostname drift-sw-01.nyc\nntp server 10.10.0.99\nend';

    const gRes = db
      .prepare(
        `INSERT INTO golden_configs (name, scope_type, device_id, config_text, sha256_hash, created_by)
         VALUES ('Baseline v1', 'device', ?, ?, 'hash1', 'admin')`,
      )
      .run(deviceId, goldenCfg);
    const goldenId = Number(gRes.lastInsertRowid);
    db.prepare('UPDATE devices SET golden_config_id = ? WHERE id = ?').run(goldenId, deviceId);

    // Poll 1: IN SYNC
    const inSyncCollector: DeviceCollectorFn = async () => ({
      reachability: 'ok',
      cpuPct: 20,
      memoryPct: 30,
      uptimeSeconds: 1000,
      interfaces: [],
      runningConfig: `Building configuration...\n${goldenCfg}`,
      pollDurationMs: 50,
      errorMessage: null,
    });
    const res1 = await pollSingleDevice(db, deviceId, {collector: inSyncCollector});
    expect(res1.driftStatus).toBe('IN SYNC');
    expect(res1.alertsTriggered).toBe(0);

    // Poll 2: First time DRIFTED -> creates 1 alert
    const driftedCollector: DeviceCollectorFn = async () => ({
      reachability: 'ok',
      cpuPct: 22,
      memoryPct: 31,
      uptimeSeconds: 1120,
      interfaces: [],
      runningConfig: driftedCfg,
      pollDurationMs: 55,
      errorMessage: null,
    });
    const res2 = await pollSingleDevice(db, deviceId, {collector: driftedCollector});
    expect(res2.driftStatus).toBe('DRIFTED');
    expect(res2.alertsTriggered).toBe(1);

    // Poll 3: Still DRIFTED -> does NOT create duplicate alert
    const res3 = await pollSingleDevice(db, deviceId, {collector: driftedCollector});
    expect(res3.driftStatus).toBe('DRIFTED');
    expect(res3.alertsTriggered).toBe(0);

    const alerts = db
      .prepare("SELECT id, metric_type, status FROM alerts WHERE device_id = ? AND metric_type = 'config_drift'")
      .all(deviceId) as Array<{id: number; metric_type: string; status: string}>;
    expect(alerts).toHaveLength(1);
    expect(alerts[0].status).toBe('open');
  });
});
