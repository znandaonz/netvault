import {Router} from 'express';
import type Database from 'better-sqlite3';
import {z} from 'zod';
import {requireAdmin, requireAuth, type AuthenticatedRequest} from '../middleware/auth.ts';
import {recordAuditLog} from '../services/auditService.ts';
import {
  computeConfigHash,
  evaluateConfigDrift,
  validateIgnoreRegexes,
} from '../services/diffService.ts';
import {evaluateAndRecordDrift, getGlobalIgnoreRegexes} from '../services/driftService.ts';

const setDeviceGoldenSchema = z.object({
  backupId: z.number().int().positive().optional(),
  configText: z.string().min(1).max(500_000).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  ignorePatterns: z.array(z.string().max(256)).max(50).optional().default([]),
});

const assignGroupGoldenSchema = z.object({
  name: z.string().trim().min(2).max(120),
  groupKey: z.string().trim().min(1).max(80).default('custom-group'),
  deviceIds: z.array(z.number().int().positive()).min(1).max(200),
  backupId: z.number().int().positive().optional(),
  goldenConfigId: z.number().int().positive().optional(),
  configText: z.string().min(1).max(500_000).optional(),
  ignorePatterns: z.array(z.string().max(256)).max(50).optional().default([]),
});

const ignoreRulesSchema = z.object({
  patterns: z.array(z.string().trim().min(1).max(256)).max(100),
});

