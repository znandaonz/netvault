import {useCallback, useEffect, useState} from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileDiff,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  apiFetch,
  ApiError,
  formatBytes,
  formatTimestamp,
  formatUptime,
  vendorLabel,
} from '../lib/api.ts';
import type {
  AlertRecord,
  ConfigBackupDetail,
  ConfigBackupSummary,
  ConfigDiffResponse,
  DeviceSummary,
  InterfaceTelemetry,
  SimulationProfile,
  TelemetrySample,
  UserRole,
} from '../types/noc.ts';
import {DriftDetailView} from './DriftDetailView.tsx';

interface DeviceDetailViewProps {
  token: string;
  role: UserRole;
  deviceId: number;
  initialTab?: 'telemetry' | 'backups' | 'drift';
  onBack: () => void;
  onEditDevice: (device: DeviceSummary) => void;
  onDeleted: () => void;
  onRefreshFleet: () => void;
  onRemediateRequested?: (payload: {
    deviceId: number;
    hostname: string;
    goldenConfigName: string;
    goldenConfigText: string;
  }) => void;
  onRestoreRequested?: (payload: {
    deviceId: number;
    hostname: string;
    versionNumber: number;
    configText: string;
  }) => void;
}

interface DeviceDetailPayload {
  device: DeviceSummary & {
    has_username: number;
    has_password: number;
    has_enable_secret: number;
    has_snmp_community: number;
  };
  latestSample: (TelemetrySample & {interfaces: InterfaceTelemetry[]}) | null;
  backups: ConfigBackupSummary[];
  openAlerts: AlertRecord[];
}

