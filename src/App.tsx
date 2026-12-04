import {useCallback, useEffect, useState} from 'react';
import {
  AlertTriangle,
  Archive,
  Code2,
  FileDiff,
  GitPullRequest,
  History,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
} from 'lucide-react';
import {AlertsView} from './components/AlertsView.tsx';
import {AuditLogView} from './components/AuditLogView.tsx';
import {AuthGate} from './components/AuthGate.tsx';
import {BackupsOverview} from './components/BackupsOverview.tsx';
import {
  ChangeRequestModal,
  type ChangeRequestModalInitial,
} from './components/ChangeRequestModal.tsx';
import {ChangeRequestsView} from './components/ChangeRequestsView.tsx';
import {DeviceDetailView} from './components/DeviceDetailView.tsx';
import {DeviceModal} from './components/DeviceModal.tsx';
import {GoldenConfigsView} from './components/GoldenConfigsView.tsx';
import {PythonBlueprintView} from './components/PythonBlueprintView.tsx';
import {SettingsUsersView} from './components/SettingsUsersView.tsx';
import {
  apiFetch,
  ApiError,
  formatTimestamp,
  formatUptime,
  vendorLabel,
} from './lib/api.ts';
import type {
  AlertRecord,
  AuthUser,
  DeviceStatus,
  DeviceSummary,
  SchedulerStatus,
  SystemSettings,
} from './types/noc.ts';

type NavSection =
  | 'inventory'
  | 'backups'
  | 'drift'
  | 'changes'
  | 'audit'
  | 'alerts'
  | 'python'
  | 'settings';

