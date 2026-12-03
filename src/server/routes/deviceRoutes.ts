import {Router} from 'express';
import type Database from 'better-sqlite3';
import {z} from 'zod';
import {serverConfig} from '../config.ts';
import {requireAdmin, requireAuth} from '../middleware/auth.ts';
import {encryptSecret} from '../services/cryptoVault.ts';
import {diffConfigs} from '../services/diffService.ts';
import {pollAllDevices, pollSingleDevice} from '../services/pollingService.ts';

const ipv4OrHostRegex =
  /^((25[0-5]|2[0-4]\d|[01]?\d\d?)(\.(25[0-5]|2[0-4]\d|[01]?\d\d?)){3}|[a-zA-Z0-9.-]{2,253})$/;

const createDeviceSchema = z.object({
  hostname: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-zA-Z0-9._-]+$/),
  ip_address: z.string().trim().regex(ipv4OrHostRegex, 'Must be a valid IPv4 address or hostname'),
  vendor: z.enum(['cisco_ios', 'cisco_nxos', 'arista_eos', 'juniper_junos']),
  site: z.string().trim().min(1).max(60).default('NYC-DC1'),
  model: z.string().trim().min(1).max(80).default('Managed Switch'),
  ssh_port: z.number().int().min(1).max(65535).default(22),
  snmp_port: z.number().int().min(1).max(65535).default(161),
  username: z.string().trim().min(1).max(80),
  password: z.string().min(1).max(200),
  enable_secret: z.string().max(200).optional().default(''),
  snmp_community: z.string().max(100).optional().default(''),
  polling_enabled: z.boolean().optional().default(true),
  collector_mode: z.enum(['simulated', 'live']).optional().default('simulated'),
  simulation_profile: z
    .enum(['normal', 'high_cpu', 'high_memory', 'interface_down', 'timeout', 'config_drift'])
    .optional()
    .default('normal'),
});

const updateDeviceSchema = z.object({
  hostname: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-zA-Z0-9._-]+$/)
    .optional(),
  ip_address: z.string().trim().regex(ipv4OrHostRegex).optional(),
  vendor: z.enum(['cisco_ios', 'cisco_nxos', 'arista_eos', 'juniper_junos']).optional(),
  site: z.string().trim().min(1).max(60).optional(),
  model: z.string().trim().min(1).max(80).optional(),
  ssh_port: z.number().int().min(1).max(65535).optional(),
  snmp_port: z.number().int().min(1).max(65535).optional(),
  username: z.string().trim().min(1).max(80).optional(),
  password: z.string().min(1).max(200).optional(),
  enable_secret: z.string().max(200).optional(),
  snmp_community: z.string().max(100).optional(),
  polling_enabled: z.boolean().optional(),
  collector_mode: z.enum(['simulated', 'live']).optional(),
  simulation_profile: z
    .enum(['normal', 'high_cpu', 'high_memory', 'interface_down', 'timeout', 'config_drift'])
    .optional(),
});

const pollTriggerSchema = z.object({
  captureBackup: z.boolean().optional().default(false),
});

