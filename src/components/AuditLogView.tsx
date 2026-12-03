import {useCallback, useEffect, useState} from 'react';
import {AlertTriangle, RefreshCw} from 'lucide-react';
import {apiFetch, ApiError, formatTimestamp} from '../lib/api.ts';
import type {AuditLogEntry} from '../types/noc.ts';

interface AuditLogViewProps {
  token: string;
}

export function AuditLogView({token}: AuditLogViewProps) {
  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [emergencyOnly, setEmergencyOnly] = useState(false);
  const [actionFilter, setActionFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (emergencyOnly) params.set('emergencyOnly', 'true');
      if (actionFilter.trim()) params.set('action', actionFilter.trim());
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiFetch<{entries: AuditLogEntry[]}>(`/api/audit-log${qs}`, {token});
      setEntries(res.entries);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load audit log');
    } finally {
      setLoading(false);
    }
  }, [token, emergencyOnly, actionFilter]);

  useEffect(() => {
    loadAudit();
  }, [loadAudit]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Change & Security Audit Log</h1>
          <p className="text-sm text-slate-500 mt-1">
            Immutable chronological record of requests, approvals, emergency overrides, executions, and golden promotions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            placeholder="Filter action (e.g. approve)..."
            className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
          />

          <button
            type="button"
            onClick={() => setEmergencyOnly((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer whitespace-nowrap shrink-0 ${
              emergencyOnly
                ? 'bg-red-50 border-red-300 text-red-800'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Emergency Only</span>
          </button>

          <button
            type="button"
            onClick={loadAudit}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {entries.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">
            {loading ? 'Loading audit trail...' : 'No audit events match the active filters.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Timestamp</th>
                  <th className="py-3 px-5">Actor</th>
                  <th className="py-3 px-5">Action</th>
                  <th className="py-3 px-5">Entity</th>
                  <th className="py-3 px-5">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {entries.map((entry) => (
                  <tr
                    key={entry.id}
                    className={entry.is_emergency ? 'bg-red-50/50 hover:bg-red-50' : 'hover:bg-slate-50'}
                  >
                    <td className="py-3 px-5 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {formatTimestamp(entry.created_at)}
                    </td>
                    <td className="py-3 px-5 whitespace-nowrap">
                      <span className="font-mono font-semibold text-slate-900">
                        {entry.actor_username}
                      </span>
                      <span className="text-slate-400 ml-1.5">({entry.actor_role})</span>
                    </td>
                    <td className="py-3 px-5 font-mono whitespace-nowrap">
                      <span
                        className={
                          entry.is_emergency
                            ? 'font-semibold text-red-700'
                            : 'font-medium text-slate-800'
                        }
                      >
                        {entry.action}
                      </span>
                      {entry.is_emergency && (
                        <span className="ml-2 font-semibold text-red-700">EMERGENCY</span>
                      )}
                    </td>
                    <td className="py-3 px-5 font-mono text-slate-600 whitespace-nowrap">
                      {entry.entity_type}
                      {entry.entity_id !== null ? `#${entry.entity_id}` : ''}
                    </td>
                    <td className="py-3 px-5 font-mono text-[11px] text-slate-600 max-w-lg truncate">
                      {JSON.stringify(entry.details)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
