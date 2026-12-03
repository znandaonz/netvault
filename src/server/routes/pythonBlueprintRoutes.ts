import fs from 'node:fs';
import path from 'node:path';
import {Router} from 'express';
import {requireAuth} from '../middleware/auth.ts';

const BLUEPRINT_FILES = [
  'README.md',
  'requirements.txt',
  '.env.example',
  'schema.sql',
  'app/__init__.py',
  'app/config.py',
  'app/database.py',
  'app/main.py',
  'app/models/entities.py',
  'app/models/schemas.py',
  'app/collectors/network_collector.py',
  'app/services/crypto_vault.py',
  'app/services/auth_service.py',
  'app/services/diff_service.py',
  'app/services/polling_service.py',
  'app/tasks/celery_app.py',
  'app/routes/auth.py',
  'app/routes/devices.py',
  'app/routes/alerts.py',
  'tests/test_polling.py',
];

export function createPythonBlueprintRouter(): Router {
  const router = Router();
  const baseDir = path.resolve(process.cwd(), 'python_backend');

  router.get('/blueprint/files', requireAuth, (_req, res) => {
    const files = BLUEPRINT_FILES.map((relPath) => {
      const resolved = path.resolve(baseDir, relPath);
      if (!resolved.startsWith(baseDir + path.sep)) {
        return null;
      }
      if (!fs.existsSync(resolved)) {
        return null;
      }
      const content = fs.readFileSync(resolved, 'utf8');
      return {
        path: `python_backend/${relPath}`,
        name: path.basename(relPath),
        lines: content.split('\n').length,
        content,
      };
    }).filter(Boolean);

    res.json({files});
  });

  return router;
}
