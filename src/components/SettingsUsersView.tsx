import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {Trash2, UserPlus} from 'lucide-react';
import {apiFetch, ApiError, formatTimestamp} from '../lib/api.ts';
import type {AuthUser, SchedulerStatus, SystemSettings, UserRole} from '../types/noc.ts';

interface SettingsUsersViewProps {
  token: string;
  currentUser: AuthUser;
  settings: SystemSettings | null;
  scheduler: SchedulerStatus | null;
  onSettingsUpdated: () => void;
}

export function SettingsUsersView({
  token,
  currentUser,
  settings,
  scheduler,
  onSettingsUpdated,
}: SettingsUsersViewProps) {
  const isAdmin = currentUser.role === 'admin';

  const [pollInterval, setPollInterval] = useState(String(settings?.poll_interval_seconds ?? 120));
  const [cpuThreshold, setCpuThreshold] = useState(String(settings?.cpu_alert_threshold ?? 90));
  const [memThreshold, setMemThreshold] = useState(String(settings?.memory_alert_threshold ?? 90));
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  const [users, setUsers] = useState<AuthUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('read-only');
  const [userErr, setUserErr] = useState<string | null>(null);
  const [creatingUser, setCreatingUser] = useState(false);

  const loadUsers = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const res = await apiFetch<{users: AuthUser[]}>('/api/users', {token});
      setUsers(res.users);
    } catch {
      // ignore
    }
  }, [isAdmin, token]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  useEffect(() => {
    if (settings) {
      setPollInterval(String(settings.poll_interval_seconds));
      setCpuThreshold(String(settings.cpu_alert_threshold));
      setMemThreshold(String(settings.memory_alert_threshold));
    }
  }, [settings]);

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsMsg(null);
    setSettingsErr(null);

    try {
      await apiFetch('/api/settings', {
        method: 'PATCH',
        token,
        body: {
          poll_interval_seconds: Number(pollInterval),
          cpu_alert_threshold: Number(cpuThreshold),
          memory_alert_threshold: Number(memThreshold),
        },
      });
      onSettingsUpdated();
      setSettingsMsg('Polling cadence and alert thresholds updated.');
    } catch (err) {
      setSettingsErr(err instanceof ApiError ? err.message : 'Unable to save settings');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setUserErr(null);
    setCreatingUser(true);
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        token,
        body: {
          username: newUsername,
          email: newEmail,
          password: newPassword,
          role: newRole,
        },
      });
      setNewUsername('');
      setNewEmail('');
      setNewPassword('');
      await loadUsers();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to create user');
    } finally {
      setCreatingUser(false);
    }
  }

  async function handleDeleteUser(id: number) {
    try {
      await apiFetch(`/api/users/${id}`, {method: 'DELETE', token});
      await loadUsers();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Unable to delete user');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Polling Policy & Access Control</h1>
        <p className="text-sm text-slate-500 mt-1">
          Configure automated polling frequency, alert thresholds, and JWT role assignments.
        </p>
      </div>

      {/* Polling & Threshold Form */}
      <div className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-200 mb-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Background Scheduler & Thresholds
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Scheduler state: {scheduler?.running ? 'Active' : 'Stopped'} · Last cycle:{' '}
              {formatTimestamp(scheduler?.lastCycleAt)}
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveSettings} className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Polling Interval (seconds)
            </label>
            <input
              type="number"
              min={15}
              max={3600}
              disabled={!isAdmin}
              value={pollInterval}
              onChange={(e) => setPollInterval(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              CPU Alert Threshold (%)
            </label>
            <input
              type="number"
              min={10}
              max={100}
              disabled={!isAdmin}
              value={cpuThreshold}
              onChange={(e) => setCpuThreshold(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Memory Alert Threshold (%)
            </label>
            <input
              type="number"
              min={10}
              max={100}
              disabled={!isAdmin}
              value={memThreshold}
              onChange={(e) => setMemThreshold(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
            />
          </div>

          {settingsMsg && (
            <div className="md:col-span-3 p-3 text-xs text-green-800 bg-green-50 border border-green-200 rounded-md">
              {settingsMsg}
            </div>
          )}
          {settingsErr && (
            <div className="md:col-span-3 p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
              {settingsErr}
            </div>
          )}

          {isAdmin && (
            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={savingSettings}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer"
              >
                {savingSettings ? 'Saving...' : 'Update Policy'}
              </button>
            </div>
          )}
        </form>
      </div>

      {/* Role-Based User Management */}
      {isAdmin ? (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
          <div>
            <h2 className="text-base font-semibold text-slate-900">NOC Users & JWT Roles</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Provision read-only operator accounts for NOC wallboards or additional admins.
            </p>
          </div>

          <form
            onSubmit={handleCreateUser}
            className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end pb-5 border-b border-slate-200"
          >
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Username</label>
              <input
                type="text"
                required
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="noc-operator"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
              <input
                type="email"
                required
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="operator@netvault.local"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min 8 chars"
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Role</label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                <option value="read-only">read-only</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={creatingUser}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>{creatingUser ? 'Adding...' : 'Add User'}</span>
            </button>
          </form>

          {userErr && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
              {userErr}
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Username</th>
                  <th className="py-2.5 px-4">Email</th>
                  <th className="py-2.5 px-4">Role</th>
                  <th className="py-2.5 px-4">Created</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2.5 px-4 font-mono font-medium text-slate-900">
                      {u.username}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{u.email}</td>
                    <td className="py-2.5 px-4 font-medium text-slate-800">{u.role}</td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                      {formatTimestamp(u.created_at)}
                    </td>
                    <td className="py-2.5 px-4 text-right">
                      {u.id !== currentUser.id ? (
                        <button
                          type="button"
                          onClick={() => handleDeleteUser(u.id)}
                          className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      ) : (
                        <span className="text-slate-400">Current session</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
          Signed in as <span className="font-mono font-medium text-slate-900">{currentUser.username}</span>{' '}
          with <span className="font-medium text-slate-900">read-only</span> permissions. Contact an
          administrator to modify thresholds or onboard devices.
        </div>
      )}
    </div>
  );
}
