import {Router} from 'express';
import type Database from 'better-sqlite3';
import {z} from 'zod';
import {requireAdmin, requireAuth, type AuthenticatedRequest} from '../middleware/auth.ts';
import {
  approveChangeRequest,
  ChangeRequestError,
  createChangeRequest,
  executeChangeRequest,
  getChangeRequestById,
  hydrateChangeRequest,
  rejectChangeRequest,
  rollbackChangeRequest,
  type ActorContext,
  type ChangeRequestStatus,
} from '../services/changeRequestService.ts';
import {evaluateConfigDrift} from '../services/diffService.ts';
import {getGlobalIgnoreRegexes} from '../services/driftService.ts';

const createChangeRequestSchema = z.object({
  title: z.string().trim().min(3).max(160),
  reason: z.string().trim().min(3).max(500),
  requestType: z.enum(['remediate_golden', 'push_config', 'restore_backup']),
  targetDeviceIds: z.array(z.number().int().positive()).min(1).max(100),
  configText: z.string().min(1).max(500_000),
  isEmergency: z.boolean().optional().default(false),
});

const previewDiffSchema = z.object({
  targetDeviceIds: z.array(z.number().int().positive()).min(1).max(100),
  configText: z.string().min(1).max(500_000),
});

const approveSchema = z.object({
  isEmergency: z.boolean().optional().default(false),
});

const rejectSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

function toActor(req: AuthenticatedRequest): ActorContext {
  return {
    userId: req.user!.userId,
    username: req.user!.username,
    role: req.user!.role,
  };
}

function handleRouteError(res: import('express').Response, err: unknown): void {
  if (err instanceof ChangeRequestError) {
    // Always return JSON; never return HTTP 403 because preview proxy intercepts 403 with HTML
    res.status(err.statusCode).json({error: err.message});
    return;
  }
  console.error('[changeRequestRoutes] unexpected error:', err);
  res.status(500).json({error: 'Internal change workflow error'});
}

export function createChangeRequestRouter(db: Database.Database): Router {
  const router = Router();

  router.get('/change-requests', requireAuth, (req, res) => {
    const statusParam = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : '';
    const validStatuses: ChangeRequestStatus[] = [
      'PENDING',
      'APPROVED',
      'REJECTED',
      'EXECUTING',
      'SUCCESS',
      'FAILED',
      'ROLLED_BACK',
    ];

    const rows = validStatuses.includes(statusParam as ChangeRequestStatus)
      ? (db
          .prepare('SELECT * FROM change_requests WHERE status = ? ORDER BY requested_at DESC, id DESC')
          .all(statusParam) as Parameters<typeof hydrateChangeRequest>[1][])
      : (db
          .prepare('SELECT * FROM change_requests ORDER BY requested_at DESC, id DESC')
          .all() as Parameters<typeof hydrateChangeRequest>[1][]);

    const changeRequests = rows.map((row) => hydrateChangeRequest(db, row));
    res.json({changeRequests});
  });

  router.get('/change-requests/:id', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid change request ID'});
      return;
    }

    const cr = getChangeRequestById(db, id);
    if (!cr) {
      res.status(404).json({error: 'Change request not found'});
      return;
    }

    res.json({changeRequest: cr});
  });

  router.post('/change-requests/preview', requireAuth, requireAdmin, (req, res) => {
    const parsed = previewDiffSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => i.message),
      });
      return;
    }

    const uniqueIds = Array.from(new Set(parsed.data.targetDeviceIds));
    const placeholders = uniqueIds.map(() => '?').join(',');
    const devices = db
      .prepare(`SELECT id, hostname FROM devices WHERE id IN (${placeholders})`)
      .all(...uniqueIds) as Array<{id: number; hostname: string}>;

    const globalIgnore = getGlobalIgnoreRegexes(db);
    const preview = devices.map((dev) => {
      const latestBackup = db
        .prepare(
          'SELECT config_text FROM config_backups WHERE device_id = ? ORDER BY version_number DESC LIMIT 1',
        )
        .get(dev.id) as {config_text: string} | undefined;
      const evaluation = evaluateConfigDrift(
        latestBackup?.config_text ?? '',
        parsed.data.configText,
        globalIgnore,
      );
      return {
        deviceId: dev.id,
        hostname: dev.hostname,
        addedCount: evaluation.diff.addedCount,
        removedCount: evaluation.diff.removedCount,
        lines: evaluation.diff.lines.slice(0, 180),
      };
    });

    res.json({preview});
  });

  router.post('/change-requests', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const parsed = createChangeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.issues.map((i) => i.message),
      });
      return;
    }

    try {
      const cr = createChangeRequest(db, parsed.data, toActor(req));
      res.status(201).json({changeRequest: cr});
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  router.post(
    '/change-requests/:id/approve',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({error: 'Invalid change request ID'});
        return;
      }

      const parsed = approveSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({error: 'Invalid approval payload'});
        return;
      }

      try {
        const cr = approveChangeRequest(db, id, toActor(req), {
          isEmergency: parsed.data.isEmergency,
        });
        res.json({changeRequest: cr});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/change-requests/:id/reject',
    requireAuth,
    requireAdmin,
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({error: 'Invalid change request ID'});
        return;
      }

      const parsed = rejectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Rejection reason is required (minimum 3 characters)',
          details: parsed.error.issues.map((i) => i.message),
        });
        return;
      }

      try {
        const cr = rejectChangeRequest(db, id, toActor(req), parsed.data.reason);
        res.json({changeRequest: cr});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/change-requests/:id/execute',
    requireAuth,
    requireAdmin,
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({error: 'Invalid change request ID'});
        return;
      }

      try {
        const cr = await executeChangeRequest(db, id, toActor(req));
        res.json({changeRequest: cr});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.post(
    '/change-requests/:id/rollback',
    requireAuth,
    requireAdmin,
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({error: 'Invalid change request ID'});
        return;
      }

      try {
        const cr = await rollbackChangeRequest(db, id, toActor(req));
        res.json({changeRequest: cr});
      } catch (err) {
        handleRouteError(res, err);
      }
    },
  );

  router.get('/audit-log', requireAuth, (req, res) => {
    const emergencyOnly = req.query.emergencyOnly === 'true';
    const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';
    const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 100));

    const whereClauses: string[] = [];
    const params: unknown[] = [];

    if (emergencyOnly) {
      whereClauses.push('is_emergency = 1');
    }
    if (actionFilter) {
      whereClauses.push('action LIKE ?');
      params.push(`%${actionFilter}%`);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT id, actor_id, actor_username, actor_role, action, entity_type, entity_id, is_emergency, details_json, created_at
         FROM audit_log
         ${whereSql}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit) as Array<{
      id: number;
      actor_id: number | null;
      actor_username: string;
      actor_role: string;
      action: string;
      entity_type: string;
      entity_id: number | null;
      is_emergency: number;
      details_json: string;
      created_at: string;
    }>;

    const entries = rows.map((r) => ({
      id: r.id,
      actor_id: r.actor_id,
      actor_username: r.actor_username,
      actor_role: r.actor_role,
      action: r.action,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      is_emergency: Boolean(r.is_emergency),
      details: JSON.parse(r.details_json || '{}') as Record<string, unknown>,
      created_at: r.created_at,
    }));

    res.json({entries});
  });

  return router;
}
