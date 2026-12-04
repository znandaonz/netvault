import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {createServer as createViteServer} from 'vite';
import {serverConfig} from './src/server/config.ts';
import {createDatabase, seedSampleFleet} from './src/server/db/database.ts';
import {createAlertRouter} from './src/server/routes/alertRoutes.ts';
import {createAuthRouter} from './src/server/routes/authRoutes.ts';
import {createChangeRequestRouter} from './src/server/routes/changeRequestRoutes.ts';
import {createDeviceRouter} from './src/server/routes/deviceRoutes.ts';
import {createGoldenRouter} from './src/server/routes/goldenRoutes.ts';
import {createPythonBlueprintRouter} from './src/server/routes/pythonBlueprintRoutes.ts';
import {startPollingScheduler} from './src/server/services/pollingService.ts';

function isAllowedOrigin(origin: string, req: express.Request): boolean {
  try {
    const parsed = new URL(origin);
    const forwardedHost =
      (typeof req.headers['x-forwarded-host'] === 'string' && req.headers['x-forwarded-host']) ||
      req.headers.host ||
      '';
    const expectedHost = forwardedHost.split(',')[0].trim().split(':')[0];

    if (expectedHost && parsed.hostname === expectedHost) {
      return true;
    }
    if (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname.endsWith('.run.app')
    ) {
      return true;
    }
    if (serverConfig.appUrl) {
      const appParsed = new URL(serverConfig.appUrl);
      if (parsed.origin === appParsed.origin) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function bootstrapServer() {
  const app = express();
  app.set('trust proxy', 1);

  // Preview-iframe safe CORS and preflight handling for /api/*
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin, req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With, X-Bootstrap-Pass',
      );
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({limit: '2mb'}));

  const db = createDatabase(serverConfig.dbPath);
  seedSampleFleet(db);

  app.get('/api/health', (_req, res) => {
    res.json({status: 'ok', service: 'netvault-noc'});
  });

  app.use('/api', createAuthRouter(db));
  app.use('/api', createDeviceRouter(db));
  app.use('/api', createGoldenRouter(db));
  app.use('/api', createChangeRequestRouter(db));
  app.use('/api', createAlertRouter(db));
  app.use('/api', createPythonBlueprintRouter());

  // Guarantee /api/* unmatched paths return JSON instead of Vite HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({error: 'API endpoint not found'});
  });

  // Always return JSON errors (including malformed JSON body errors)
  app.use(
    (err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err instanceof SyntaxError && 'status' in err && (err as {status: number}).status === 400) {
        res.status(400).json({error: 'Malformed JSON request body'});
        return;
      }
      if (req.path.startsWith('/api')) {
        console.error('[express] api error:', err);
        res.status(500).json({error: 'Internal server error'});
        return;
      }
      next(err);
    },
  );

  const isProd = serverConfig.nodeEnv === 'production';
  const distPath = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  startPollingScheduler(db, serverConfig.pollIntervalSeconds);

  app.listen(serverConfig.port, '0.0.0.0', () => {
    console.log(
      `[netvault-noc] server listening on http://0.0.0.0:${serverConfig.port} (poll=${serverConfig.pollIntervalSeconds}s, cpu>${serverConfig.cpuAlertThreshold}%, mem>${serverConfig.memoryAlertThreshold}%)`,
    );
  });
}

bootstrapServer().catch((err) => {
  console.error('[netvault-noc] fatal startup failure:', err);
  process.exit(1);
});
