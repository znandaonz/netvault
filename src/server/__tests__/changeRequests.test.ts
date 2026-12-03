import {describe, expect, it} from 'vitest';
import {serverConfig} from '../config.ts';
import {createDatabase} from '../db/database.ts';
import {
  approveChangeRequest,
  ChangeRequestError,
  createChangeRequest,
  executeChangeRequest,
  rejectChangeRequest,
  rollbackChangeRequest,
  type ActorContext,
} from '../services/changeRequestService.ts';
import {encryptSecret} from '../services/cryptoVault.ts';
import {computeConfigHash} from '../services/diffService.ts';

function seedTestUsers(db: ReturnType<typeof createDatabase>) {
  db.prepare(
    `INSERT OR IGNORE INTO users (id, username, email, password_hash, role) VALUES
      (1, 'admin-a', 'admin-a@noc.local', 'hash-a', 'admin'),
      (2, 'admin-b', 'admin-b@noc.local', 'hash-b', 'admin'),
      (3, 'viewer-1', 'viewer-1@noc.local', 'hash-v', 'read-only')`,
  ).run();
}

function seedSwitchWithGolden(
  db: ReturnType<typeof createDatabase>,
  opts: {hostname?: string; profile?: 'normal' | 'config_drift' | 'timeout'} = {},
) {
  seedTestUsers(db);
  const key = serverConfig.credentialEncryptionKey;
  const hostname = opts.hostname || 'spine-sw-01.nyc';
  const profile = opts.profile || 'config_drift';

  const goldenConfig = [
    `hostname ${hostname}`,
    'ntp server 10.10.0.5 prefer',
    'logging host 10.10.0.50',
    'end',
  ].join('\n');

  const driftedRunning = [
    `hostname ${hostname}`,
    'ntp server 10.10.0.99 burst',
    'logging host 10.10.0.50',
    'end',
  ].join('\n');

  const devRes = db
    .prepare(
      `INSERT INTO devices (
        hostname, ip_address, vendor, site, model, ssh_port, snmp_port,
        username_enc, password_enc, enable_secret_enc, snmp_community_enc,
        polling_enabled, collector_mode, simulation_profile, status, drift_status
      ) VALUES (?, '10.10.1.10', 'cisco_ios', 'NYC-DC1', 'Catalyst 9500', 22, 161, ?, ?, '', '', 1, 'simulated', ?, 'online', 'DRIFTED')`,
    )
    .run(hostname, encryptSecret('netops-svc', key), encryptSecret('secret-pw', key), profile);
  const deviceId = Number(devRes.lastInsertRowid);

  db.prepare(
    `INSERT INTO config_backups (device_id, version_number, config_text, sha256_hash, byte_size, trigger_type, changed_from_prev)
     VALUES (?, 1, ?, ?, ?, 'scheduled', 1)`,
  ).run(deviceId, driftedRunning, computeConfigHash(driftedRunning), Buffer.byteLength(driftedRunning));

  const gRes = db
    .prepare(
      `INSERT INTO golden_configs (name, scope_type, device_id, config_text, sha256_hash, created_by)
       VALUES ('NYC Golden Baseline', 'device', ?, ?, ?, 'admin-a')`,
    )
    .run(deviceId, goldenConfig, computeConfigHash(goldenConfig));
  const goldenId = Number(gRes.lastInsertRowid);

  db.prepare('UPDATE devices SET golden_config_id = ? WHERE id = ?').run(goldenId, deviceId);

  return {deviceId, goldenConfig, driftedRunning};
}

const adminA: ActorContext = {userId: 1, username: 'admin-a', role: 'admin'};
const adminB: ActorContext = {userId: 2, username: 'admin-b', role: 'admin'};
const readOnlyUser: ActorContext = {userId: 3, username: 'viewer-1', role: 'read-only'};

