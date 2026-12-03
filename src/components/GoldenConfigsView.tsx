import {useCallback, useEffect, useState, type FormEvent} from 'react';
import {FileDiff, Layers, Plus, Trash2} from 'lucide-react';
import {apiFetch, ApiError, formatTimestamp, vendorLabel} from '../lib/api.ts';
import type {DeviceSummary, GoldenConfigSummary, UserRole} from '../types/noc.ts';

interface GoldenConfigsViewProps {
  token: string;
  role: UserRole;
  devices: DeviceSummary[];
  onInspectDrift: (deviceId: number) => void;
  onRefreshFleet: () => void;
}

export function GoldenConfigsView({
  token,
  role,
  devices,
  onInspectDrift,
  onRefreshFleet,
}: GoldenConfigsViewProps) {
  const isAdmin = role === 'admin';
  const [goldenConfigs, setGoldenConfigs] = useState<GoldenConfigSummary[]>([]);
  const [ignorePatterns, setIgnorePatterns] = useState<string[]>([]);
  const [newRegex, setNewRegex] = useState('');
  const [regexError, setRegexError] = useState<string | null>(null);
  const [regexMsg, setRegexMsg] = useState<string | null>(null);

  // Group golden assignment state
  const [groupName, setGroupName] = useState('Campus Standard Baseline');
  const [groupKey, setGroupKey] = useState('site:NYC-DC1');
  const [sourceDeviceId, setSourceDeviceId] = useState<string>('');
  const [selectedTargetIds, setSelectedTargetIds] = useState<number[]>([]);
  const [assigning, setAssigning] = useState(false);
  const [assignMsg, setAssignMsg] = useState<string | null>(null);
  const [assignErr, setAssignErr] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [gRes, rRes] = await Promise.all([
        apiFetch<{goldenConfigs: GoldenConfigSummary[]}>('/api/golden-configs', {token}),
        apiFetch<{patterns: string[]}>('/api/settings/ignore-rules', {token}),
      ]);
      setGoldenConfigs(gRes.goldenConfigs);
      setIgnorePatterns(rRes.patterns);
    } catch {
      // handled gracefully
    }
  }, [token]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!sourceDeviceId && devices.length > 0) {
      setSourceDeviceId(String(devices[0].id));
    }
  }, [devices, sourceDeviceId]);

  function toggleTargetDevice(id: number) {
    setSelectedTargetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  async function handleAssignGroup(e: FormEvent) {
    e.preventDefault();
    setAssignErr(null);
    setAssignMsg(null);
    if (!sourceDeviceId || selectedTargetIds.length === 0) {
      setAssignErr('Select a source device baseline and at least one target device.');
      return;
    }

    setAssigning(true);
    try {
      // Fetch latest backup of source device to use as group golden baseline
      const backupsRes = await apiFetch<{backups: Array<{id: number; version_number: number}>}>(
        `/api/devices/${sourceDeviceId}/backups`,
        {token},
      );
      if (backupsRes.backups.length === 0) {
        setAssignErr('Selected source device has no config backup yet.');
        setAssigning(false);
        return;
      }

      const res = await apiFetch<{assigned: Array<{hostname: string; driftStatus: string}>}>(
        '/api/golden-configs/assign-group',
        {
          method: 'POST',
          token,
          body: {
            name: groupName,
            groupKey,
            backupId: backupsRes.backups[0].id,
            deviceIds: selectedTargetIds,
          },
        },
      );
      setAssignMsg(
        `Assigned '${groupName}' to ${res.assigned.length} device(s) and ran drift checks.`,
      );
      setSelectedTargetIds([]);
      await loadData();
      onRefreshFleet();
    } catch (err) {
      setAssignErr(err instanceof ApiError ? err.message : 'Group assignment failed');
    } finally {
      setAssigning(false);
    }
  }

  async function saveIgnoreRules(nextPatterns: string[]) {
    setRegexError(null);
    setRegexMsg(null);
    try {
      const res = await apiFetch<{patterns: string[]}>('/api/settings/ignore-rules', {
        method: 'PATCH',
        token,
        body: {patterns: nextPatterns},
      });
      setIgnorePatterns(res.patterns);
      setRegexMsg('Updated ignore rules and re-evaluated drift across fleet.');
      onRefreshFleet();
    } catch (err) {
      setRegexError(err instanceof ApiError ? err.message : 'Failed to save ignore regex');
    }
  }

  function handleAddRegex(e: FormEvent) {
    e.preventDefault();
    if (!newRegex.trim()) return;
    saveIgnoreRules([...ignorePatterns, newRegex.trim()]);
    setNewRegex('');
  }

  const inSyncCount = devices.filter((d) => d.drift_status === 'IN SYNC').length;
  const driftedCount = devices.filter((d) => d.drift_status === 'DRIFTED').length;
  const noGoldenCount = devices.filter((d) => d.drift_status === 'NO GOLDEN SET').length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Golden Configs & Drift Detection</h1>
        <p className="text-sm text-slate-500 mt-1">
          Compare scheduled running configurations against approved golden baselines while ignoring
          timestamps, uptime lines, and noise patterns.
        </p>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 bg-white border border-slate-200 rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">In Sync</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-green-700">
            {inSyncCount}
          </div>
          <div className="text-xs text-slate-500 mt-1">Matches assigned golden baseline</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Drifted</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-red-700">
            {driftedCount}
          </div>
          <div className="text-xs text-slate-500 mt-1">Requires acceptance or remediation</div>
        </div>
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">No Golden Set</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-700">
            {noGoldenCount}
          </div>
          <div className="text-xs text-slate-500 mt-1">Unassigned baseline</div>
        </div>
      </div>

      {/* Fleet Drift Status Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Fleet Drift Compliance</h2>
          <span className="text-xs text-slate-500">{devices.length} devices</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Device</th>
                <th className="py-3 px-5">Platform · Site</th>
                <th className="py-3 px-5">Golden Baseline</th>
                <th className="py-3 px-5">Drift Status</th>
                <th className="py-3 px-5">Last Polled</th>
                <th className="py-3 px-5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {devices.map((dev) => {
                const driftClr =
                  dev.drift_status === 'IN SYNC'
                    ? 'text-green-700'
                    : dev.drift_status === 'DRIFTED'
                      ? 'text-red-700'
                      : 'text-slate-500';
                return (
                  <tr key={dev.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-5">
                      <div className="font-mono text-xs font-semibold text-slate-900">
                        {dev.hostname}
                      </div>
                      <div className="font-mono text-xs text-slate-500">{dev.ip_address}</div>
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-700">
                      {vendorLabel(dev.vendor)} · {dev.site}
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-700">
                      {dev.golden_config_name || <span className="text-slate-400">Unassigned</span>}
                    </td>
                    <td className={`py-3 px-5 font-mono text-xs font-semibold ${driftClr}`}>
                      {dev.drift_status}
                    </td>
                    <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-500">
                      {formatTimestamp(dev.last_polled_at)}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectDrift(dev.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-600 bg-white border border-slate-300 rounded hover:bg-blue-50 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <FileDiff className="w-3.5 h-3.5" />
                        <span>Inspect Drift</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Group Golden Assignment */}
        {isAdmin && (
          <form
            onSubmit={handleAssignGroup}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
          >
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Assign Golden Baseline to Device Group
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Golden Template Name
                </label>
                <input
                  type="text"
                  required
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Group Identifier
                </label>
                <input
                  type="text"
                  required
                  value={groupKey}
                  onChange={(e) => setGroupKey(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Source Device (uses latest backup)
              </label>
              <select
                value={sourceDeviceId}
                onChange={(e) => setSourceDeviceId(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.hostname} ({vendorLabel(d.vendor)})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-700 mb-2">Target Devices</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto p-2.5 bg-slate-50 border border-slate-200 rounded-md">
                {devices.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedTargetIds.includes(d.id)}
                      onChange={() => toggleTargetDevice(d.id)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span className="font-mono truncate">{d.hostname}</span>
                  </label>
                ))}
              </div>
            </div>

            {assignMsg && (
              <div className="p-2.5 text-xs text-green-800 bg-green-50 border border-green-200 rounded">
                {assignMsg}
              </div>
            )}
            {assignErr && (
              <div className="p-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded">
                {assignErr}
              </div>
            )}

            <button
              type="submit"
              disabled={assigning}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer"
            >
              {assigning ? 'Assigning...' : 'Assign Golden to Selected Group'}
            </button>
          </form>
        )}

        {/* Configurable Noise Ignore Regex List */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Configurable Noise Ignore Regex Rules
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Lines matching built-in rules (timestamps, &quot;Building configuration...&quot;,
              uptime) or any regex below are excluded from drift detection.
            </p>
          </div>

          {isAdmin && (
            <form onSubmit={handleAddRegex} className="flex items-center gap-2">
              <input
                type="text"
                value={newRegex}
                onChange={(e) => setNewRegex(e.target.value)}
                placeholder="^!?\s*crypto pki certificate"
                className="flex-1 px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Regex</span>
              </button>
            </form>
          )}

          {regexMsg && (
            <div className="p-2.5 text-xs text-green-800 bg-green-50 border border-green-200 rounded">
              {regexMsg}
            </div>
          )}
          {regexError && (
            <div className="p-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded">
              {regexError}
            </div>
          )}

          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {ignorePatterns.length === 0 ? (
              <div className="p-3 text-xs text-slate-500">No custom ignore regexes configured.</div>
            ) : (
              ignorePatterns.map((pat, idx) => (
                <div key={idx} className="px-3 py-2 flex items-center justify-between gap-3">
                  <code className="font-mono text-xs text-slate-800 truncate">{pat}</code>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => saveIgnoreRules(ignorePatterns.filter((_, i) => i !== idx))}
                      className="text-red-600 hover:text-red-800 cursor-pointer shrink-0"
                      aria-label="Remove regex"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {goldenConfigs.length > 0 && (
            <div className="pt-2">
              <div className="text-xs font-semibold text-slate-700 mb-2">
                Stored Golden Baselines ({goldenConfigs.length})
              </div>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-md max-h-40 overflow-y-auto">
                {goldenConfigs.map((g) => (
                  <div key={g.id} className="px-3 py-2 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-medium text-slate-900">{g.name}</span>
                      <span className="text-slate-500 ml-2">
                        ({g.scope_type} · {g.assigned_device_count} devices)
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      {g.sha256_hash.slice(0, 10)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
