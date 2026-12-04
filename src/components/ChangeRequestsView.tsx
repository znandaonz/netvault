import {useCallback, useEffect, useState} from 'react';
import {
  AlertTriangle,
  Check,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {apiFetch, ApiError, formatTimestamp} from '../lib/api.ts';
import type {
  AuthUser,
  ChangeRequestRecord,
  ChangeRequestStatus,
} from '../types/noc.ts';

interface ChangeRequestsViewProps {
  token: string;
  currentUser: AuthUser;
  onOpenNewRequest: () => void;
  onRefreshFleet: () => void;
  refreshTrigger?: number;
}

const STATUS_TABS: Array<'ALL' | ChangeRequestStatus> = [
  'ALL',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXECUTING',
  'SUCCESS',
  'FAILED',
  'ROLLED_BACK',
];

function statusTextColor(status: ChangeRequestStatus): string {
  switch (status) {
    case 'SUCCESS':
      return 'text-green-700';
    case 'APPROVED':
      return 'text-blue-700';
    case 'EXECUTING':
    case 'PENDING':
      return 'text-amber-700';
    case 'FAILED':
    case 'REJECTED':
      return 'text-red-700';
    case 'ROLLED_BACK':
    default:
      return 'text-slate-700';
  }
}

export function ChangeRequestsView({
  token,
  currentUser,
  onOpenNewRequest,
  onRefreshFleet,
  refreshTrigger = 0,
}: ChangeRequestsViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const [requests, setRequests] = useState<ChangeRequestRecord[]>([]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | ChangeRequestStatus>('ALL');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [emergencyApproveOverride, setEmergencyApproveOverride] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{changeRequests: ChangeRequestRecord[]}>('/api/change-requests', {
        token,
      });
      setRequests(res.changeRequests);
      setSelectedId((prev) => {
        if (prev && res.changeRequests.some((r) => r.id === prev)) return prev;
        return res.changeRequests[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load change requests');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests, refreshTrigger]);

  const filtered = requests.filter((r) =>
    statusFilter === 'ALL' ? true : r.status === statusFilter,
  );
  const selected =
    filtered.find((r) => r.id === selectedId) ||
    requests.find((r) => r.id === selectedId) ||
    filtered[0] ||
    null;

  async function handleApprove(cr: ChangeRequestRecord) {
    setBusyAction(true);
    setBanner(null);
    setError(null);
    try {
      const res = await apiFetch<{changeRequest: ChangeRequestRecord}>(
        `/api/change-requests/${cr.id}/approve`,
        {
          method: 'POST',
          token,
          body: {isEmergency: emergencyApproveOverride || cr.is_emergency},
        },
      );
      setEmergencyApproveOverride(false);
      await loadRequests();
      setBanner(
        res.changeRequest.is_emergency
          ? `Change Request #${cr.id} APPROVED with Emergency Override (logged loudly in audit trail).`
          : `Change Request #${cr.id} approved by ${currentUser.username}.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Approval failed');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleReject(cr: ChangeRequestRecord) {
    if (rejectReason.trim().length < 3) {
      setError('Enter a rejection reason (minimum 3 characters).');
      return;
    }
    setBusyAction(true);
    setBanner(null);
    setError(null);
    try {
      await apiFetch(`/api/change-requests/${cr.id}/reject`, {
        method: 'POST',
        token,
        body: {reason: rejectReason.trim()},
      });
      setRejectReason('');
      setShowRejectBox(false);
      await loadRequests();
      setBanner(`Change Request #${cr.id} marked REJECTED.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Rejection failed');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleExecute(cr: ChangeRequestRecord) {
    setBusyAction(true);
    setBanner(null);
    setError(null);
    try {
      const res = await apiFetch<{changeRequest: ChangeRequestRecord}>(
        `/api/change-requests/${cr.id}/execute`,
        {method: 'POST', token},
      );
      await loadRequests();
      onRefreshFleet();
      setBanner(
        `Execution finished with status ${res.changeRequest.status}. Post-change snapshot & drift evaluation updated.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Execution failed');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleRollback(cr: ChangeRequestRecord) {
    setBusyAction(true);
    setBanner(null);
    setError(null);
    try {
      await apiFetch(`/api/change-requests/${cr.id}/rollback`, {method: 'POST', token});
      await loadRequests();
      onRefreshFleet();
      setBanner(`Change Request #${cr.id} rolled back to pre-change backups.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Rollback failed');
    } finally {
      setBusyAction(false);
    }
  }

  const pendingCount = requests.filter((r) => r.status === 'PENDING').length;
  const approvedCount = requests.filter((r) => r.status === 'APPROVED').length;
  const completedCount = requests.filter((r) => r.status === 'SUCCESS').length;
  const emergencyCount = requests.filter((r) => r.is_emergency).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Change Approval Workflow</h1>
          <p className="text-sm text-slate-500 mt-1">
            Peer-reviewed configuration pushes, golden remediations, post-change backups, and rollbacks.
          </p>
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={onOpenNewRequest}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Change Request</span>
          </button>
        )}
      </div>

      {/* 4-Column Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Pending Review</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-amber-700">
            {pendingCount}
          </div>
          <div className="text-xs text-slate-500 mt-1">Awaiting peer admin sign-off</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Approved Queue</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-blue-700">
            {approvedCount}
          </div>
          <div className="text-xs text-slate-500 mt-1">Ready for SSH / mock push</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Completed</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-green-700">
            {completedCount}
          </div>
          <div className="text-xs text-slate-500 mt-1">Verified with post-change backup</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Emergency Changes</div>
          <div
            className={`text-2xl font-semibold font-mono tabular-nums ${
              emergencyCount > 0 ? 'text-red-700' : 'text-slate-900'
            }`}
          >
            {emergencyCount}
          </div>
          <div className="text-xs text-slate-500 mt-1">Self-approval bypasses audited</div>
        </div>
      </div>

      {/* Status Filter Strip */}
      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md overflow-x-auto w-fit max-w-full">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => setStatusFilter(tab)}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              statusFilter === tab
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab}
          </button>
        ))}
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

      {/* Split Queue & Detail Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Change Queue</h2>
            <span className="text-xs text-slate-500">{filtered.length} requests</span>
          </div>

          {loading && requests.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">Loading change requests...</div>
          ) : filtered.length === 0 ? (
            <div className="p-8 text-center">
              <div className="text-sm font-medium text-slate-900">No change requests found</div>
              <p className="text-xs text-slate-500 mt-1">
                Submit a new change request or click &ldquo;Remediate to golden&rdquo; on a drifted switch.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 max-h-[600px] overflow-y-auto">
              {filtered.map((cr) => {
                const isSelected = selected?.id === cr.id;
                return (
                  <button
                    key={cr.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(cr.id);
                      setShowRejectBox(false);
                      setError(null);
                    }}
                    className={`w-full text-left px-5 py-3.5 transition-colors cursor-pointer ${
                      isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900">
                        CR-{cr.id} · {cr.request_type}
                      </span>
                      <span className={`font-mono text-xs font-semibold ${statusTextColor(cr.status)}`}>
                        {cr.status}
                      </span>
                    </div>
                    <div className="text-sm font-medium text-slate-900 mt-1 truncate">
                      {cr.title}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                      <span>By {cr.requested_by}</span>
                      <span aria-hidden="true">·</span>
                      <span>{cr.target_devices.length} device(s)</span>
                      {cr.is_emergency && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-red-700">EMERGENCY</span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail Panel */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          {!selected ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Select a Change Request to review diff preview, approvals, and execution logs.
            </div>
          ) : (
            <div className="p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 pb-4 border-b border-slate-200">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-500">
                      CR-{selected.id}
                    </span>
                    <span
                      className={`font-mono text-xs font-semibold ${statusTextColor(selected.status)}`}
                    >
                      {selected.status}
                    </span>
                    {selected.is_emergency && (
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-700">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>EMERGENCY OVERRIDE</span>
                      </span>
                    )}
                  </div>
                  <h3 className="text-lg font-semibold text-slate-900 mt-1">{selected.title}</h3>
                  <p className="text-xs text-slate-600 mt-1">{selected.reason}</p>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {selected.status === 'PENDING' && (
                      <>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleApprove(selected)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Approve</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => setShowRejectBox((v) => !v)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-slate-300 hover:bg-red-50 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Reject</span>
                        </button>
                      </>
                    )}

                    {selected.status === 'APPROVED' && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleExecute(selected)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-green-700 hover:bg-green-800 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>{busyAction ? 'Executing...' : 'Execute Push'}</span>
                      </button>
                    )}

                    {(selected.status === 'SUCCESS' || selected.status === 'FAILED') && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleRollback(selected)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Rollback</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Self-approve rule guidance & optional emergency override toggle */}
              {isAdmin &&
                selected.status === 'PENDING' &&
                selected.requested_by === currentUser.username && (
                  <div className="p-3 border border-amber-200 bg-amber-50 rounded-md space-y-2 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                      <ShieldAlert className="w-4 h-4 text-amber-700" />
                      <span>
                        You authored this request — server blocks self-approval by default.
                      </span>
                    </div>
                    {!selected.is_emergency && (
                      <label className="flex items-center gap-2 text-amber-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={emergencyApproveOverride}
                          onChange={(e) => setEmergencyApproveOverride(e.target.checked)}
                          className="w-3.5 h-3.5 rounded border-amber-400 text-amber-600"
                        />
                        <span>
                          Apply Emergency Override to self-approve (logs loud audit entry)
                        </span>
                      </label>
                    )}
                  </div>
                )}

              {showRejectBox && selected.status === 'PENDING' && (
                <div className="p-3 border border-red-200 bg-red-50/60 rounded-md space-y-2">
                  <label className="block text-xs font-medium text-red-900">
                    Rejection Reason
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Explain why this change is rejected..."
                      className="flex-1 px-3 py-1.5 text-xs bg-white border border-red-300 rounded focus:outline-none focus:ring-2 focus:ring-red-600"
                    />
                    <button
                      type="button"
                      disabled={busyAction}
                      onClick={() => handleReject(selected)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded cursor-pointer whitespace-nowrap shrink-0"
                    >
                      Confirm Reject
                    </button>
                  </div>
                </div>
              )}

              {/* Metadata Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div>
                  <div className="text-slate-500">Requested By</div>
                  <div className="font-mono font-medium text-slate-900 mt-0.5">
                    {selected.requested_by}
                  </div>
                  <div className="text-slate-400 font-mono tabular-nums mt-0.5">
                    {formatTimestamp(selected.requested_at)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Decision</div>
                  <div className="font-mono font-medium text-slate-900 mt-0.5">
                    {selected.approved_by || selected.rejected_by || 'Pending'}
                  </div>
                  <div className="text-slate-400 font-mono tabular-nums mt-0.5">
                    {selected.decided_at ? formatTimestamp(selected.decided_at) : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Targets</div>
                  <div className="font-mono text-slate-900 mt-0.5">
                    {selected.target_devices.map((d) => d.hostname).join(', ') ||
                      `${selected.target_device_ids.length} device(s)`}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Completed</div>
                  <div className="font-mono tabular-nums text-slate-900 mt-0.5">
                    {selected.completed_at ? formatTimestamp(selected.completed_at) : '—'}
                  </div>
                </div>
              </div>

              {selected.rejection_reason && (
                <div className="p-3 text-xs bg-red-50 border border-red-200 rounded text-red-800">
                  <span className="font-semibold">Rejection reason:</span> {selected.rejection_reason}
                </div>
              )}

              {/* Diff Preview */}
              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2">
                  Diff Preview Across Target Devices
                </h4>
                <div className="space-y-3">
                  {selected.diff_preview.map((item) => (
                    <div
                      key={item.deviceId}
                      className="border border-slate-200 rounded-md overflow-hidden"
                    >
                      <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                        <span className="font-mono font-semibold text-slate-900">
                          {item.hostname}
                        </span>
                        <span className="font-mono tabular-nums space-x-3">
                          <span className="text-green-700">+{item.addedCount} added</span>
                          <span className="text-red-700">-{item.removedCount} removed</span>
                        </span>
                      </div>
                      {item.lines && item.lines.length > 0 ? (
                        <div className="max-h-52 overflow-y-auto font-mono text-[11px] leading-5">
                          {item.lines.map((line, i) => {
                            const cls =
                              line.type === 'added'
                                ? 'bg-green-50 text-green-900'
                                : line.type === 'removed'
                                  ? 'bg-red-50 text-red-900'
                                  : 'bg-white text-slate-600';
                            const sign =
                              line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
                            return (
                              <div key={i} className={`px-3 flex gap-2 ${cls}`}>
                                <span className="select-none font-semibold w-3">{sign}</span>
                                <pre className="whitespace-pre font-mono">{line.content}</pre>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="px-3.5 py-2 text-xs text-slate-500">
                          +{item.addedCount} / -{item.removedCount} line changes staged
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Execution Log */}
              {selected.execution_log && (
                <div>
                  <h4 className="text-xs font-semibold text-slate-700 mb-2">
                    SSH / Mock Execution & Post-Change Backup Log
                  </h4>
                  <pre className="p-3.5 font-mono text-[11px] leading-5 bg-slate-900 text-slate-100 rounded-md overflow-x-auto max-h-56 overflow-y-auto whitespace-pre-wrap">
                    {selected.execution_log}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
