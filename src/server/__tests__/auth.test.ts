import express from 'express';
import {afterEach, describe, expect, it} from 'vitest';
import {createDatabase} from '../db/database.ts';
import {createAuthRouter} from '../routes/authRoutes.ts';

function buildTestApp() {
  const db = createDatabase(':memory:');
  const app = express();
  app.use(express.json());
  app.use('/api', createAuthRouter(db));
  return {app, db};
}

async function postJson(baseUrl: string, path: string, body: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return {status: res.status, json};
}

describe('Auth Bootstrap & Setup', () => {
  const originalPass = process.env.ADMIN_BOOTSTRAP_PASS;
  const originalPassword = process.env.ADMIN_BOOTSTRAP_PASSWORD;

  afterEach(() => {
    if (originalPass === undefined) delete process.env.ADMIN_BOOTSTRAP_PASS;
    else process.env.ADMIN_BOOTSTRAP_PASS = originalPass;

    if (originalPassword === undefined) delete process.env.ADMIN_BOOTSTRAP_PASSWORD;
    else process.env.ADMIN_BOOTSTRAP_PASSWORD = originalPassword;
  });

  it('creates initial admin when no admin exists and ADMIN_BOOTSTRAP_PASS is unset', async () => {
    delete process.env.ADMIN_BOOTSTRAP_PASS;
    delete process.env.ADMIN_BOOTSTRAP_PASSWORD;

    const {app} = buildTestApp();
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const statusRes = await fetch(`${baseUrl}/api/auth/status`);
      const statusJson = (await statusRes.json()) as {
        initialized: boolean;
        requiresBootstrapPass: boolean;
      };
      expect(statusJson).toEqual({
        initialized: false,
        requiresBootstrapPass: false,
        bootstrapEnvVar: null,
      });

      const first = await postJson(baseUrl, '/api/auth/bootstrap', {
        username: 'noc-lead',
        email: 'lead@netvault.local',
        password: 'StrongPassword!2026',
      });
      expect(first.status).toBe(201);
      expect(typeof first.json.token).toBe('string');

      const second = await postJson(baseUrl, '/api/auth/bootstrap', {
        username: 'noc-second',
        email: 'second@netvault.local',
        password: 'StrongPassword!2026',
      });
      expect(second.status).toBe(409);
      expect(typeof second.json.error).toBe('string');
    } finally {
      server.close();
    }
  });

  it('validates against ADMIN_BOOTSTRAP_PASS when set and returns 401 JSON on mismatch', async () => {
    process.env.ADMIN_BOOTSTRAP_PASS = 'noc-secret-pass-2026';

    const {app} = buildTestApp();
    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const statusRes = await fetch(`${baseUrl}/api/auth/status`);
      const statusJson = (await statusRes.json()) as {
        initialized: boolean;
        requiresBootstrapPass: boolean;
      };
      expect(statusJson).toEqual({
        initialized: false,
        requiresBootstrapPass: true,
        bootstrapEnvVar: 'ADMIN_BOOTSTRAP_PASS',
      });

      const badRes = await postJson(baseUrl, '/api/auth/bootstrap', {
        username: 'noc-lead',
        email: 'lead@netvault.local',
        password: 'StrongPassword!2026',
        bootstrapPass: 'wrong-passcode',
      });
      expect(badRes.status).toBe(401);
      expect(String(badRes.json.error)).toContain('ADMIN_BOOTSTRAP_PASS');

      const okRes = await postJson(baseUrl, '/api/auth/bootstrap', {
        username: 'noc-lead',
        email: 'lead@netvault.local',
        password: 'StrongPassword!2026',
        bootstrapPass: 'noc-secret-pass-2026',
      });
      expect(okRes.status).toBe(201);
      expect(typeof okRes.json.token).toBe('string');
    } finally {
      server.close();
    }
  });
});