export function createDeviceRouter(db: Database.Database): Router {
  const router = Router();

  router.get('/devices', requireAuth, (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const vendorFilter = typeof req.query.vendor === 'string' ? req.query.vendor.trim() : '';

    const rows = db
      .prepare(
        `SELECT
          d.id, d.hostname, d.ip_address, d.vendor, d.site, d.model,
          d.ssh_port, d.snmp_port, d.polling_enabled, d.collector_mode,
          d.simulation_profile, d.status, d.golden_config_id, d.drift_status,
          g.name as golden_config_name,
          d.last_polled_at, d.created_at,
          (SELECT cpu_pct FROM telemetry_samples t WHERE t.device_id = d.id ORDER BY t.polled_at DESC, t.id DESC LIMIT 1) as cpu_pct,
          (SELECT memory_pct FROM telemetry_samples t WHERE t.device_id = d.id ORDER BY t.polled_at DESC, t.id DESC LIMIT 1) as memory_pct,
          (SELECT uptime_seconds FROM telemetry_samples t WHERE t.device_id = d.id ORDER BY t.polled_at DESC, t.id DESC LIMIT 1) as uptime_seconds,
          (SELECT reachability FROM telemetry_samples t WHERE t.device_id = d.id ORDER BY t.polled_at DESC, t.id DESC LIMIT 1) as reachability,
          (SELECT COUNT(*) FROM config_backups b WHERE b.device_id = d.id) as backup_count,
          (SELECT MAX(captured_at) FROM config_backups b WHERE b.device_id = d.id) as last_backup_at,
          (SELECT COUNT(*) FROM alerts a WHERE a.device_id = d.id AND a.status = 'open') as open_alerts_count
        FROM devices d
        LEFT JOIN golden_configs g ON g.id = d.golden_config_id
        ORDER BY d.hostname ASC`,
      )
      .all() as Array<Record<string, unknown>>;

    const filtered = rows.filter((d) => {
      if (statusFilter && statusFilter !== 'all' && d.status !== statusFilter) {
        return false;
      }
      if (vendorFilter && vendorFilter !== 'all' && d.vendor !== vendorFilter) {
        return false;
      }
      if (search) {
        const hay = `${d.hostname} ${d.ip_address} ${d.site} ${d.model}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    res.json({devices: filtered});
  });

  router.post('/devices', requireAuth, requireAdmin, async (req, res) => {
    const parsed = createDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid device configuration', details: parsed.error.flatten()});
      return;
    }

    const d = parsed.data;
    const key = serverConfig.credentialEncryptionKey;

    try {
      const result = db
        .prepare(
          `INSERT INTO devices (
            hostname, ip_address, vendor, site, model, ssh_port, snmp_port,
            username_enc, password_enc, enable_secret_enc, snmp_community_enc,
            polling_enabled, collector_mode, simulation_profile, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'online')`,
        )
        .run(
          d.hostname,
          d.ip_address,
          d.vendor,
          d.site,
          d.model,
          d.ssh_port,
          d.snmp_port,
          encryptSecret(d.username, key),
          encryptSecret(d.password, key),
          encryptSecret(d.enable_secret, key),
          encryptSecret(d.snmp_community, key),
          d.polling_enabled ? 1 : 0,
          d.collector_mode,
          d.simulation_profile,
        );

      const deviceId = Number(result.lastInsertRowid);
      const pollResult = await pollSingleDevice(db, deviceId, {
        triggerType: 'manual',
        captureBackup: true,
      });

      const created = db
        .prepare(
          `SELECT id, hostname, ip_address, vendor, site, model, ssh_port, snmp_port,
                  polling_enabled, collector_mode, simulation_profile, status, last_polled_at, created_at
           FROM devices WHERE id = ?`,
        )
        .get(deviceId);

      res.status(201).json({device: created, initialPoll: pollResult});
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        res.status(409).json({error: 'A device with that hostname already exists'});
        return;
      }
      console.error('[devices/post] error:', err);
      res.status(500).json({error: 'Failed to create device'});
    }
  });

  router.get('/devices/:id', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }

    const device = db
      .prepare(
        `SELECT d.id, d.hostname, d.ip_address, d.vendor, d.site, d.model, d.ssh_port, d.snmp_port,
                d.polling_enabled, d.collector_mode, d.simulation_profile, d.status,
                d.golden_config_id, d.drift_status, g.name as golden_config_name,
                d.last_polled_at, d.created_at,
                (d.username_enc != '') as has_username,
                (d.password_enc != '') as has_password,
                (d.enable_secret_enc != '') as has_enable_secret,
                (d.snmp_community_enc != '') as has_snmp_community
         FROM devices d
         LEFT JOIN golden_configs g ON g.id = d.golden_config_id
         WHERE d.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    if (!device) {
      res.status(404).json({error: 'Device not found'});
      return;
    }

    const latestSample = db
      .prepare(
        `SELECT id, cpu_pct, memory_pct, uptime_seconds, interfaces_json,
                poll_duration_ms, reachability, error_message, polled_at
         FROM telemetry_samples WHERE device_id = ? ORDER BY polled_at DESC, id DESC LIMIT 1`,
      )
      .get(id) as Record<string, unknown> | undefined;

    const backups = db
      .prepare(
        `SELECT id, device_id, version_number, sha256_hash, byte_size, trigger_type, changed_from_prev, captured_at
         FROM config_backups WHERE device_id = ? ORDER BY version_number DESC`,
      )
      .all(id);

    const openAlerts = db
      .prepare(
        `SELECT id, device_id, metric_type, severity, message, metric_value, threshold_value, status, created_at
         FROM alerts WHERE device_id = ? AND status = 'open' ORDER BY created_at DESC`,
      )
      .all(id);

    let interfaces: unknown[] = [];
    if (latestSample && typeof latestSample.interfaces_json === 'string') {
      try {
        interfaces = JSON.parse(latestSample.interfaces_json);
      } catch {
        interfaces = [];
      }
    }

    res.json({
      device,
      latestSample: latestSample
        ? {
            ...latestSample,
            interfaces,
          }
        : null,
      backups,
      openAlerts,
    });
  });

  router.patch('/devices/:id', requireAuth, requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }

    const parsed = updateDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid update payload', details: parsed.error.flatten()});
      return;
    }

    const existing = db.prepare('SELECT id FROM devices WHERE id = ?').get(id);
    if (!existing) {
      res.status(404).json({error: 'Device not found'});
      return;
    }

    const updates: string[] = [];
    const params: unknown[] = [];
    const key = serverConfig.credentialEncryptionKey;
    const d = parsed.data;

    if (d.hostname !== undefined) {
      updates.push('hostname = ?');
      params.push(d.hostname);
    }
    if (d.ip_address !== undefined) {
      updates.push('ip_address = ?');
      params.push(d.ip_address);
    }
    if (d.vendor !== undefined) {
      updates.push('vendor = ?');
      params.push(d.vendor);
    }
    if (d.site !== undefined) {
      updates.push('site = ?');
      params.push(d.site);
    }
    if (d.model !== undefined) {
      updates.push('model = ?');
      params.push(d.model);
    }
    if (d.ssh_port !== undefined) {
      updates.push('ssh_port = ?');
      params.push(d.ssh_port);
    }
    if (d.snmp_port !== undefined) {
      updates.push('snmp_port = ?');
      params.push(d.snmp_port);
    }
    if (d.username !== undefined) {
      updates.push('username_enc = ?');
      params.push(encryptSecret(d.username, key));
    }
    if (d.password !== undefined) {
      updates.push('password_enc = ?');
      params.push(encryptSecret(d.password, key));
    }
    if (d.enable_secret !== undefined) {
      updates.push('enable_secret_enc = ?');
      params.push(encryptSecret(d.enable_secret, key));
    }
    if (d.snmp_community !== undefined) {
      updates.push('snmp_community_enc = ?');
      params.push(encryptSecret(d.snmp_community, key));
    }
    if (d.polling_enabled !== undefined) {
      updates.push('polling_enabled = ?');
      params.push(d.polling_enabled ? 1 : 0);
    }
    if (d.collector_mode !== undefined) {
      updates.push('collector_mode = ?');
      params.push(d.collector_mode);
    }
    if (d.simulation_profile !== undefined) {
      updates.push('simulation_profile = ?');
      params.push(d.simulation_profile);
    }

    if (updates.length === 0) {
      res.status(400).json({error: 'No valid fields provided for update'});
      return;
    }

    params.push(id);
    try {
      db.prepare(`UPDATE devices SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      const updated = db
        .prepare(
          `SELECT id, hostname, ip_address, vendor, site, model, ssh_port, snmp_port,
                  polling_enabled, collector_mode, simulation_profile, status, last_polled_at, created_at
           FROM devices WHERE id = ?`,
        )
        .get(id);
      res.json({device: updated});
    } catch {
      res.status(409).json({error: 'Hostname conflict or invalid update'});
    }
  });

  router.delete('/devices/:id', requireAuth, requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }
    const result = db.prepare('DELETE FROM devices WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({error: 'Device not found'});
      return;
    }
    res.json({deleted: true});
  });

  router.get('/devices/:id/history', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 30));
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }

    const deviceExists = db.prepare('SELECT id FROM devices WHERE id = ?').get(id);
    if (!deviceExists) {
      res.status(404).json({error: 'Device not found'});
      return;
    }

    const samples = db
      .prepare(
        `SELECT id, cpu_pct, memory_pct, uptime_seconds, poll_duration_ms, reachability, error_message, polled_at
         FROM telemetry_samples WHERE device_id = ? ORDER BY polled_at DESC, id DESC LIMIT ?`,
      )
      .all(id, limit);

    res.json({history: samples});
  });

  router.get('/devices/:id/backups', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }

    const backups = db
      .prepare(
        `SELECT id, device_id, version_number, sha256_hash, byte_size, trigger_type, changed_from_prev, captured_at
         FROM config_backups WHERE device_id = ? ORDER BY version_number DESC`,
      )
      .all(id);

    res.json({backups});
  });

  router.get('/devices/:id/backups/diff', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }

    const fromId = Number(req.query.from);
    const toId = Number(req.query.to);

    if (!Number.isInteger(fromId) || !Number.isInteger(toId)) {
      res.status(400).json({error: 'Query parameters "from" and "to" backup IDs are required'});
      return;
    }

    const fromBackup = db
      .prepare(
        'SELECT id, version_number, config_text, sha256_hash, captured_at FROM config_backups WHERE id = ? AND device_id = ?',
      )
      .get(fromId, id) as
      | {id: number; version_number: number; config_text: string; sha256_hash: string; captured_at: string}
      | undefined;

    const toBackup = db
      .prepare(
        'SELECT id, version_number, config_text, sha256_hash, captured_at FROM config_backups WHERE id = ? AND device_id = ?',
      )
      .get(toId, id) as
      | {id: number; version_number: number; config_text: string; sha256_hash: string; captured_at: string}
      | undefined;

    if (!fromBackup || !toBackup) {
      res.status(404).json({error: 'One or both backup versions were not found for this device'});
      return;
    }

    const diff = diffConfigs(fromBackup.config_text, toBackup.config_text);
    res.json({
      from: {
        id: fromBackup.id,
        version_number: fromBackup.version_number,
        sha256_hash: fromBackup.sha256_hash,
        captured_at: fromBackup.captured_at,
      },
      to: {
        id: toBackup.id,
        version_number: toBackup.version_number,
        sha256_hash: toBackup.sha256_hash,
        captured_at: toBackup.captured_at,
      },
      diff,
    });
  });

  router.get('/devices/:id/backups/:backupId', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    const backupId = Number(req.params.backupId);
    if (!Number.isInteger(id) || !Number.isInteger(backupId)) {
      res.status(400).json({error: 'Invalid device or backup ID'});
      return;
    }

    const backup = db
      .prepare(
        `SELECT id, device_id, version_number, config_text, sha256_hash, byte_size, trigger_type, changed_from_prev, captured_at
         FROM config_backups WHERE id = ? AND device_id = ?`,
      )
      .get(backupId, id);

    if (!backup) {
      res.status(404).json({error: 'Backup snapshot not found'});
      return;
    }

    res.json({backup});
  });

  router.post('/devices/:id/poll', requireAuth, requireAdmin, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }

    const parsed = pollTriggerSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid poll options'});
      return;
    }

    try {
      const result = await pollSingleDevice(db, id, {
        triggerType: 'manual',
        captureBackup: parsed.data.captureBackup,
      });
      res.json({result});
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Poll failed';
      res.status(msg.includes('not found') ? 404 : 500).json({error: msg});
    }
  });

  router.post('/poll-all', requireAuth, requireAdmin, async (_req, res) => {
    const summary = await pollAllDevices(db);
    res.json(summary);
  });

  return router;
}