describe('Phase 2: Change Requests, Self-Approve Rule & Status Transitions', () => {
  it('enforces no self-approve rule unless emergency flag is set and logs loudly', () => {
    const db = createDatabase(':memory:');
    const {deviceId, goldenConfig} = seedSwitchWithGolden(db);

    const cr = createChangeRequest(
      db,
      {
        title: 'Remediate spine-sw-01 to golden',
        reason: 'Remove rogue NTP server',
        requestType: 'remediate_golden',
        targetDeviceIds: [deviceId],
        configText: goldenConfig,
      },
      adminA,
    );

    expect(cr.status).toBe('PENDING');
    expect(cr.requested_by).toBe('admin-a');
    expect(cr.diff_preview[0].addedCount).toBe(1);
    expect(cr.diff_preview[0].removedCount).toBe(1);

    // Same admin attempting approval without emergency must fail
    expect(() => approveChangeRequest(db, cr.id, adminA)).toThrowError(ChangeRequestError);
    try {
      approveChangeRequest(db, cr.id, adminA);
    } catch (err) {
      expect((err as ChangeRequestError).statusCode).toBe(401);
      expect((err as ChangeRequestError).message).toContain('Self-approval blocked');
    }

    // Read-only user cannot approve
    expect(() => approveChangeRequest(db, cr.id, readOnlyUser)).toThrowError(ChangeRequestError);

    // Emergency override allows self-approve AND writes loud audit entry
    const emergencyApproved = approveChangeRequest(db, cr.id, adminA, {isEmergency: true});
    expect(emergencyApproved.status).toBe('APPROVED');
    expect(emergencyApproved.is_emergency).toBe(true);
    expect(emergencyApproved.approved_by).toBe('admin-a');

    const auditRows = db
      .prepare('SELECT action, is_emergency, details_json FROM audit_log WHERE entity_id = ?')
      .all(cr.id) as Array<{action: string; is_emergency: number; details_json: string}>;

    expect(auditRows.some((r) => r.action === 'change_request.self_approve_blocked')).toBe(true);
    const loudRow = auditRows.find((r) => r.action === 'change_request.emergency_self_approve');
    expect(loudRow).toBeDefined();
    expect(loudRow?.is_emergency).toBe(1);
    expect(loudRow?.details_json).toContain('EMERGENCY SELF-APPROVAL OVERRIDE USED');
  });

  it('enforces PENDING -> APPROVED -> EXECUTING -> SUCCESS, post-change backup, and ROLLED_BACK', async () => {
    const db = createDatabase(':memory:');
    const {deviceId, goldenConfig} = seedSwitchWithGolden(db, {profile: 'config_drift'});

    const cr = createChangeRequest(
      db,
      {
        title: 'Restore golden NTP configuration',
        reason: 'CHG-1029 compliance remediation',
        requestType: 'remediate_golden',
        targetDeviceIds: [deviceId],
        configText: goldenConfig,
      },
      adminA,
    );

    // Cannot execute while still PENDING
    await expect(executeChangeRequest(db, cr.id, adminB)).rejects.toMatchObject({
      statusCode: 409,
    });

    // Peer admin approves
    const approved = approveChangeRequest(db, cr.id, adminB);
    expect(approved.status).toBe('APPROVED');
    expect(approved.is_emergency).toBe(false);

    // Execute in simulated mock mode
    const executed = await executeChangeRequest(db, cr.id, adminB);
    expect(executed.status).toBe('SUCCESS');
    expect(executed.execution_log).toContain('Post-change backup v2 captured');
    expect(executed.execution_log).toContain('drift=IN SYNC');

    // Device drift status updated to IN SYNC and simulation_profile cleared from config_drift
    const devRow = db
      .prepare('SELECT drift_status, simulation_profile FROM devices WHERE id = ?')
      .get(deviceId) as {drift_status: string; simulation_profile: string};
    expect(devRow.drift_status).toBe('IN SYNC');
    expect(devRow.simulation_profile).toBe('normal');

    // Cannot execute an already SUCCESS change request
    await expect(executeChangeRequest(db, cr.id, adminB)).rejects.toMatchObject({
      statusCode: 409,
    });

    // Rollback from SUCCESS -> ROLLED_BACK restores pre-change v1 snapshot
    const rolledBack = await rollbackChangeRequest(db, cr.id, adminB);
    expect(rolledBack.status).toBe('ROLLED_BACK');
    expect(rolledBack.execution_log).toContain('Restored v1');

    const devAfterRollback = db
      .prepare('SELECT drift_status FROM devices WHERE id = ?')
      .get(deviceId) as {drift_status: string};
    expect(devAfterRollback.drift_status).toBe('DRIFTED');
  });

  it('handles REJECTED transitions and SSH push timeouts -> FAILED without crashing', async () => {
    const db = createDatabase(':memory:');
    const {deviceId: normalDevId, goldenConfig} = seedSwitchWithGolden(db, {
      hostname: 'edge-sw-01.nyc',
      profile: 'normal',
    });
    const {deviceId: timeoutDevId} = seedSwitchWithGolden(db, {
      hostname: 'timeout-sw-02.nyc',
      profile: 'timeout',
    });

    // Rejection path: PENDING -> REJECTED cannot be approved or executed
    const crReject = createChangeRequest(
      db,
      {
        title: 'Test rejection transition',
        reason: 'Missing maintenance window',
        requestType: 'push_config',
        targetDeviceIds: [normalDevId],
        configText: goldenConfig,
      },
      adminA,
    );

    const rejected = rejectChangeRequest(db, crReject.id, adminB, 'Wait for Saturday window');
    expect(rejected.status).toBe('REJECTED');
    expect(rejected.rejection_reason).toBe('Wait for Saturday window');

    expect(() => approveChangeRequest(db, crReject.id, adminB)).toThrowError(ChangeRequestError);
    await expect(executeChangeRequest(db, crReject.id, adminB)).rejects.toMatchObject({
      statusCode: 409,
    });

    // Timeout failure path: APPROVED -> EXECUTING -> FAILED cleanly without throwing
    const crTimeout = createChangeRequest(
      db,
      {
        title: 'Push config to unreachable timeout device',
        reason: 'Verify timeout isolation',
        requestType: 'push_config',
        targetDeviceIds: [timeoutDevId],
        configText: goldenConfig,
      },
      adminA,
    );

    approveChangeRequest(db, crTimeout.id, adminB);
    const failed = await executeChangeRequest(db, crTimeout.id, adminB, {timeoutMs: 120});
    expect(failed.status).toBe('FAILED');
    expect(failed.execution_log).toContain('FAILED');
  });
});
