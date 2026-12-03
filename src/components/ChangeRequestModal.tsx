import {useEffect, useState, type FormEvent} from 'react';
import {AlertTriangle, FileDiff, X} from 'lucide-react';
import {apiFetch, ApiError} from '../lib/api.ts';
import type {DeviceSummary, DiffLine} from '../types/noc.ts';

export interface ChangeRequestModalInitial {
  title: string;
  reason?: string;
  requestType: 'remediate_golden' | 'push_config' | 'restore_backup';
  targetDeviceIds: number[];
  configText: string;
}

interface ChangeRequestModalProps {
  token: string;
  devices: DeviceSummary[];
  initial?: ChangeRequestModalInitial | null;
  onClose: () => void;
  onCreated: () => void;
}

interface PreviewDeviceDiff {
  deviceId: number;
  hostname: string;
  addedCount: number;
  removedCount: number;
  lines: DiffLine[];
}

export function ChangeRequestModal({
  token,
  devices,
  initial,
  onClose,
  onCreated,
}: ChangeRequestModalProps) {
  const [title, setTitle] = useState(initial?.title || '');
  const [reason, setReason] = useState(initial?.reason || '');
  const [requestType, setRequestType] = useState<'remediate_golden' | 'push_config' | 'restore_backup'>(
    initial?.requestType || 'push_config',
  );
  const [targetIds, setTargetIds] = useState<number[]>(
    initial?.targetDeviceIds?.length
      ? initial.targetDeviceIds
      : devices.length > 0
        ? [devices[0].id]
        : [],
  );
  const [configText, setConfigText] = useState(initial?.configText || '');
  const [isEmergency, setIsEmergency] = useState(false);

  const [preview, setPreview] = useState<PreviewDeviceDiff[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refreshPreview(ids: number[], text: string) {
    if (ids.length === 0 || !text.trim()) {
      setPreview([]);
      return;
    }
    setLoadingPreview(true);
    try {
      const res = await apiFetch<{preview: PreviewDeviceDiff[]}>('/api/change-requests/preview', {
        method: 'POST',
        token,
        body: {targetDeviceIds: ids, configText: text},
      });
      setPreview(res.preview);
    } catch {
      // ignore transient preview errors while typing
    } finally {
      setLoadingPreview(false);
    }
  }

  useEffect(() => {
    if (targetIds.length > 0 && configText.trim()) {
      refreshPreview(targetIds, configText);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleDevice(id: number) {
    setTargetIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (targetIds.length === 0) {
      setError('Select at least one target device.');
      return;
    }
    if (!configText.trim()) {
      setError('Configuration payload cannot be empty.');
      return;
    }

    setSubmitting(true);
    try {
      await apiFetch('/api/change-requests', {
        method: 'POST',
        token,
        body: {
          title: title.trim(),
          reason: reason.trim(),
          requestType,
          targetDeviceIds: targetIds,
          configText,
          isEmergency,
        },
      });
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to submit change request');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-white border border-slate-200 rounded-lg max-h-[92vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Submit Config Change Request</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              All configuration pushes, restores, and remediations enter PENDING approval prior to SSH execution.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Change Title</label>
              <input
                type="text"
                required
                minLength={3}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Remediate spine-sw-03.fra to Golden Baseline"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Change Type</label>
              <select
                value={requestType}
                onChange={(e) =>
                  setRequestType(
                    e.target.value as 'remediate_golden' | 'push_config' | 'restore_backup',
                  )
                }
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="remediate_golden">Remediate to Golden</option>
                <option value="push_config">Push Custom Config</option>
                <option value="restore_backup">Restore Snapshot</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Operational Reason / Ticket Reference
            </label>
            <input
              type="text"
              required
              minLength={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., CHG-4812: Remove unauthorized NTP server and restore golden baseline"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-medium text-slate-700">
                Target Devices ({targetIds.length} selected)
              </label>
              <button
                type="button"
                onClick={() => refreshPreview(targetIds, configText)}
                disabled={loadingPreview || targetIds.length === 0 || !configText.trim()}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-50 cursor-pointer"
              >
                <FileDiff className="w-3.5 h-3.5" />
                <span>{loadingPreview ? 'Computing Diff...' : 'Refresh Diff Preview'}</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-36 overflow-y-auto p-3 border border-slate-200 rounded-md bg-slate-50/60">
              {devices.map((dev) => {
                const checked = targetIds.includes(dev.id);
                return (
                  <label
                    key={dev.id}
                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded border text-xs cursor-pointer ${
                      checked
                        ? 'bg-blue-50 border-blue-300 text-slate-900'
                        : 'bg-white border-slate-200 text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDevice(dev.id)}
                      className="w-3.5 h-3.5 rounded border-slate-300 text-blue-600"
                    />
                    <span className="font-mono font-medium truncate">{dev.hostname}</span>
                    <span className="text-[11px] text-slate-400 ml-auto shrink-0">
                      {dev.collector_mode === 'simulated' ? 'mock' : 'live'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Configuration Payload to Push
            </label>
            <textarea
              required
              rows={8}
              value={configText}
              onChange={(e) => setConfigText(e.target.value)}
              placeholder="hostname core-sw-01.nyc&#10;ntp server 10.10.0.5 prefer&#10;end"
              className="w-full px-3 py-2 text-xs font-mono leading-5 bg-slate-50 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          {preview.length > 0 && (
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-800">
                Pre-Flight Diff Preview (Running Snapshot → Proposed Config)
              </div>
              <div className="divide-y divide-slate-200 max-h-56 overflow-y-auto">
                {preview.map((item) => (
                  <div key={item.deviceId} className="p-3">
                    <div className="flex items-center justify-between text-xs mb-2">
                      <span className="font-mono font-semibold text-slate-900">
                        {item.hostname}
                      </span>
                      <span className="font-mono tabular-nums space-x-3">
                        <span className="text-green-700">+{item.addedCount} added</span>
                        <span className="text-red-700">-{item.removedCount} removed</span>
                      </span>
                    </div>
                    {item.addedCount === 0 && item.removedCount === 0 ? (
                      <div className="text-xs text-slate-500">No effective line differences.</div>
                    ) : (
                      <div className="font-mono text-[11px] leading-5 border border-slate-200 rounded overflow-x-auto max-h-36 overflow-y-auto">
                        {item.lines
                          .filter((l) => l.type !== 'unchanged')
                          .map((line, i) => (
                            <div
                              key={i}
                              className={`px-3 ${
                                line.type === 'added'
                                  ? 'bg-green-50 text-green-900'
                                  : 'bg-red-50 text-red-900'
                              }`}
                            >
                              {line.type === 'added' ? '+ ' : '- '}
                              {line.content}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <label className="flex items-start gap-2.5 p-3 border border-amber-200 bg-amber-50/70 rounded-md cursor-pointer">
            <input
              type="checkbox"
              checked={isEmergency}
              onChange={(e) => setIsEmergency(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-amber-400 text-amber-600 focus:ring-amber-600"
            />
            <div className="text-xs">
              <div className="font-semibold text-amber-900 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                <span>Mark as Emergency Change (allows audited self-approval)</span>
              </div>
              <div className="text-amber-800 mt-0.5">
                Standard requests block requester self-approval. Enabling Emergency permits urgent self-approval and logs an elevated audit event.
              </div>
            </div>
          </label>

          {error && (
            <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
              {error}
            </div>
          )}

          <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
            >
              {submitting ? 'Submitting...' : 'Submit Change Request (PENDING)'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
