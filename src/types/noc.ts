export type UserRole = 'admin' | 'read-only';
export type DeviceVendor = 'cisco_ios' | 'cisco_nxos' | 'arista_eos' | 'juniper_junos';
export type DeviceStatus = 'online' | 'warning' | 'critical' | 'unreachable';
export type SimulationProfile =
  | 'normal'
  | 'high_cpu'
  | 'high_memory'
  | 'interface_down'
  | 'timeout'
  | 'config_drift';

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  role: UserRole;
  created_at?: string;
}

export interface DeviceSummary {
  id: number;
  hostname: string;
  ip_address: string;
  vendor: DeviceVendor;
  site: string;
  model: string;
  ssh_port: number;
  snmp_port: number;
  polling_enabled: number;
  collector_mode: 'simulated' | 'live';
  simulation_profile: SimulationProfile;
  status: DeviceStatus;
  last_polled_at: string | null;
  created_at: string;
  cpu_pct: number | null;
  memory_pct: number | null;
  uptime_seconds: number | null;
  reachability: string | null;
  backup_count: number;
  last_backup_at: string | null;
  open_alerts_count: number;
}

export interface InterfaceTelemetry {
  name: string;
  oper_status: 'up' | 'down';
  admin_status: 'up' | 'down';
  speed_mbps: number;
  description: string;
}

export interface TelemetrySample {
  id: number;
  cpu_pct: number;
  memory_pct: number;
  uptime_seconds: number;
  interfaces?: InterfaceTelemetry[];
  poll_duration_ms: number;
  reachability: 'ok' | 'timeout' | 'auth_error' | 'error';
  error_message: string | null;
  polled_at: string;
}

export interface ConfigBackupSummary {
  id: number;
  device_id: number;
  version_number: number;
  sha256_hash: string;
  byte_size: number;
  trigger_type: 'scheduled' | 'manual';
  changed_from_prev: number;
  captured_at: string;
}

export interface ConfigBackupDetail extends ConfigBackupSummary {
  config_text: string;
}

export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
}

export interface ConfigDiffResponse {
  from: {id: number; version_number: number; sha256_hash: string; captured_at: string};
  to: {id: number; version_number: number; sha256_hash: string; captured_at: string};
  diff: {
    addedCount: number;
    removedCount: number;
    unchangedCount: number;
    hasChanges: boolean;
    lines: DiffLine[];
  };
}

export interface AlertRecord {
  id: number;
  device_id: number;
  hostname: string;
  ip_address: string;
  site: string;
  vendor: DeviceVendor;
  metric_type: 'cpu' | 'memory' | 'interface_down' | 'poll_timeout';
  severity: 'warning' | 'critical';
  message: string;
  metric_value: number | null;
  threshold_value: number | null;
  status: 'open' | 'acknowledged';
  acknowledged_by: string | null;
  created_at: string;
  acknowledged_at: string | null;
}

export interface SystemSettings {
  poll_interval_seconds: number;
  cpu_alert_threshold: number;
  memory_alert_threshold: number;
}

export interface SchedulerStatus {
  running: boolean;
  intervalSeconds: number;
  lastCycleAt: string | null;
  isCycleInFlight: boolean;
}

export interface BlueprintFile {
  path: string;
  name: string;
  lines: number;
  content: string;
}
