import {useState} from 'react';
import {CheckCircle2} from 'lucide-react';
import {apiFetch, ApiError, formatTimestamp, vendorLabel} from '../lib/api.ts';
import type {AlertRecord, SystemSettings, UserRole} from '../types/noc.ts';

interface AlertsViewProps {
  token: string;
  role: UserRole;
  alerts: AlertRecord[];
  settings: SystemSettings | null;
  onRefresh: () => void;
  onInspectDevice: (deviceId: number) => void;
}

export function AlertsView({
  token,
  role,
  alerts,
  settings,
  onRefresh,
  onInspectDevice,
}: AlertsViewProps) {
  const isAdmin = role === 'admin';
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'acknowledged'>('open');
  const [severityFilter, setSeverityFilter] = useState<'all' | 'critical' | 'warning'>('all');
  const [ackId, setAckId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filtered = alerts.filter((a) => {
    if (statusFilter !== 'all' && a.status !== statusFilter) return false;
    if (severityFilter !== 'all' && a.severity !== severityFilter) return false;
    return true;
  });

  async function handleAcknowledge(id: number) {
    setAckId(id);
    setError(null);
    try {
      await apiFetch(`/api/alerts/${id}/acknowledge`, {method: 'POST', token});
      onRefresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to acknowledge alert');
    } finally {
      setAckId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Threshold & Reachability Alerts</h1>
          <p className="text-sm text-slate-500 mt-1">
            Active policy: CPU &gt; {settings?.cpu_alert_threshold ?? 90}% · Memory &gt;{' '}
            {settings?.memory_alert_threshold ?? 90}% · Poll every{' '}
            {settings?.poll_interval_seconds ?? 120}s
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {(['open', 'acknowledged', 'all'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded capitalize transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  statusFilter === tab
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as 'all' | 'critical' | 'warning')}
            className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
          >
            <option value="all">All Severities</option>
            <option value="critical">Critical Only</option>
            <option value="warning">Warning Only</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <CheckCircle2 className="w-8 h-8 text-green-600 mx-auto mb-2" />
            <div className="text-sm font-medium text-slate-900">
              No {statusFilter === 'all' ? '' : statusFilter} alerts match the current filter
            </div>
            <p className="text-xs text-slate-500 mt-1">
              All monitored switches are operating within configured CPU, memory, and interface bounds.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Device</th>
                  <th className="py-3 px-5">Metric</th>
                  <th className="py-3 px-5">Severity</th>
                  <th className="py-3 px-5">Alert Details</th>
                  <th className="py-3 px-5">Triggered</th>
                  <th className="py-3 px-5">State</th>
                  {isAdmin && <th className="py-3 px-5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filtered.map((alert) => (
                  <tr key={alert.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-5">
                      <button
                        type="button"
                        onClick={() => onInspectDevice(alert.device_id)}
                        className="font-mono text-xs font-semibold text-blue-600 hover:underline cursor-pointer"
                      >
                        {alert.hostname}
                      </button>
                      <div className="text-xs text-slate-500 mt-0.5 font-mono">
                        {alert.ip_address} · {vendorLabel(alert.vendor)}
                      </div>
                    </td>
                    <td className="py-3 px-5 font-mono text-xs text-slate-700">
                      {alert.metric_type === 'config_drift' ? 'config_drift' : alert.metric_type}
                    </td>
                    <td
                      className={`py-3 px-5 text-xs font-semibold capitalize ${
                        alert.severity === 'critical' ? 'text-red-700' : 'text-amber-700'
                      }`}
                    >
                      {alert.severity}
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-800 max-w-md">{alert.message}</td>
                    <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-600">
                      {formatTimestamp(alert.created_at)}
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-600">
                      {alert.status === 'open' ? (
                        <span className="font-semibold text-red-700">Open</span>
                      ) : (
                        <span>Ack by {alert.acknowledged_by}</span>
                      )}
                    </td>
                    {isAdmin && (
                      <td className="py-3 px-5 text-right">
                        {alert.status === 'open' ? (
                          <button
                            type="button"
                            disabled={ackId === alert.id}
                            onClick={() => handleAcknowledge(alert.id)}
                            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {ackId === alert.id ? 'Updating...' : 'Acknowledge'}
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    )}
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
