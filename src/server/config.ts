import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config();

const runtimeJwtFallback = crypto.randomBytes(32).toString('hex');
const runtimeVaultFallback = crypto.randomBytes(32).toString('hex');

export function normalizeBootstrapPasscode(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (/^(MY_ADMIN_BOOTSTRAP_PASS(WORD)?|YOUR_.*|CHANGEME|PLACEHOLDER)$/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export function resolveBootstrapPassConfig(): {
  passcode: string;
  envVarName: 'ADMIN_BOOTSTRAP_PASS' | 'ADMIN_BOOTSTRAP_PASSWORD' | null;
} {
  const primary = normalizeBootstrapPasscode(process.env.ADMIN_BOOTSTRAP_PASS);
  if (primary) {
    return {passcode: primary, envVarName: 'ADMIN_BOOTSTRAP_PASS'};
  }
  const legacy = normalizeBootstrapPasscode(process.env.ADMIN_BOOTSTRAP_PASSWORD);
  if (legacy) {
    return {passcode: legacy, envVarName: 'ADMIN_BOOTSTRAP_PASSWORD'};
  }
  return {passcode: '', envVarName: null};
}

export interface ServerConfig {
  port: number;
  dbPath: string;
  jwtSecret: string;
  credentialEncryptionKey: string;
  adminBootstrapPass: string;
  pollIntervalSeconds: number;
  cpuAlertThreshold: number;
  memoryAlertThreshold: number;
  pollTimeoutMs: number;
  nodeEnv: string;
  appUrl: string;
}

export const serverConfig: ServerConfig = {
  port: Number(process.env.PORT) || 3000,
  dbPath: process.env.DB_PATH?.trim() || './data/netvault.db',
  jwtSecret: process.env.JWT_SECRET?.trim() || runtimeJwtFallback,
  credentialEncryptionKey:
    process.env.CREDENTIAL_ENCRYPTION_KEY?.trim() || runtimeVaultFallback,
  adminBootstrapPass: resolveBootstrapPassConfig().passcode,
  pollIntervalSeconds: Math.max(15, Number(process.env.POLL_INTERVAL_SECONDS) || 120),
  cpuAlertThreshold: Math.min(100, Math.max(1, Number(process.env.CPU_ALERT_THRESHOLD) || 90)),
  memoryAlertThreshold: Math.min(
    100,
    Math.max(1, Number(process.env.MEMORY_ALERT_THRESHOLD) || 90),
  ),
  pollTimeoutMs: Math.max(1000, Number(process.env.POLL_TIMEOUT_MS) || 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  appUrl: process.env.APP_URL?.trim() || '',
};