export function DeviceDetailView({
  token,
  role,
  deviceId,
  initialTab = 'telemetry',
  onBack,
  onEditDevice,
  onDeleted,
  onRefreshFleet,
  onRemediateRequested,
  onRestoreRequested,
}: DeviceDetailViewProps) {
  const isAdmin = role === 'admin';

  const [detail, setDetail] = useState<DeviceDetailPayload | null>(null);
  const [history, setHistory] = useState<TelemetrySample[]>([]);
  const [activeTab, setActiveTab] = useState<'telemetry' | 'backups' | 'drift'>(initialTab);
  const [loading, setLoading] = useState(true);
  const [polling, setPolling] = useState(false);
  const [settingGoldenId, setSettingGoldenId] = useState<number | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Backup viewer & diff state
  const [selectedBackup, setSelectedBackup] = useState<ConfigBackupDetail | null>(null);
  const [fromBackupId, setFromBackupId] = useState<number | ''>('');
  const [toBackupId, setToBackupId] = useState<number | ''>('');
  const [diffResult, setDiffResult] = useState<ConfigDiffResponse | null>(null);
  const [backupSubMode, setBackupSubMode] = useState<'diff' | 'raw'>('diff');
  const [copiedConfig, setCopiedConfig] = useState(false);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, deviceId]);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [detailRes, histRes] = await Promise.all([
        apiFetch<DeviceDetailPayload>(`/api/devices/${deviceId}`, {token}),
        apiFetch<{history: TelemetrySample[]}>(`/api/devices/${deviceId}/history?limit=25`, {
          token,
        }),
      ]);
      setDetail(detailRes);
      setHistory(histRes.history);

      if (detailRes.backups.length >= 2) {
        setToBackupId((prev) => prev || detailRes.backups[0].id);
        setFromBackupId((prev) => prev || detailRes.backups[1].id);
      } else if (detailRes.backups.length === 1) {
        setToBackupId((prev) => prev || detailRes.backups[0].id);
        setFromBackupId((prev) => prev || detailRes.backups[0].id);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to load device details');
    } finally {
      setLoading(false);
    }
  }, [deviceId, token]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (!fromBackupId || !toBackupId) return;
    apiFetch<ConfigDiffResponse>(
      `/api/devices/${deviceId}/backups/diff?from=${fromBackupId}&to=${toBackupId}`,
      {token},
    )
      .then(setDiffResult)
      .catch(() => setDiffResult(null));
  }, [deviceId, fromBackupId, toBackupId, token]);

  useEffect(() => {
    if (!toBackupId) return;
    apiFetch<{backup: ConfigBackupDetail}>(`/api/devices/${deviceId}/backups/${toBackupId}`, {
      token,
    })
      .then((res) => setSelectedBackup(res.backup))
      .catch(() => setSelectedBackup(null));
  }, [deviceId, toBackupId, token]);

  async function handlePollNow(captureBackup: boolean) {
    setPolling(true);
    setBannerMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        result: {status: string; backupCreated: boolean; alertsTriggered: number};
      }>(`/api/devices/${deviceId}/poll`, {
        method: 'POST',
        token,
        body: {captureBackup},
      });
      await loadDetail();
      onRefreshFleet();
      setBannerMsg(
        captureBackup
          ? `Backup captured (${res.result.status}).`
          : `Poll completed (${res.result.status}, ${res.result.alertsTriggered} new alerts).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Manual poll failed');
    } finally {
      setPolling(false);
    }
  }

  async function handleSimulationChange(profile: SimulationProfile) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/devices/${deviceId}`, {
        method: 'PATCH',
        token,
        body: {collector_mode: 'simulated', simulation_profile: profile},
      });
      await handlePollNow(false);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update simulation profile');
    }
  }

  async function handleSetGoldenBackup(backupId: number, versionNumber: number) {
    setSettingGoldenId(backupId);
    setBannerMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{name: string; driftStatus: string}>(
        `/api/devices/${deviceId}/golden`,
        {
          method: 'POST',
          token,
          body: {backupId},
        },
      );
      await loadDetail();
      onRefreshFleet();
      setBannerMsg(
        `Version v${versionNumber} marked as golden config (${res.name}). Drift status: ${res.driftStatus}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to set golden config');
    } finally {
      setSettingGoldenId(null);
    }
  }

  async function handleDelete() {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/devices/${deviceId}`, {method: 'DELETE', token});
      onDeleted();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to delete device');
    }
  }

  function handleCopyConfig() {
    if (!selectedBackup) return;
    navigator.clipboard.writeText(selectedBackup.config_text);
    setCopiedConfig(true);
    setTimeout(() => setCopiedConfig(false), 1800);
  }

  function handleDownloadConfig() {
    if (!selectedBackup || !detail) return;
    const blob = new Blob([selectedBackup.config_text], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${detail.device.hostname}_v${selectedBackup.version_number}.cfg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (loading && !detail) {
    return (
      <div className="space-y-4">
        <div className="h-10 w-64 bg-slate-200 rounded animate-pulse" />
        <div className="h-28 bg-white border border-slate-200 rounded-lg animate-pulse" />
        <div className="h-80 bg-white border border-slate-200 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-8 text-center">
        <p className="text-sm text-red-600 mb-4">{errorMsg || 'Device could not be loaded'}</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
        >
          Back to Inventory
        </button>
      </div>
    );
  }

  const {device, latestSample, backups, openAlerts} = detail;

  const statusTextColor =
    device.status === 'online'
      ? 'text-green-700'
      : device.status === 'warning'
        ? 'text-amber-700'
        : 'text-red-700';

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 mb-2 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Device Inventory</span>
          </button>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-2xl font-semibold text-slate-900 font-mono tracking-tight">
              {device.hostname}
            </h1>
            <span className={`text-xs font-semibold capitalize ${statusTextColor}`}>
              {device.status}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
            <span className="font-mono tabular-nums">{device.ip_address}</span>
            <span aria-hidden="true">·</span>
            <span>{vendorLabel(device.vendor)}</span>
            <span aria-hidden="true">·</span>
            <span>{device.model}</span>
            <span aria-hidden="true">·</span>
            <span>{device.site}</span>
            <span aria-hidden="true">·</span>
            <span>Vault: {device.has_password ? 'Encrypted' : 'Missing'}</span>
            <span aria-hidden="true">·</span>
            <span
              className={`font-semibold ${
                device.drift_status === 'IN SYNC'
                  ? 'text-green-700'
                  : device.drift_status === 'DRIFTED'
                    ? 'text-red-700'
                    : 'text-slate-600'
              }`}
            >
              Drift: {device.drift_status}
            </span>
          </div>
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Simulation fault profile"
              value={device.simulation_profile}
              onChange={(e) => handleSimulationChange(e.target.value as SimulationProfile)}
              className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="normal">Mock: Nominal</option>
              <option value="high_cpu">Mock: CPU &gt; 90%</option>
              <option value="high_memory">Mock: Mem &gt; 90%</option>
              <option value="interface_down">Mock: Link Down</option>
              <option value="config_drift">Mock: Config Drift</option>
              <option value="timeout">Mock: SSH / Poll Timeout</option>
            </select>

            <button
              type="button"
              disabled={polling}
              onClick={() => handlePollNow(false)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${polling ? 'animate-spin' : ''}`} />
              <span>Poll Now</span>
            </button>

            <button
              type="button"
              disabled={polling}
              onClick={() => handlePollNow(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Capture Backup</span>
            </button>

            <button
              type="button"
              onClick={() => onEditDevice(device)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>Edit</span>
            </button>

            <button
              type="button"
              onClick={handleDelete}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-slate-300 rounded-md hover:bg-red-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
          </div>
        )}
      </div>

      {bannerMsg && (
        <div className="px-4 py-2.5 text-xs text-green-800 bg-green-50 border border-green-200 rounded-md">
          {bannerMsg}
        </div>
      )}
      {errorMsg && (
        <div className="px-4 py-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
          {errorMsg}
        </div>
      )}

      {/* 4-Column Flat KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">CPU Utilization</div>
          <div
            className={`text-2xl font-semibold font-mono tabular-nums ${
              (latestSample?.cpu_pct ?? 0) > 90 ? 'text-red-600' : 'text-slate-900'
            }`}
          >
            {latestSample ? `${latestSample.cpu_pct.toFixed(1)}%` : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-1">Threshold: &gt; 90%</div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Memory Utilization</div>
          <div
            className={`text-2xl font-semibold font-mono tabular-nums ${
              (latestSample?.memory_pct ?? 0) > 90 ? 'text-red-600' : 'text-slate-900'
            }`}
          >
            {latestSample ? `${latestSample.memory_pct.toFixed(1)}%` : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-1">Threshold: &gt; 90%</div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">System Uptime</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {formatUptime(latestSample?.uptime_seconds)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Last poll: {formatTimestamp(device.last_polled_at)}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-500 mb-1">Config Revisions</div>
          <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {backups.length}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            Open alerts: <span className="font-mono tabular-nums">{openAlerts.length}</span>
          </div>
        </div>
      </div>

      {/* Segmented View Tabs */}
      <div className="flex items-center justify-between border-b border-slate-200">
        <div className="flex items-center gap-6">
          <button
            type="button"
            onClick={() => setActiveTab('telemetry')}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'telemetry'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Telemetry & Interfaces
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('backups')}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'backups'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Config Backups & Diff ({backups.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('drift')}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              activeTab === 'drift'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Golden & Drift ({device.drift_status})
          </button>
        </div>
      </div>

      {activeTab === 'telemetry' ? (
        <div className="space-y-6">
          {/* Open Device Alerts if any */}
          {openAlerts.length > 0 && (
            <div className="bg-white border border-red-200 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-red-700 mb-3">
                Active Device Alerts ({openAlerts.length})
              </h3>
              <div className="divide-y divide-slate-200">
                {openAlerts.map((alert) => (
                  <div key={alert.id} className="py-2.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-slate-900">{alert.message}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {alert.metric_type} · Severity: {alert.severity} · Triggered{' '}
                        {formatTimestamp(alert.created_at)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Interfaces Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Monitored Interfaces</h3>
              <span className="text-xs text-slate-500">
                {latestSample?.interfaces?.length || 0} interfaces reported
              </span>
            </div>
            {latestSample?.interfaces && latestSample.interfaces.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-5">Interface</th>
                      <th className="py-2.5 px-5">Description</th>
                      <th className="py-2.5 px-5">Admin</th>
                      <th className="py-2.5 px-5">Operational</th>
                      <th className="py-2.5 px-5 text-right">Speed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {latestSample.interfaces.map((iface) => (
                      <tr key={iface.name} className="hover:bg-slate-50/80">
                        <td className="py-2.5 px-5 font-mono text-xs font-medium text-slate-900">
                          {iface.name}
                        </td>
                        <td className="py-2.5 px-5 text-xs text-slate-600">{iface.description}</td>
                        <td className="py-2.5 px-5 text-xs text-slate-600 capitalize">
                          {iface.admin_status}
                        </td>
                        <td
                          className={`py-2.5 px-5 text-xs font-semibold capitalize ${
                            iface.oper_status === 'up' ? 'text-green-700' : 'text-red-700'
                          }`}
                        >
                          {iface.oper_status}
                        </td>
                        <td className="py-2.5 px-5 text-right font-mono text-xs tabular-nums text-slate-600">
                          {iface.speed_mbps >= 1000
                            ? `${iface.speed_mbps / 1000} Gbps`
                            : `${iface.speed_mbps} Mbps`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-6 text-sm text-slate-500">
                No interface telemetry available for the latest poll sample.
              </div>
            )}
          </div>

          {/* Telemetry History Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Polling History (120s Cadence)</h3>
              <span className="text-xs text-slate-500">Latest {history.length} samples</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-5">Timestamp</th>
                    <th className="py-2.5 px-5">Reachability</th>
                    <th className="py-2.5 px-5 text-right">CPU %</th>
                    <th className="py-2.5 px-5 text-right">Memory %</th>
                    <th className="py-2.5 px-5 text-right">Poll Duration</th>
                    <th className="py-2.5 px-5">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {history.map((sample) => (
                    <tr key={sample.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 px-5 font-mono text-xs tabular-nums text-slate-700">
                        {formatTimestamp(sample.polled_at)}
                      </td>
                      <td
                        className={`py-2.5 px-5 text-xs font-semibold ${
                          sample.reachability === 'ok' ? 'text-green-700' : 'text-red-700'
                        }`}
                      >
                        {sample.reachability === 'ok' ? 'Reachable' : sample.reachability}
                      </td>
                      <td
                        className={`py-2.5 px-5 text-right font-mono text-xs tabular-nums ${
                          sample.cpu_pct > 90 ? 'text-red-700 font-semibold' : 'text-slate-900'
                        }`}
                      >
                        {sample.reachability === 'ok' ? `${sample.cpu_pct.toFixed(1)}%` : '—'}
                      </td>
                      <td
                        className={`py-2.5 px-5 text-right font-mono text-xs tabular-nums ${
                          sample.memory_pct > 90 ? 'text-red-700 font-semibold' : 'text-slate-900'
                        }`}
                      >
                        {sample.reachability === 'ok' ? `${sample.memory_pct.toFixed(1)}%` : '—'}
                      </td>
                      <td className="py-2.5 px-5 text-right font-mono text-xs tabular-nums text-slate-600">
                        {sample.poll_duration_ms} ms
                      </td>
                      <td className="py-2.5 px-5 text-xs text-slate-500">
                        {sample.error_message || 'Nominal'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        /* Config Backups & Diff Viewer */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Revision List */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Snapshot History</h3>
              <span className="text-xs text-slate-500">{backups.length} revisions</span>
            </div>
            {backups.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">
                No configuration snapshots captured yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 max-h-[540px] overflow-y-auto">
                {backups.map((b) => {
                  const isTarget = b.id === toBackupId;
                  return (
                    <div
                      key={b.id}
                      onClick={() => setToBackupId(b.id)}
                      className={`w-full text-left px-5 py-3.5 transition-colors cursor-pointer ${
                        isTarget ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-sm font-semibold text-slate-900">
                          Version v{b.version_number}
                        </span>
                        <span className="text-xs text-slate-500 capitalize">{b.trigger_type}</span>
                      </div>
                      <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
                        {formatTimestamp(b.captured_at)} · {formatBytes(b.byte_size)}
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-1.5">
                        <span className="text-xs text-slate-400 font-mono truncate">
                          sha256: {b.sha256_hash.slice(0, 16)}…
                        </span>
                        {isAdmin && (
                          <button
                            type="button"
                            disabled={settingGoldenId === b.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSetGoldenBackup(b.id, b.version_number);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <ShieldCheck className="w-3 h-3 text-blue-600" />
                            <span>{settingGoldenId === b.id ? 'Saving...' : 'Set as Golden'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Diff & Raw Config Panel */}
          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 p-1 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => setBackupSubMode('diff')}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    backupSubMode === 'diff'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Version Diff
                </button>
                <button
                  type="button"
                  onClick={() => setBackupSubMode('raw')}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    backupSubMode === 'raw'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Raw Snapshot
                </button>
              </div>

              {backupSubMode === 'diff' && backups.length > 0 ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-500">Compare</span>
                  <select
                    aria-label="Base backup version"
                    value={fromBackupId}
                    onChange={(e) => setFromBackupId(Number(e.target.value))}
                    className="px-2.5 py-1.5 font-mono bg-white border border-slate-300 rounded text-slate-800"
                  >
                    {backups.map((b) => (
                      <option key={b.id} value={b.id}>
                        v{b.version_number}
                      </option>
                    ))}
                  </select>
                  <span className="text-slate-500">to</span>
                  <select
                    aria-label="Target backup version"
                    value={toBackupId}
                    onChange={(e) => setToBackupId(Number(e.target.value))}
                    className="px-2.5 py-1.5 font-mono bg-white border border-slate-300 rounded text-slate-800"
                  >
                    {backups.map((b) => (
                      <option key={b.id} value={b.id}>
                        v{b.version_number}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {isAdmin && selectedBackup && onRestoreRequested && (
                    <button
                      type="button"
                      onClick={() =>
                        onRestoreRequested({
                          deviceId: device.id,
                          hostname: device.hostname,
                          versionNumber: selectedBackup.version_number,
                          configText: selectedBackup.config_text,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Restore via Change Request</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleCopyConfig}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedConfig ? <Check className="w-3.5 h-3.5 text-green-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedConfig ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadConfig}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </button>
                </div>
              )}
            </div>

            {backupSubMode === 'diff' ? (
              diffResult ? (
                <div>
                  <div className="px-5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2 text-slate-600">
                      <FileDiff className="w-3.5 h-3.5" />
                      <span>
                        Comparing v{diffResult.from.version_number} → v{diffResult.to.version_number}
                      </span>
                    </div>
                    <div className="font-mono tabular-nums space-x-3">
                      <span className="text-green-700">+{diffResult.diff.addedCount} added</span>
                      <span className="text-red-700">-{diffResult.diff.removedCount} removed</span>
                    </div>
                  </div>
                  <div className="overflow-x-auto max-h-[500px] overflow-y-auto font-mono text-xs leading-6">
                    {diffResult.diff.lines.map((line, idx) => {
                      const rowBg =
                        line.type === 'added'
                          ? 'bg-green-50 text-green-900'
                          : line.type === 'removed'
                            ? 'bg-red-50 text-red-900'
                            : 'bg-white text-slate-700';
                      const marker =
                        line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
                      return (
                        <div key={idx} className={`flex px-4 ${rowBg}`}>
                          <span className="w-10 shrink-0 text-slate-400 select-none text-right pr-3 tabular-nums">
                            {line.oldLineNumber ?? ''}
                          </span>
                          <span className="w-10 shrink-0 text-slate-400 select-none text-right pr-3 tabular-nums">
                            {line.newLineNumber ?? ''}
                          </span>
                          <span className="w-5 shrink-0 select-none font-semibold">{marker}</span>
                          <pre className="whitespace-pre font-mono">{line.content}</pre>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="p-8 text-sm text-slate-500">
                  Select two configuration versions to inspect line-by-line differences.
                </div>
              )
            ) : selectedBackup ? (
              <pre className="p-5 font-mono text-xs leading-6 text-slate-800 bg-slate-50/50 overflow-x-auto max-h-[520px] overflow-y-auto">
                {selectedBackup.config_text}
              </pre>
            ) : (
              <div className="p-8 text-sm text-slate-500">Select a snapshot to view its configuration.</div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'drift' && (
        <DriftDetailView
          token={token}
          role={role}
          deviceId={deviceId}
          onRefresh={() => {
            loadDetail();
            onRefreshFleet();
          }}
          onRemediateRequested={onRemediateRequested}
        />
      )}
    </div>
  );
}
