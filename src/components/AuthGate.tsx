import {useState, type FormEvent} from 'react';
import {Lock, Server, ShieldCheck} from 'lucide-react';
import {apiFetch, ApiError} from '../lib/api.ts';
import type {AuthUser} from '../types/noc.ts';

interface AuthGateProps {
  initialized: boolean;
  requiresBootstrapPass: boolean;
  bootstrapEnvVar?: 'ADMIN_BOOTSTRAP_PASS' | 'ADMIN_BOOTSTRAP_PASSWORD' | null;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

export function AuthGate({
  initialized,
  requiresBootstrapPass,
  bootstrapEnvVar,
  onAuthenticated,
}: AuthGateProps) {
  const envVarLabel = bootstrapEnvVar || 'ADMIN_BOOTSTRAP_PASS';
  const isSetupMode = !initialized;

  const [username, setUsername] = useState('noc-admin');
  const [email, setEmail] = useState('admin@netvault.local');
  const [bootstrapPass, setBootstrapPass] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSetupSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (requiresBootstrapPass && !bootstrapPass.trim()) {
      setError(`Setup passcode (${envVarLabel}) is required by the server.`);
      return;
    }

    setSubmitting(true);
    try {
      const data = await apiFetch<{token: string; user: AuthUser}>('/api/auth/bootstrap', {
        method: 'POST',
        body: {
          username,
          email,
          password,
          ...(bootstrapPass.trim() ? {bootstrapPass: bootstrapPass.trim()} : {}),
        },
      });
      onAuthenticated(data.token, data.user);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to initialize admin account',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{token: string; user: AuthUser}>('/api/auth/login', {
        method: 'POST',
        body: {identifier, password},
      });
      onAuthenticated(data.token, data.user);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Authentication failed',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center items-center px-6 py-12">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-9 h-9 rounded-md bg-slate-900 text-white flex items-center justify-center">
            <Server className="w-4 h-4" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-slate-900 tracking-tight">NetVault NOC</h1>
            <p className="text-xs text-slate-500">
              Device Inventory · Automated Config Backups
            </p>
          </div>
        </div>

        {isSetupMode ? (
          <>
            <div className="mb-6 pb-4 border-b border-slate-200">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-900 mb-1">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                <span>Initial Admin Setup</span>
              </div>
              <p className="text-sm text-slate-600 leading-relaxed">
                Create the primary NOC administrator account to unlock the inventory console,
                encrypted credential vault, and 120-second polling controls.
              </p>
            </div>

            <form onSubmit={handleSetupSubmit} className="space-y-4">
              {requiresBootstrapPass && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Server Setup Passcode ({envVarLabel})
                  </label>
                  <input
                    type="password"
                    required
                    value={bootstrapPass}
                    onChange={(e) => setBootstrapPass(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                    placeholder={`Enter ${envVarLabel} value`}
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Server secret <code className="font-mono">{envVarLabel}</code> is active in the environment/Secrets panel. Remove it on the server to disable passcode gating.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Admin Username
                </label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  placeholder="noc-admin"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Admin Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  placeholder="admin@netvault.local"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Password (minimum 8 characters)
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  placeholder="••••••••••••"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  placeholder="••••••••••••"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md break-words"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
              >
                {submitting ? 'Creating Admin Account...' : 'Create Admin Account'}
              </button>
            </form>
          </>
        ) : (
          <>
            <div className="mb-6 pb-4 border-b border-slate-200">
              <div className="flex items-center gap-2 text-sm font-medium text-slate-900 mb-1">
                <Lock className="w-4 h-4 text-blue-600" />
                <span>Sign In to Console</span>
              </div>
              <p className="text-sm text-slate-600">
                Authenticate with your NOC operator or administrator credentials.
              </p>
            </div>

            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Username or Email
                </label>
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  placeholder="noc-admin"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Password
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
                  placeholder="••••••••••••"
                />
              </div>

              {error && (
                <div
                  role="alert"
                  className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md break-words"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md transition-colors cursor-pointer"
              >
                {submitting ? 'Authenticating...' : 'Sign In'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