export function createGoldenRouter(db: Database.Database): Router {
  const router = Router();

  router.get('/golden-configs', requireAuth, (_req, res) => {
    const rows = db
      .prepare(
        `SELECT g.id, g.name, g.scope_type, g.device_id, g.group_key, g.source_backup_id,
                g.sha256_hash, g.ignore_patterns_json, g.created_by, g.created_at, g.updated_at,
                (SELECT COUNT(*) FROM devices d WHERE d.golden_config_id = g.id) as assigned_device_count,
                (SELECT COUNT(*) FROM devices d WHERE d.golden_config_id = g.id AND d.drift_status = 'DRIFTED') as drifted_device_count
         FROM golden_configs g
         ORDER BY g.updated_at DESC, g.id DESC`,
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      goldenConfigs: rows.map((r) => ({
        ...r,
        ignore_patterns: (() => {
          try {
            return JSON.parse(String(r.ignore_patterns_json || '[]'));
          } catch {
            return [];
          }
        })(),
      })),
    });
  });

  router.post(
    '/devices/:id/golden',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      const deviceId = Number(req.params.id);
      if (!Number.isInteger(deviceId) || deviceId <= 0) {
        res.status(400).json({error: 'Invalid device ID'});
        return;
      }

      const parsed = setDeviceGoldenSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid golden config payload',
        });
        return;
      }

      const regexCheck = validateIgnoreRegexes(parsed.data.ignorePatterns);
      if (!regexCheck.valid) {
        res.status(400).json({
          error: `Invalid ignore regex pattern: ${regexCheck.invalidPattern}`,
        });
        return;
      }

      const device = db
        .prepare('SELECT id, hostname FROM devices WHERE id = ?')
        .get(deviceId) as {id: number; hostname: string} | undefined;
      if (!device) {
        res.status(404).json({error: 'Device not found'});
        return;
      }

      let configText = parsed.data.configText || '';
      let sourceBackupId: number | null = parsed.data.backupId ?? null;
      let defaultName = `${device.hostname} Golden Baseline`;

      if (sourceBackupId) {
        const backup = db
          .prepare(
            'SELECT id, version_number, config_text FROM config_backups WHERE id = ? AND device_id = ?',
          )
          .get(sourceBackupId, deviceId) as
          | {id: number; version_number: number; config_text: string}
          | undefined;
        if (!backup) {
          res.status(404).json({error: 'Backup snapshot not found for this device'});
          return;
        }
        configText = backup.config_text;
        defaultName = `${device.hostname} Golden v${backup.version_number}`;
      } else if (!configText) {
        const latestBackup = db
          .prepare(
            'SELECT id, version_number, config_text FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
          )
          .get(deviceId) as
          | {id: number; version_number: number; config_text: string}
          | undefined;
        if (!latestBackup) {
          res.status(400).json({error: 'No backup snapshot or configText provided'});
          return;
        }
        sourceBackupId = latestBackup.id;
        configText = latestBackup.config_text;
        defaultName = `${device.hostname} Golden v${latestBackup.version_number}`;
      }

      const nowIso = new Date().toISOString();
      const sha256 = computeConfigHash(configText);
      const name = parsed.data.name || defaultName;
      const actor = req.user?.username || 'admin';

      const insertRes = db
        .prepare(
          `INSERT INTO golden_configs (
            name, scope_type, device_id, group_key, source_backup_id,
            config_text, sha256_hash, ignore_patterns_json, created_by, created_at, updated_at
          ) VALUES (?, 'device', ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          name,
          deviceId,
          sourceBackupId,
          configText,
          sha256,
          JSON.stringify(parsed.data.ignorePatterns),
          actor,
          nowIso,
          nowIso,
        );

      const goldenId = Number(insertRes.lastInsertRowid);
      db.prepare('UPDATE devices SET golden_config_id = ? WHERE id = ?').run(goldenId, deviceId);

      const latestRunning = db
        .prepare(
          'SELECT id, config_text FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
        )
        .get(deviceId) as {id: number; config_text: string} | undefined;

      let driftOutcome = null;
      if (latestRunning) {
        driftOutcome = evaluateAndRecordDrift(
          db,
          deviceId,
          latestRunning.id,
          latestRunning.config_text,
          nowIso,
        );
      }

      recordAuditLog(db, {
        actorId: req.user?.userId ?? null,
        actorUsername: actor,
        actorRole: req.user?.role ?? 'admin',
        action: 'golden.assign_device',
        entityType: 'device',
        entityId: deviceId,
        details: {goldenConfigId: goldenId, name, sourceBackupId},
      });

      res.status(201).json({
        goldenConfigId: goldenId,
        name,
        driftStatus: driftOutcome?.status ?? 'IN SYNC',
      });
    },
  );

  router.post(
    '/golden-configs/assign-group',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      const parsed = assignGroupGoldenSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid group assignment payload',
        });
        return;
      }

      const regexCheck = validateIgnoreRegexes(parsed.data.ignorePatterns);
      if (!regexCheck.valid) {
        res.status(400).json({
          error: `Invalid ignore regex pattern: ${regexCheck.invalidPattern}`,
        });
        return;
      }

      const d = parsed.data;
      const actor = req.user?.username || 'admin';
      const nowIso = new Date().toISOString();

      let goldenId = d.goldenConfigId ?? null;
      let configText = d.configText || '';

      if (goldenId) {
        const existingGolden = db
          .prepare('SELECT id, config_text FROM golden_configs WHERE id = ?')
          .get(goldenId) as {id: number; config_text: string} | undefined;
        if (!existingGolden) {
          res.status(404).json({error: 'Golden config template not found'});
          return;
        }
        configText = existingGolden.config_text;
      } else {
        if (d.backupId) {
          const b = db
            .prepare('SELECT id, config_text FROM config_backups WHERE id = ?')
            .get(d.backupId) as {id: number; config_text: string} | undefined;
          if (!b) {
            res.status(404).json({error: 'Source backup not found'});
            return;
          }
          configText = b.config_text;
        }

        if (!configText) {
          res.status(400).json({error: 'Provide goldenConfigId, backupId, or configText'});
          return;
        }

        const insertRes = db
          .prepare(
            `INSERT INTO golden_configs (
              name, scope_type, device_id, group_key, source_backup_id,
              config_text, sha256_hash, ignore_patterns_json, created_by, created_at, updated_at
            ) VALUES (?, 'group', NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            d.name,
            d.groupKey,
            d.backupId ?? null,
            configText,
            computeConfigHash(configText),
            JSON.stringify(d.ignorePatterns),
            actor,
            nowIso,
            nowIso,
          );
        goldenId = Number(insertRes.lastInsertRowid);
      }

      const results: Array<{deviceId: number; hostname: string; driftStatus: string}> = [];

      for (const devId of d.deviceIds) {
        const dev = db.prepare('SELECT id, hostname FROM devices WHERE id = ?').get(devId) as
          | {id: number; hostname: string}
          | undefined;
        if (!dev) continue;

        db.prepare('UPDATE devices SET golden_config_id = ? WHERE id = ?').run(goldenId, devId);
        const latestBackup = db
          .prepare(
            'SELECT id, config_text FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
          )
          .get(devId) as {id: number; config_text: string} | undefined;

        if (latestBackup) {
          const outcome = evaluateAndRecordDrift(
            db,
            devId,
            latestBackup.id,
            latestBackup.config_text,
            nowIso,
          );
          results.push({deviceId: devId, hostname: dev.hostname, driftStatus: outcome.status});
        } else {
          db.prepare("UPDATE devices SET drift_status = 'IN SYNC' WHERE id = ?").run(devId);
          results.push({deviceId: devId, hostname: dev.hostname, driftStatus: 'IN SYNC'});
        }
      }

      recordAuditLog(db, {
        actorId: req.user?.userId ?? null,
        actorUsername: actor,
        actorRole: req.user?.role ?? 'admin',
        action: 'golden.assign_group',
        entityType: 'golden_config',
        entityId: goldenId,
        details: {groupKey: d.groupKey, deviceIds: d.deviceIds, assignedCount: results.length},
      });

      res.status(201).json({goldenConfigId: goldenId, assigned: results});
    },
  );

  router.get('/devices/:id/drift', requireAuth, (req, res) => {
    const deviceId = Number(req.params.id);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      res.status(400).json({error: 'Invalid device ID'});
      return;
    }

    const device = db
      .prepare(
        `SELECT id, hostname, ip_address, vendor, site, model, golden_config_id, drift_status
         FROM devices WHERE id = ?`,
      )
      .get(deviceId) as
      | {
          id: number;
          hostname: string;
          ip_address: string;
          vendor: string;
          site: string;
          model: string;
          golden_config_id: number | null;
          drift_status: string;
        }
      | undefined;

    if (!device) {
      res.status(404).json({error: 'Device not found'});
      return;
    }

    const latestBackup = db
      .prepare(
        `SELECT id, version_number, config_text, sha256_hash, captured_at
         FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1`,
      )
      .get(deviceId) as
      | {
          id: number;
          version_number: number;
          config_text: string;
          sha256_hash: string;
          captured_at: string;
        }
      | undefined;

    const globalIgnoreRegexes = getGlobalIgnoreRegexes(db);

    if (!device.golden_config_id) {
      res.json({
        device,
        goldenConfig: null,
        latestBackup: latestBackup
          ? {
              id: latestBackup.id,
              version_number: latestBackup.version_number,
              sha256_hash: latestBackup.sha256_hash,
              captured_at: latestBackup.captured_at,
            }
          : null,
        evaluation: null,
        globalIgnoreRegexes,
        history: [],
      });
      return;
    }

    const golden = db
      .prepare(
        `SELECT id, name, scope_type, group_key, source_backup_id, config_text, sha256_hash, ignore_patterns_json, created_by, created_at, updated_at
         FROM golden_configs WHERE id = ?`,
      )
      .get(device.golden_config_id) as
      | {
          id: number;
          name: string;
          scope_type: string;
          group_key: string | null;
          source_backup_id: number | null;
          config_text: string;
          sha256_hash: string;
          ignore_patterns_json: string;
          created_by: string;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!golden) {
      res.json({
        device: {...device, drift_status: 'NO GOLDEN SET'},
        goldenConfig: null,
        latestBackup: null,
        evaluation: null,
        globalIgnoreRegexes,
        history: [],
      });
      return;
    }

    let goldenPatterns: string[] = [];
    try {
      goldenPatterns = JSON.parse(golden.ignore_patterns_json);
    } catch {
      goldenPatterns = [];
    }

    const evaluation = latestBackup
      ? evaluateConfigDrift(golden.config_text, latestBackup.config_text, [
          ...globalIgnoreRegexes,
          ...goldenPatterns,
        ])
      : null;

    const history = db
      .prepare(
        `SELECT id, status, added_count, removed_count, ignored_lines_count, checked_at
         FROM drift_results WHERE device_id = ? ORDER BY checked_at DESC, id DESC LIMIT 20`,
      )
      .all(deviceId);

    res.json({
      device,
      goldenConfig: {
        id: golden.id,
        name: golden.name,
        scope_type: golden.scope_type,
        group_key: golden.group_key,
        source_backup_id: golden.source_backup_id,
        sha256_hash: golden.sha256_hash,
        config_text: golden.config_text,
        ignore_patterns: goldenPatterns,
        created_by: golden.created_by,
        created_at: golden.created_at,
        updated_at: golden.updated_at,
      },
      latestBackup: latestBackup
        ? {
            id: latestBackup.id,
            version_number: latestBackup.version_number,
            sha256_hash: latestBackup.sha256_hash,
            captured_at: latestBackup.captured_at,
          }
        : null,
      evaluation,
      globalIgnoreRegexes,
      history,
    });
  });

  router.post(
    '/devices/:id/drift/accept-golden',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      const deviceId = Number(req.params.id);
      if (!Number.isInteger(deviceId) || deviceId <= 0) {
        res.status(400).json({error: 'Invalid device ID'});
        return;
      }

      const device = db
        .prepare('SELECT id, hostname FROM devices WHERE id = ?')
        .get(deviceId) as {id: number; hostname: string} | undefined;
      if (!device) {
        res.status(404).json({error: 'Device not found'});
        return;
      }

      const latestBackup = db
        .prepare(
          'SELECT id, version_number, config_text, sha256_hash FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
        )
        .get(deviceId) as
        | {id: number; version_number: number; config_text: string; sha256_hash: string}
        | undefined;

      if (!latestBackup) {
        res.status(400).json({error: 'No running config backup exists to promote as golden'});
        return;
      }

      const nowIso = new Date().toISOString();
      const actor = req.user?.username || 'admin';
      const name = `${device.hostname} Golden v${latestBackup.version_number}`;

      const insertRes = db
        .prepare(
          `INSERT INTO golden_configs (
            name, scope_type, device_id, group_key, source_backup_id,
            config_text, sha256_hash, ignore_patterns_json, created_by, created_at, updated_at
          ) VALUES (?, 'device', ?, NULL, ?, ?, ?, '[]', ?, ?, ?)`,
        )
        .run(
          name,
          deviceId,
          latestBackup.id,
          latestBackup.config_text,
          latestBackup.sha256_hash,
          actor,
          nowIso,
          nowIso,
        );

      const goldenId = Number(insertRes.lastInsertRowid);
      db.prepare('UPDATE devices SET golden_config_id = ? WHERE id = ?').run(goldenId, deviceId);

      const outcome = evaluateAndRecordDrift(
        db,
        deviceId,
        latestBackup.id,
        latestBackup.config_text,
        nowIso,
      );

      recordAuditLog(db, {
        actorId: req.user?.userId ?? null,
        actorUsername: actor,
        actorRole: req.user?.role ?? 'admin',
        action: 'golden.accept_running',
        entityType: 'device',
        entityId: deviceId,
        details: {goldenConfigId: goldenId, backupVersion: latestBackup.version_number},
      });

      res.json({
        goldenConfigId: goldenId,
        name,
        driftStatus: outcome.status,
      });
    },
  );

  router.get('/settings/ignore-rules', requireAuth, (_req, res) => {
    res.json({patterns: getGlobalIgnoreRegexes(db)});
  });

  router.patch(
    '/settings/ignore-rules',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      const parsed = ignoreRulesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({error: 'Invalid ignore regex list'});
        return;
      }

      const check = validateIgnoreRegexes(parsed.data.patterns);
      if (!check.valid) {
        res.status(400).json({error: `Invalid regex syntax: ${check.invalidPattern}`});
        return;
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO system_settings (key, value, updated_at) VALUES ('drift_ignore_regexes', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(JSON.stringify(parsed.data.patterns), nowIso);

      // Re-evaluate drift across all devices that have a golden config assigned
      const assignedDevices = db
        .prepare('SELECT id FROM devices WHERE golden_config_id IS NOT NULL')
        .all() as Array<{id: number}>;
      for (const dev of assignedDevices) {
        const latestBackup = db
          .prepare(
            'SELECT id, config_text FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
          )
          .get(dev.id) as {id: number; config_text: string} | undefined;
        if (latestBackup) {
          evaluateAndRecordDrift(db, dev.id, latestBackup.id, latestBackup.config_text, nowIso);
        }
      }

      recordAuditLog(db, {
        actorId: req.user?.userId ?? null,
        actorUsername: req.user?.username || 'admin',
        actorRole: req.user?.role ?? 'admin',
        action: 'drift.update_ignore_rules',
        entityType: 'system_settings',
        entityId: null,
        details: {patterns: parsed.data.patterns},
      });

      res.json({patterns: parsed.data.patterns});
    },
  );

  return router;
}