export default function App() {
  const [authStatus, setAuthStatus] = useState<{
    checked: boolean;
    initialized: boolean;
    requiresBootstrapPass: boolean;
    bootstrapEnvVar?: 'ADMIN_BOOTSTRAP_PASS' | 'ADMIN_BOOTSTRAP_PASSWORD' | null;
  }>({checked: false, initialized: false, requiresBootstrapPass: false, bootstrapEnvVar: null});

  // Token held strictly in React memory (no localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);

  const [section, setSection] = useState<NavSection>('inventory');
  const [selectedDeviceId, setSelectedDeviceId] = useState<number | null>(null);
  const [detailInitialTab, setDetailInitialTab] = useState<'telemetry' | 'backups' | 'drift'>('telemetry');

  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [settings, setSettings] = useState<SystemSettings | null>(null);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [loadingFleet, setLoadingFleet] = useState(false);
  const [pollingAll, setPollingAll] = useState(false);
  const [fleetBanner, setFleetBanner] = useState<string | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | DeviceStatus>('all');
  const [vendorFilter, setVendorFilter] = useState<string>('all');

  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<DeviceSummary | null>(null);
  const [crModalInitial, setCrModalInitial] = useState<ChangeRequestModalInitial | null>(null);
  const [crModalOpen, setCrModalOpen] = useState(false);
  const [crRefreshTick, setCrRefreshTick] = useState(0);
  const [pendingCrCount, setPendingCrCount] = useState(0);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const status = await apiFetch<{
        initialized: boolean;
        requiresBootstrapPass: boolean;
        bootstrapEnvVar?: 'ADMIN_BOOTSTRAP_PASS' | 'ADMIN_BOOTSTRAP_PASSWORD' | null;
      }>('/api/auth/status');
      setAuthStatus({checked: true, ...status});
    } catch {
      setAuthStatus({checked: true, initialized: true, requiresBootstrapPass: false, bootstrapEnvVar: null});
    }
  }, []);

  useEffect(() => {
    refreshAuthStatus();
  }, [refreshAuthStatus]);

  const loadWorkspaceData = useCallback(async () => {
    if (!token) return;
    setLoadingFleet(true);
    setFleetError(null);
    try {
      const [devRes, alertRes, settingsRes, crRes] = await Promise.all([
        apiFetch<{devices: DeviceSummary[]}>('/api/devices', {token}),
        apiFetch<{alerts: AlertRecord[]}>('/api/alerts', {token}),
        apiFetch<{settings: SystemSettings; scheduler: SchedulerStatus}>('/api/settings', {token}),
        apiFetch<{changeRequests: Array<{status: string}>}>('/api/change-requests?status=PENDING', {
          token,
        }),
      ]);
      setDevices(devRes.devices);
      setAlerts(alertRes.alerts);
      setSettings(settingsRes.settings);
      setScheduler(settingsRes.scheduler);
      setPendingCrCount(crRes.changeRequests.length);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setToken(null);
        setUser(null);
      } else {
        setFleetError(err instanceof ApiError ? err.message : 'Unable to load NOC telemetry');
      }
    } finally {
      setLoadingFleet(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) {
      loadWorkspaceData();
    }
  }, [token, loadWorkspaceData]);

  // Periodic UI refresh every 30s to reflect 120s background polling updates
  useEffect(() => {
    if (!token) return;
    const timer = setInterval(() => {
      loadWorkspaceData();
    }, 30_000);
    return () => clearInterval(timer);
  }, [token, loadWorkspaceData]);

  async function handlePollAll() {
    if (!token) return;
    setPollingAll(true);
    setFleetBanner(null);
    setFleetError(null);
    try {
      const res = await apiFetch<{polledCount: number; errors: number}>('/api/poll-all', {
        method: 'POST',
        token,
      });
      await loadWorkspaceData();
      setFleetBanner(`Completed poll cycle across ${res.polledCount} devices.`);
    } catch (err) {
      setFleetError(err instanceof ApiError ? err.message : 'Poll cycle failed');
    } finally {
      setPollingAll(false);
    }
  }

  function handleSignOut() {
    setToken(null);
    setUser(null);
    setSelectedDeviceId(null);
    refreshAuthStatus();
  }

  if (!authStatus.checked) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Loading NetVault NOC...
      </div>
    );
  }

  if (!token || !user) {
    return (
      <AuthGate
        initialized={authStatus.initialized}
        requiresBootstrapPass={authStatus.requiresBootstrapPass}
        bootstrapEnvVar={authStatus.bootstrapEnvVar}
        onAuthenticated={(jwt, authUser) => {
          setToken(jwt);
          setUser(authUser);
          setAuthStatus((prev) => ({...prev, initialized: true}));
        }}
      />
    );
  }

  const isAdmin = user.role === 'admin';
  const openAlertsCount = alerts.filter((a) => a.status === 'open').length;

  const filteredDevices = devices.filter((d) => {
    if (statusFilter !== 'all' && d.status !== statusFilter) return false;
    if (vendorFilter !== 'all' && d.vendor !== vendorFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${d.hostname} ${d.ip_address} ${d.site} ${d.model}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const onlineCount = devices.filter((d) => d.status === 'online').length;
  const criticalCount = devices.filter(
    (d) => d.status === 'critical' || d.status === 'unreachable',
  ).length;
  const totalBackups = devices.reduce((sum, d) => sum + (d.backup_count || 0), 0);
  const driftedCount = devices.filter((d) => d.drift_status === 'DRIFTED').length;

  const breadcrumbLabel =
    selectedDeviceId !== null
      ? devices.find((d) => d.id === selectedDeviceId)?.hostname || 'Device Inspector'
      : section === 'inventory'
        ? 'Device Inventory'
        : section === 'backups'
          ? 'Config Backups'
          : section === 'drift'
            ? 'Golden Configs & Drift'
            : section === 'changes'
              ? 'Change Requests'
              : section === 'audit'
                ? 'Audit Log'
                : section === 'alerts'
                  ? 'Alerts & Thresholds'
                  : section === 'python'
                    ? 'Python FastAPI Stack'
                    : 'Policy & Access';

  return (
    <div className="min-h-screen bg-slate-50 flex text-slate-900">
      {/* Sidebar Navigation (256px) */}
      <aside className="w-64 shrink-0 bg-white border-r border-slate-200 hidden md:flex flex-col justify-between">
        <div>
          <div className="h-16 px-6 flex items-center gap-3 border-b border-slate-200">
            <div className="w-7 h-7 rounded bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Server className="w-3.5 h-3.5" />
            </div>
            <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              NetVault NOC
            </span>
          </div>

          <nav className="p-3 space-y-1">
            <button
              type="button"
              onClick={() => {
                setSection('inventory');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'inventory' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Server className="w-4 h-4 text-slate-500" />
                <span>Inventory</span>
              </span>
              <span className="font-mono text-xs tabular-nums text-slate-500">
                {devices.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('backups');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'backups' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Archive className="w-4 h-4 text-slate-500" />
                <span>Config Backups</span>
              </span>
              <span className="font-mono text-xs tabular-nums text-slate-500">
                {totalBackups}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('drift');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'drift' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <FileDiff className="w-4 h-4 text-slate-500" />
                <span>Golden & Drift</span>
              </span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  driftedCount > 0 ? 'text-red-600 font-semibold' : 'text-slate-500'
                }`}
              >
                {driftedCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('changes');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'changes' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <GitPullRequest className="w-4 h-4 text-slate-500" />
                <span>Change Requests</span>
              </span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  pendingCrCount > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500'
                }`}
              >
                {pendingCrCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('audit');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'audit' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <History className="w-4 h-4 text-slate-500" />
                <span>Audit Log</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('alerts');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'alerts' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <AlertTriangle className="w-4 h-4 text-slate-500" />
                <span>Alerts</span>
              </span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  openAlertsCount > 0 ? 'text-red-600 font-semibold' : 'text-slate-500'
                }`}
              >
                {openAlertsCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('python');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'python' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Code2 className="w-4 h-4 text-slate-500" />
                <span>Python Backend</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSection('settings');
                setSelectedDeviceId(null);
              }}
              className={`w-full flex items-center justify-between px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer ${
                section === 'settings' && selectedDeviceId === null
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Settings className="w-4 h-4 text-slate-500" />
                <span>Policy & Access</span>
              </span>
            </button>
          </nav>
        </div>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div>
            <div className="text-xs font-semibold text-slate-900 truncate">{user.username}</div>
            <div className="text-xs text-slate-500 truncate">
              {user.role} · {user.email}
            </div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb on left, max 1-2 primary actions on right */}
        <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-slate-500 whitespace-nowrap shrink-0">NetVault NOC</span>
            <span className="text-slate-300">/</span>
            <span className="font-medium text-slate-900 truncate">{breadcrumbLabel}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {isAdmin && (
              <>
                <button
                  type="button"
                  disabled={pollingAll}
                  onClick={handlePollAll}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${pollingAll ? 'animate-spin' : ''}`} />
                  <span>{pollingAll ? 'Polling...' : 'Run Poll Cycle'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingDevice(null);
                    setDeviceModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Device</span>
                </button>
              </>
            )}
          </div>
        </header>

        {/* Mobile Nav Strip */}
        <div className="md:hidden bg-white border-b border-slate-200 px-4 py-2 flex items-center gap-2 overflow-x-auto">
          {(
            [
              ['inventory', 'Inventory'],
              ['backups', 'Backups'],
              ['drift', `Drift (${driftedCount})`],
              ['changes', `Changes (${pendingCrCount})`],
              ['audit', 'Audit'],
              ['alerts', `Alerts (${openAlertsCount})`],
              ['python', 'Python Stack'],
              ['settings', 'Settings'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setSection(key);
                setSelectedDeviceId(null);
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                section === key ? 'bg-slate-900 text-white' : 'text-slate-600 bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <main className="flex-1 p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {fleetBanner && (
            <div className="mb-5 px-4 py-2.5 text-xs text-green-800 bg-green-50 border border-green-200 rounded-md">
              {fleetBanner}
            </div>
          )}
          {fleetError && (
            <div className="mb-5 px-4 py-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
              {fleetError}
            </div>
          )}

          {selectedDeviceId !== null ? (
            <DeviceDetailView
              token={token}
              role={user.role}
              deviceId={selectedDeviceId}
              initialTab={detailInitialTab}
              onBack={() => setSelectedDeviceId(null)}
              onEditDevice={(dev) => {
                setEditingDevice(dev);
                setDeviceModalOpen(true);
              }}
              onDeleted={() => {
                setSelectedDeviceId(null);
                loadWorkspaceData();
              }}
              onRefreshFleet={loadWorkspaceData}
              onRemediateRequested={(payload) => {
                setCrModalInitial({
                  title: `Remediate ${payload.hostname} to Golden (${payload.goldenConfigName})`,
                  reason: `Drift remediation for ${payload.hostname} against ${payload.goldenConfigName}`,
                  requestType: 'remediate_golden',
                  targetDeviceIds: [payload.deviceId],
                  configText: payload.goldenConfigText,
                });
                setCrModalOpen(true);
              }}
              onRestoreRequested={(payload) => {
                setCrModalInitial({
                  title: `Restore ${payload.hostname} to snapshot v${payload.versionNumber}`,
                  reason: `Restore verified configuration snapshot v${payload.versionNumber}`,
                  requestType: 'restore_backup',
                  targetDeviceIds: [payload.deviceId],
                  configText: payload.configText,
                });
                setCrModalOpen(true);
              }}
            />
          ) : section === 'inventory' ? (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-semibold text-slate-900">
                  Network Device Inventory
                </h1>
                <p className="text-sm text-slate-500 mt-1">
                  Managed switches and routers polled every {settings?.poll_interval_seconds ?? 120}s
                  with encrypted SSH/SNMP vaulting and automated config snapshots.
                </p>
              </div>

              {/* 4-Column Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-lg divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
                <div className="p-5">
                  <div className="text-xs text-slate-500 mb-1">Managed Devices</div>
                  <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {devices.length}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {onlineCount} nominal · {criticalCount} critical/down
                  </div>
                </div>

                <div className="p-5">
                  <div className="text-xs text-slate-500 mb-1">Open Alerts</div>
                  <div
                    className={`text-2xl font-semibold font-mono tabular-nums ${
                      openAlertsCount > 0 ? 'text-red-600' : 'text-slate-900'
                    }`}
                  >
                    {openAlertsCount}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    CPU &gt; {settings?.cpu_alert_threshold ?? 90}% · Mem &gt;{' '}
                    {settings?.memory_alert_threshold ?? 90}%
                  </div>
                </div>

                <div className="p-5">
                  <div className="text-xs text-slate-500 mb-1">Config Snapshots</div>
                  <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {totalBackups}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    SHA-256 change-tracked revisions
                  </div>
                </div>

                <div className="p-5">
                  <div className="text-xs text-slate-500 mb-1">Polling Cadence</div>
                  <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {settings?.poll_interval_seconds ?? 120}s
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    Last cycle: {formatTimestamp(scheduler?.lastCycleAt)}
                  </div>
                </div>
              </div>

              {/* Filter & Search Toolbar */}
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
                    {(['all', 'online', 'warning', 'critical', 'unreachable'] as const).map(
                      (statusKey) => (
                        <button
                          key={statusKey}
                          type="button"
                          onClick={() => setStatusFilter(statusKey)}
                          className={`px-3 py-1.5 text-xs font-medium rounded capitalize transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                            statusFilter === statusKey
                              ? 'bg-white text-slate-900 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {statusKey}
                        </button>
                      ),
                    )}
                  </div>

                  <select
                    aria-label="Filter by vendor"
                    value={vendorFilter}
                    onChange={(e) => setVendorFilter(e.target.value)}
                    className="px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700"
                  >
                    <option value="all">All Vendors</option>
                    <option value="cisco_ios">Cisco IOS-XE</option>
                    <option value="cisco_nxos">Cisco NX-OS</option>
                    <option value="arista_eos">Arista EOS</option>
                    <option value="juniper_junos">Juniper Junos</option>
                  </select>
                </div>

                <div className="relative w-full lg:w-72">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter hostname, IP, or site..."
                    className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              {/* Inventory Data Table */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                {loadingFleet && devices.length === 0 ? (
                  <div className="p-8 space-y-3">
                    <div className="h-8 bg-slate-100 rounded animate-pulse" />
                    <div className="h-8 bg-slate-100 rounded animate-pulse" />
                    <div className="h-8 bg-slate-100 rounded animate-pulse" />
                  </div>
                ) : filteredDevices.length === 0 ? (
                  <div className="p-10 text-center">
                    <div className="text-sm font-medium text-slate-900">
                      No devices match the current filters
                    </div>
                    <p className="text-xs text-slate-500 mt-1 mb-4">
                      Clear active filters or onboard a new switch to begin polling.
                    </p>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDevice(null);
                          setDeviceModalOpen(true);
                        }}
                        className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer"
                      >
                        Add Network Device
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                          <th className="py-3 px-5">Hostname</th>
                          <th className="py-3 px-5">IP Address</th>
                          <th className="py-3 px-5">Platform</th>
                          <th className="py-3 px-5">Status</th>
                          <th className="py-3 px-5">Drift Status</th>
                          <th className="py-3 px-5 text-right">CPU</th>
                          <th className="py-3 px-5 text-right">Memory</th>
                          <th className="py-3 px-5">Uptime</th>
                          <th className="py-3 px-5 text-right">Backups</th>
                          <th className="py-3 px-5 text-right">Alerts</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-sm">
                        {filteredDevices.map((dev) => {
                          const statusColor =
                            dev.status === 'online'
                              ? 'text-green-700'
                              : dev.status === 'warning'
                                ? 'text-amber-700'
                                : 'text-red-700';

                          return (
                            <tr
                              key={dev.id}
                              onClick={() => {
                                setDetailInitialTab('telemetry');
                                setSelectedDeviceId(dev.id);
                              }}
                              className="hover:bg-slate-50 cursor-pointer transition-colors"
                            >
                              <td className="py-3 px-5">
                                <div className="font-mono text-xs font-semibold text-blue-600">
                                  {dev.hostname}
                                </div>
                                <div className="text-xs text-slate-500 mt-0.5">{dev.site}</div>
                              </td>
                              <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-700">
                                {dev.ip_address}
                              </td>
                              <td className="py-3 px-5 text-xs text-slate-700">
                                <div>{vendorLabel(dev.vendor)}</div>
                                <div className="text-slate-400">{dev.model}</div>
                              </td>
                              <td className={`py-3 px-5 text-xs font-semibold capitalize ${statusColor}`}>
                                {dev.status}
                              </td>
                              <td
                                className={`py-3 px-5 font-mono text-xs font-semibold whitespace-nowrap ${
                                  dev.drift_status === 'IN SYNC'
                                    ? 'text-green-700'
                                    : dev.drift_status === 'DRIFTED'
                                      ? 'text-red-700'
                                      : 'text-slate-500'
                                }`}
                              >
                                {dev.drift_status}
                              </td>
                              <td
                                className={`py-3 px-5 text-right font-mono text-xs tabular-nums ${
                                  (dev.cpu_pct ?? 0) > 90
                                    ? 'text-red-700 font-semibold'
                                    : 'text-slate-900'
                                }`}
                              >
                                {dev.reachability === 'ok' && dev.cpu_pct !== null
                                  ? `${dev.cpu_pct.toFixed(1)}%`
                                  : '—'}
                              </td>
                              <td
                                className={`py-3 px-5 text-right font-mono text-xs tabular-nums ${
                                  (dev.memory_pct ?? 0) > 90
                                    ? 'text-red-700 font-semibold'
                                    : 'text-slate-900'
                                }`}
                              >
                                {dev.reachability === 'ok' && dev.memory_pct !== null
                                  ? `${dev.memory_pct.toFixed(1)}%`
                                  : '—'}
                              </td>
                              <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-600">
                                {formatUptime(dev.uptime_seconds)}
                              </td>
                              <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-700">
                                {dev.backup_count}
                              </td>
                              <td
                                className={`py-3 px-5 text-right font-mono text-xs tabular-nums ${
                                  dev.open_alerts_count > 0
                                    ? 'text-red-700 font-semibold'
                                    : 'text-slate-500'
                                }`}
                              >
                                {dev.open_alerts_count}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : section === 'backups' ? (
            <BackupsOverview
              devices={devices}
              onOpenDeviceBackups={(id) => {
                setDetailInitialTab('backups');
                setSelectedDeviceId(id);
              }}
            />
          ) : section === 'drift' ? (
            <GoldenConfigsView
              token={token}
              role={user.role}
              devices={devices}
              onInspectDrift={(id) => {
                setDetailInitialTab('drift');
                setSelectedDeviceId(id);
              }}
              onRefreshFleet={loadWorkspaceData}
            />
          ) : section === 'changes' ? (
            <ChangeRequestsView
              token={token}
              currentUser={user}
              refreshTrigger={crRefreshTick}
              onOpenNewRequest={() => {
                setCrModalInitial(null);
                setCrModalOpen(true);
              }}
              onRefreshFleet={() => {
                setCrRefreshTick((n) => n + 1);
                loadWorkspaceData();
              }}
            />
          ) : section === 'audit' ? (
            <AuditLogView token={token} />
          ) : section === 'alerts' ? (
            <AlertsView
              token={token}
              role={user.role}
              alerts={alerts}
              settings={settings}
              onRefresh={loadWorkspaceData}
              onInspectDevice={(id) => {
                setDetailInitialTab('telemetry');
                setSelectedDeviceId(id);
              }}
            />
          ) : section === 'python' ? (
            <PythonBlueprintView token={token} />
          ) : (
            <SettingsUsersView
              token={token}
              currentUser={user}
              settings={settings}
              scheduler={scheduler}
              onSettingsUpdated={loadWorkspaceData}
            />
          )}
        </main>
      </div>

      {deviceModalOpen && (
        <DeviceModal
          token={token}
          device={editingDevice}
          onClose={() => {
            setDeviceModalOpen(false);
            setEditingDevice(null);
          }}
          onSaved={() => {
            setDeviceModalOpen(false);
            setEditingDevice(null);
            loadWorkspaceData();
          }}
        />
      )}

      {crModalOpen && (
        <ChangeRequestModal
          token={token}
          devices={devices}
          initial={crModalInitial}
          onClose={() => {
            setCrModalOpen(false);
            setCrModalInitial(null);
          }}
          onCreated={() => {
            setCrModalOpen(false);
            setCrModalInitial(null);
            setSelectedDeviceId(null);
            setSection('changes');
            setCrRefreshTick((n) => n + 1);
            loadWorkspaceData();
          }}
        />
      )}
    </div>
  );
}
