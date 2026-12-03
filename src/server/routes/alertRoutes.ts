import {Router} from 'express';
import type Database from 'better-sqlite3';
import {z} from 'zod';
import {requireAdmin, requireAuth, type AuthenticatedRequest} from '../middleware/auth.ts';
import {getSchedulerStatus, startPollingScheduler} from '../services/pollingService.ts';

const settingsSchema = z.object({
  poll_interval_seconds: z.number().int().min(15).max(3600).optional(),
  cpu_alert_threshold: z.number().min(10).max(100).optional(),
  memory_alert_threshold: z.number().min(10).max(100).optional(),
});

export function createAlertRouter(db: Database.Database): Router {
  const router = Router();

  router.get('/alerts', requireAuth, (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
    const severity = typeof req.query.severity === 'string' ? req.query.severity.trim() : 'all';
    const deviceId = req.query.deviceId ? Number(req.query.deviceId) : null;

    const rows = db
      .prepare(
        `SELECT a.id, a.device_id, d.hostname, d.ip_address, d.site, d.vendor,
                a.metric_type, a.severity, a.message, a.metric_value, a.threshold_value,
                a.status, a.acknowledged_by, a.created_at, a.acknowledged_at
         FROM alerts a
         JOIN devices d ON d.id = a.device_id
         ORDER BY CASE WHEN a.status = 'open' THEN 0 ELSE 1 END, a.created_at DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    const filtered = rows.filter((a) => {
      if (status !== 'all' && a.status !== status) return false;
      if (severity !== 'all' && a.severity !== severity) return false;
      if (deviceId && a.device_id !== deviceId) return false;
      return true;
    });

    res.json({alerts: filtered});
  });

  router.post('/alerts/:id/acknowledge', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid alert ID'});
      return;
    }

    const nowIso = new Date().toISOString();
    const actor = req.user?.username || 'admin';

    const result = db
      .prepare(
        "UPDATE alerts SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ? WHERE id = ? AND status = 'open'",
      )
      .run(actor, nowIso, id);

    if (result.changes === 0) {
      const exists = db.prepare('SELECT id, status FROM alerts WHERE id = ?').get(id) as
        | {id: number; status: string}
        | undefined;
      if (!exists) {
        res.status(404).json({error: 'Alert not found'});
        return;
      }
      res.status(409).json({error: 'Alert is already acknowledged'});
      return;
    }

    const updated = db
      .prepare(
        `SELECT a.*, d.hostname, d.ip_address, d.site
         FROM alerts a JOIN devices d ON d.id = a.device_id WHERE a.id = ?`,
      )
      .get(id);

    res.json({alert: updated});
  });

  router.get('/settings', requireAuth, (_req, res) => {
    const rows = db.prepare('SELECT key, value, updated_at FROM system_settings').all() as Array<{
      key: string;
      value: string;
      updated_at: string;
    }>;
    const settings: Record<string, number> = {};
    for (const r of rows) {
      settings[r.key] = Number(r.value);
    }
    res.json({
      settings,
      scheduler: getSchedulerStatus(),
    });
  });

  router.patch('/settings', requireAuth, requireAdmin, (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({error: 'Invalid threshold settings', details: parsed.error.flatten()});
      return;
    }

    const nowIso = new Date().toISOString();
    const upsert = db.prepare(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );

    const d = parsed.data;
    if (d.poll_interval_seconds !== undefined) {
      upsert.run('poll_interval_seconds', String(d.poll_interval_seconds), nowIso);
      startPollingScheduler(db, d.poll_interval_seconds);
    }
    if (d.cpu_alert_threshold !== undefined) {
      upsert.run('cpu_alert_threshold', String(d.cpu_alert_threshold), nowIso);
    }
    if (d.memory_alert_threshold !== undefined) {
      upsert.run('memory_alert_threshold', String(d.memory_alert_threshold), nowIso);
    }

    const rows = db.prepare('SELECT key, value FROM system_settings').all() as Array<{
      key: string;
      value: string;
    }>;
    const settings: Record<string, number> = {};
    for (const r of rows) {
      settings[r.key] = Number(r.value);
    }

    res.json({settings, scheduler: getSchedulerStatus()});
  });

  return router;
}
