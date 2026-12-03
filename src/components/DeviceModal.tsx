import {useState, type FormEvent} from 'react';
import {X} from 'lucide-react';
import {apiFetch, ApiError} from '../lib/api.ts';
import type {DeviceSummary, DeviceVendor, SimulationProfile} from '../types/noc.ts';

interface DeviceModalProps {
  token: string;
  device?: DeviceSummary | null;
  onClose: () => void;
  onSaved: () => void;
}

export function DeviceModal({token, device, onClose, onSaved}: DeviceModalProps) {
  const isEditing = Boolean(device);

  const [hostname, setHostname] = useState(device?.hostname || '');
  const [ipAddress, setIpAddress] = useState(device?.ip_address || '');
  const [vendor, setVendor] = useState<DeviceVendor>(device?.vendor || 'cisco_ios');
  const [site, setSite] = useState(device?.site || 'NYC-DC1');
  const [model, setModel] = useState(device?.model || 'Catalyst 9300-48P');
  const [sshPort, setSshPort] = useState(String(device?.ssh_port ?? 22));
  const [snmpPort, setSnmpPort] = useState(String(device?.snmp_port ?? 161));
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [enableSecret, setEnableSecret] = useState('');
  const [snmpCommunity, setSnmpCommunity] = useState('');
  const [collectorMode, setCollectorMode] = useState<'simulated' | 'live'>(
    device?.collector_mode || 'simulated',
  );
  const [simulationProfile, setSimulationProfile] = useState<SimulationProfile>(
    device?.simulation_profile || 'normal',
  );
  const [pollingEnabled, setPollingEnabled] = useState(
    device ? Boolean(device.polling_enabled) : true,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (isEditing && device) {
        const body: Record<string, unknown> = {
          hostname,
          ip_address: ipAddress,
          vendor,
          site,
          model,
          ssh_port: Number(sshPort),
          snmp_port: Number(snmpPort),
          collector_mode: collectorMode,
          simulation_profile: simulationProfile,
          polling_enabled: pollingEnabled,
        };
        if (username.trim()) body.username = username.trim();
        if (password) body.password = password;
        if (enableSecret) body.enable_secret = enableSecret;
        if (snmpCommunity) body.snmp_community = snmpCommunity;

        await apiFetch(`/api/devices/${device.id}`, {
          method: 'PATCH',
          token,
          body,
        });
      } else {
        await apiFetch('/api/devices', {
          method: 'POST',
          token,
          body: {
            hostname,
            ip_address: ipAddress,
            vendor,
            site,
            model,
            ssh_port: Number(sshPort),
            snmp_port: Number(snmpPort),
            username,
            password,
            enable_secret: enableSecret,
            snmp_community: snmpCommunity,
            collector_mode: collectorMode,
            simulation_profile: simulationProfile,
            polling_enabled: pollingEnabled,
          },
        });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save device');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              {isEditing ? `Edit ${device?.hostname}` : 'Add Network Device'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Credentials are encrypted at rest with AES-256-GCM and never returned to clients.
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
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Hostname</label>
              <input
                type="text"
                required
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                placeholder="core-sw-02.nyc"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Management IP / Host
              </label>
              <input
                type="text"
                required
                value={ipAddress}
                onChange={(e) => setIpAddress(e.target.value)}
                placeholder="10.10.0.21"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Vendor / OS</label>
              <select
                value={vendor}
                onChange={(e) => setVendor(e.target.value as DeviceVendor)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="cisco_ios">Cisco IOS-XE</option>
                <option value="cisco_nxos">Cisco NX-OS</option>
                <option value="arista_eos">Arista EOS</option>
                <option value="juniper_junos">Juniper Junos</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Site / POP</label>
              <input
                type="text"
                required
                value={site}
                onChange={(e) => setSite(e.target.value)}
                placeholder="NYC-DC1"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Hardware Model</label>
              <input
                type="text"
                required
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Catalyst 9300-48P"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SSH Port</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={sshPort}
                  onChange={(e) => setSshPort(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">SNMP Port</label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  required
                  value={snmpPort}
                  onChange={(e) => setSnmpPort(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900 mb-3">
              Encrypted SSH & SNMP Credentials
              {isEditing && (
                <span className="ml-2 text-xs font-normal text-slate-500">
                  Leave blank to retain stored secrets
                </span>
              )}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  SSH Username
                </label>
                <input
                  type="text"
                  required={!isEditing}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={isEditing ? 'Unchanged' : 'netops-svc'}
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  SSH Password
                </label>
                <input
                  type="password"
                  required={!isEditing}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isEditing ? 'Unchanged' : '••••••••••••'}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Enable Secret (optional)
                </label>
                <input
                  type="password"
                  value={enableSecret}
                  onChange={(e) => setEnableSecret(e.target.value)}
                  placeholder={isEditing ? 'Unchanged' : 'Optional privileged secret'}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  SNMPv2c Community (optional)
                </label>
                <input
                  type="password"
                  value={snmpCommunity}
                  onChange={(e) => setSnmpCommunity(e.target.value)}
                  placeholder={isEditing ? 'Unchanged' : 'noc-ro-v2c'}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Device Execution / Collector Mode
              </label>
              <select
                value={collectorMode}
                onChange={(e) => setCollectorMode(e.target.value as 'simulated' | 'live')}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="simulated">Mock / Simulated Device Mode (Demo)</option>
                <option value="live">Live Hardware SSH/TCP Probe</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mock Behavior / Fault Profile
              </label>
              <select
                value={simulationProfile}
                disabled={collectorMode === 'live'}
                onChange={(e) => setSimulationProfile(e.target.value as SimulationProfile)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md disabled:bg-slate-100 disabled:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="normal">Nominal Health &amp; Clean Push</option>
                <option value="high_cpu">High CPU (&gt; 90%)</option>
                <option value="high_memory">High Memory (&gt; 90%)</option>
                <option value="interface_down">Interface Operational Down</option>
                <option value="config_drift">Config Drift Detected</option>
                <option value="timeout">Simulate SSH / Poll Timeout</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={pollingEnabled}
              onChange={(e) => setPollingEnabled(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            <span>Include device in scheduled 120-second polling cycle</span>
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
              {submitting ? 'Saving...' : isEditing ? 'Save Changes' : 'Onboard Device'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
