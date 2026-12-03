import {useCallback, useEffect, useState} from 'react';
import {CheckCircle2, ShieldAlert, Undo2} from 'lucide-react';
import {apiFetch, ApiError, formatTimestamp} from '../lib/api.ts';
import type {DriftDetailResponse, UserRole} from '../types/noc.ts';

interface DriftDetailViewProps {
  token: string;
  role: UserRole;
  deviceId: number;
  onRefresh: () => void;
  onRemediateRequested?: (payload: {
    deviceId: number;
    hostname: string;
    goldenConfigName: string;
    goldenConfigText: string;
  }) => void;
}

export function DriftDetailView({
  token,
  role,
  deviceId,
  onRefresh,
  onRemediateRequested,
}: DriftDetailViewProps) {
  const isAdmin = role === 'admin';
  const [data, setData] = useState<DriftDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDrift = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<DriftDetailResponse>(`/api/devices/${deviceId}/drift`, {token});
      setData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load drift detail');
    } finally {
      setLoading(false);
    }
  }, [deviceId, token]);

  useEffect(() => {
    loadDrift();
  }, [loadDrift]);

  async function handleAcceptAsNewGolden() {
    setBusy(true);
    setBanner(null);
    setError(null);
    try {
      const res = await apiFetch<{name: string; driftStatus: string}>(
        `/api/devices/${deviceId}/drift/accept-golden`,
        {method: 'POST', token},
      );
      await loadDrift();
      onRefresh();
      setBanner(`Promoted running config as new golden baseline (${res.name}).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to promote running config');
    } finally {
      setBusy(false);
    }
  }

  async function handleSetLatestAsGolden() {
    setBusy(true);
    setBanner(null);
    setError(null);
    try {
      const res = await apiFetch<{name: string}>(`/api/devices/${deviceId}/golden`, {
        method: 'POST',
        token,
        body: {},
      });
      await loadDrift();
      onRefresh();
      setBanner(`Assigned golden baseline: ${res.name}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to assign golden config');
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) {
    return <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />;
  }

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-red-700">
        {error || 'Unable to load drift status.'}
      </div>
    );
  }

  const {device, goldenConfig, latestBackup, evaluation, globalIgnoreRegexes, history} = data;

  const statusColor =
    device.drift_status === 'IN SYNC'
      ? 'text-green-700'
      : device.drift_status === 'DRIFTED'
        ? 'text-red-700'
        : 'text-slate-600';

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-baseline gap-3">
            <h3 className="text-base font-semibold text-slate-900">Golden Configuration Drift</h3>
            <span className={`text-xs font-semibold font-mono ${statusColor}`}>
              {device.drift_status}
            </span>
          </div>
          {goldenConfig ? (
            <div className="text-xs text-slate-500 mt-1">
              Baseline: <span className="font-medium text-slate-800">{goldenConfig.name}</span> ·
              Scope: {goldenConfig.scope_type} · Running snapshot:{' '}
              {latestBackup ? `v${latestBackup.version_number}` : 'None'}
              {evaluation ? ` · ${evaluation.ignoredLinesCount} noise lines ignored` : ''}
            </div>
          ) : (
            <p className="text-xs text-slate-500 mt-1">
              No golden configuration baseline has been assigned to this device yet.
            </p>
          )}
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            {!goldenConfig ? (
              <button
                type="button"
                disabled={busy || !latestBackup}
                onClick={handleSetLatestAsGolden}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Set Latest Backup as Golden</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy || !latestBackup}
                  onClick={handleAcceptAsNewGolden}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Accept as new golden</span>
                </button>
                {onRemediateRequested && (
                  <button
                    type="button"
                    disabled={busy || device.drift_status !== 'DRIFTED'}
                    onClick={() =>
                      onRemediateRequested({
                        deviceId: device.id,
                        hostname: device.hostname,
                        goldenConfigName: goldenConfig.name,
                        goldenConfigText: goldenConfig.config_text,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                    <span>Remediate to golden</span>
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {banner && (
        <div className="px-4 py-2.5 text-xs text-green-800 bg-green-50 border border-green-200 rounded-md">
          {banner}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}

      {evaluation && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-slate-700 font-medium">
              <ShieldAlert className="w-3.5 h-3.5 text-slate-500" />
              <span>Side-by-Side Comparison (Golden Baseline vs Latest Running Config)</span>
            </div>
            <div className="font-mono tabular-nums space-x-3">
              <span className="text-green-700">+{evaluation.diff.addedCount} added</span>
              <span className="text-red-700">-{evaluation.diff.removedCount} removed</span>
              <span className="text-slate-500">{evaluation.ignoredLinesCount} noise ignored</span>
            </div>
          </div>

          <div className="grid grid-cols-2 border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
            <div className="px-4 py-2 border-r border-slate-200">
              Golden Baseline ({goldenConfig?.name})
            </div>
            <div className="px-4 py-2">
              Running Config (Backup v{latestBackup?.version_number})
            </div>
          </div>

          <div className="max-h-[520px] overflow-auto font-mono text-xs leading-6">
            {evaluation.diff.sideBySide.map((row, idx) => {
              const leftCls =
                row.leftType === 'removed'
                  ? 'bg-red-50 text-red-900'
                  : row.leftType === 'empty'
                    ? 'bg-slate-50/60 text-slate-300'
                    : 'bg-white text-slate-700';
              const rightCls =
                row.rightType === 'added'
                  ? 'bg-green-50 text-green-900'
                  : row.rightType === 'empty'
                    ? 'bg-slate-50/60 text-slate-300'
                    : 'bg-white text-slate-700';

              return (
                <div key={idx} className="grid grid-cols-2 border-b border-slate-100 last:border-b-0">
                  <div className={`flex px-3 border-r border-slate-200 overflow-x-auto ${leftCls}`}>
                    <span className="w-9 shrink-0 text-right pr-3 text-slate-400 select-none tabular-nums">
                      {row.leftLineNumber ?? ''}
                    </span>
                    <span className="w-4 shrink-0 select-none font-semibold">
                      {row.leftType === 'removed' ? '-' : ''}
                    </span>
                    <pre className="whitespace-pre font-mono">{row.leftText}</pre>
                  </div>
                  <div className={`flex px-3 overflow-x-auto ${rightCls}`}>
                    <span className="w-9 shrink-0 text-right pr-3 text-slate-400 select-none tabular-nums">
                      {row.rightLineNumber ?? ''}
                    </span>
                    <span className="w-4 shrink-0 select-none font-semibold">
                      {row.rightType === 'added' ? '+' : ''}
                    </span>
                    <pre className="whitespace-pre font-mono">{row.rightText}</pre>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Active Noise Rules & Drift Check History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h4 className="text-sm font-semibold text-slate-900 mb-2">Active Drift Noise Filters</h4>
          <p className="text-xs text-slate-500 mb-3">
            Built-in filters strip timestamps, &quot;Building configuration...&quot;, and uptime
            lines, plus configured regexes:
          </p>
          <div className="space-y-1.5 font-mono text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded p-3">
            {globalIgnoreRegexes.length === 0 ? (
              <span className="text-slate-400">No custom global ignore regexes configured</span>
            ) : (
              globalIgnoreRegexes.map((pat, i) => <div key={i}>{pat}</div>)
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h4 className="text-sm font-semibold text-slate-900">Recent Drift Evaluations</h4>
          </div>
          {history.length === 0 ? (
            <div className="p-5 text-xs text-slate-500">No drift history recorded yet.</div>
          ) : (
            <div className="divide-y divide-slate-200 max-h-56 overflow-y-auto">
              {history.map((h) => (
                <div key={h.id} className="px-5 py-2.5 flex items-center justify-between text-xs">
                  <span
                    className={`font-mono font-semibold ${
                      h.status === 'IN SYNC' ? 'text-green-700' : 'text-red-700'
                    }`}
                  >
                    {h.status}
                  </span>
                  <span className="font-mono tabular-nums text-slate-600">
                    +{h.added_count} / -{h.removed_count}
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {formatTimestamp(h.checked_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
