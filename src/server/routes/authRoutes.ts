import crypto from 'node:crypto';
import {Router} from 'express';
import type Database from 'better-sqlite3';
import {z} from 'zod';
import {serverConfig} from '../config.ts';
import {
  requireAdmin,
  requireAuth,
  signAuthToken,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {hashPassword, verifyPassword} from '../services/cryptoVault.ts';

const bootstrapSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(40, 'Username must be at most 40 characters')
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, dots, underscores, or hyphens'),
  email: z.string().trim().email('Please enter a valid email address').max(120),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  bootstrapPass: z.string().max(256).optional(),
  bootstrap_pass: z.string().max(256).optional(),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Username or email is required').max(120),
  password: z.string().min(1, 'Password is required').max(128),
});

const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/),
  email: z.string().trim().email().max(120),
  password: z.string().min(8).max(128),
  role: z.enum(['admin', 'read-only']),
});

interface UserRow {
  id: number;
  username: string;
  email: string;
  password_hash: string;
  role: 'admin' | 'read-only';
  created_at: string;
}

function constantTimeMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function createAuthRouter(db: Database.Database): Router {
  const router = Router();

  router.get('/auth/status', (_req, res) => {
    const adminRow = db
      .prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'")
      .get() as {count: number};
    const configuredPass = (
      process.env.ADMIN_BOOTSTRAP_PASS ||
      process.env.ADMIN_BOOTSTRAP_PASSWORD ||
      serverConfig.adminBootstrapPass ||
      ''
    ).trim();

    res.json({
      initialized: adminRow.count > 0,
      requiresBootstrapPass: Boolean(configuredPass),
    });
  });

  router.post('/auth/bootstrap', (req, res) => {
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message || 'Invalid setup input';
      res.status(400).json({error: firstIssue, details: parsed.error.flatten()});
      return;
    }

    const existingBefore = db
      .prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'")
      .get() as {count: number};
    if (existingBefore.count > 0) {
      res.status(409).json({
        error: 'An administrator account already exists. Please sign in instead.',
      });
      return;
    }

    const expectedBootstrapPass = (
      process.env.ADMIN_BOOTSTRAP_PASS ||
      process.env.ADMIN_BOOTSTRAP_PASSWORD ||
      serverConfig.adminBootstrapPass ||
      ''
    ).trim();

    if (expectedBootstrapPass) {
      const provided = (
        parsed.data.bootstrapPass ||
        parsed.data.bootstrap_pass ||
        (typeof req.headers['x-bootstrap-pass'] === 'string'
          ? req.headers['x-bootstrap-pass']
          : '')
      ).trim();

      if (!provided || !constantTimeMatch(provided, expectedBootstrapPass)) {
        res.status(401).json({
          error:
            'Invalid or missing setup passcode. Provide the ADMIN_BOOTSTRAP_PASS configured on the server.',
        });
        return;
      }
    }

    const claimTx = db.transaction(() => {
      const existing = db
        .prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'")
        .get() as {count: number};
      if (existing.count > 0) {
        return null;
      }

      const {username, email, password} = parsed.data;
      const result = db
        .prepare(
          'INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)',
        )
        .run(username, email.toLowerCase(), hashPassword(password), 'admin');

      return {
        id: Number(result.lastInsertRowid),
        username,
        email: email.toLowerCase(),
        role: 'admin' as const,
      };
    });

    try {
      const created = claimTx();
      if (!created) {
        res.status(409).json({
          error: 'An administrator account already exists. Please sign in instead.',
        });
        return;
      }

      const token = signAuthToken({
        userId: created.id,
        username: created.username,
        email: created.email,
        role: created.role,
      });

      res.status(201).json({token, user: created});
    } catch (err) {
      console.error('[auth/bootstrap] error:', err);
      res.status(409).json({error: 'Username or email already exists'});
    }
  });

  router.post('/auth/login', (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message || 'Invalid login payload';
      res.status(400).json({error: firstIssue});
      return;
    }

    const {identifier, password} = parsed.data;
    const normalized = identifier.toLowerCase();
    const user = db
      .prepare(
        'SELECT id, username, email, password_hash, role, created_at FROM users WHERE LOWER(email) = ? OR username = ? LIMIT 1',
      )
      .get(normalized, identifier) as UserRow | undefined;

    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({error: 'Invalid username/email or password'});
      return;
    }

    const token = signAuthToken({
      userId: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    });

    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
      },
    });
  });

  router.get('/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({user: req.user});
  });

  router.get('/users', requireAuth, requireAdmin, (_req, res) => {
    const users = db
      .prepare('SELECT id, username, email, role, created_at FROM users ORDER BY id ASC')
      .all();
    res.json({users});
  });

  router.post('/users', requireAuth, requireAdmin, (req, res) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message || 'Invalid user payload';
      res.status(400).json({error: firstIssue, details: parsed.error.flatten()});
      return;
    }

    const {username, email, password, role} = parsed.data;
    try {
      const result = db
        .prepare(
          'INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)',
        )
        .run(username, email.toLowerCase(), hashPassword(password), role);
      const created = db
        .prepare('SELECT id, username, email, role, created_at FROM users WHERE id = ?')
        .get(Number(result.lastInsertRowid));
      res.status(201).json({user: created});
    } catch {
      res.status(409).json({error: 'Username or email already exists'});
    }
  });

  router.delete('/users/:id', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({error: 'Invalid user ID'});
      return;
    }
    if (req.user?.userId === id) {
      res.status(400).json({error: 'Cannot delete the currently signed-in admin account'});
      return;
    }
    const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
    if (result.changes === 0) {
      res.status(404).json({error: 'User not found'});
      return;
    }
    res.json({deleted: true});
  });

  return router;
}
