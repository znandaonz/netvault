export type UserRole = 'admin' | 'read-only';
export type DeviceVendor = 'cisco_ios' | 'cisco_nxos' | 'arista_eos' | 'juniper_junos';
export type DeviceStatus = 'online' | 'warning' | 'critical' | 'unreachable';
export type DriftStatus = 'IN SYNC' | 'DRIFTED' | 'NO GOLDEN SET';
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
  golden_config_id: number | null;
  golden_config_name?: string | null;
  drift_status: DriftStatus;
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

export interface SideBySideRow {
  leftLineNumber: number | null;
  leftText: string;
  leftType: 'removed' | 'unchanged' | 'empty';
  rightLineNumber: number | null;
  rightText: string;
  rightType: 'added' | 'unchanged' | 'empty';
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

export interface GoldenConfigSummary {
  id: number;
  name: string;
  scope_type: 'device' | 'group';
  device_id: number | null;
  group_key: string | null;
  source_backup_id: number | null;
  sha256_hash: string;
  ignore_patterns: string[];
  created_by: string;
  created_at: string;
  updated_at: string;
  assigned_device_count: number;
  drifted_device_count: number;
}

export interface DriftDetailResponse {
  device: {
    id: number;
    hostname: string;
    ip_address: string;
    vendor: DeviceVendor;
    site: string;
    model: string;
    golden_config_id: number | null;
    drift_status: DriftStatus;
  };
  goldenConfig: {
    id: number;
    name: string;
    scope_type: string;
    group_key: string | null;
    source_backup_id: number | null;
    sha256_hash: string;
    config_text: string;
    ignore_patterns: string[];
    created_by: string;
    created_at: string;
    updated_at: string;
  } | null;
  latestBackup: {
    id: number;
    version_number: number;
    sha256_hash: string;
    captured_at: string;
  } | null;
  evaluation: {
    status: 'IN SYNC' | 'DRIFTED';
    ignoredLinesCount: number;
    diff: {
      addedCount: number;
      removedCount: number;
      unchangedCount: number;
      hasChanges: boolean;
      lines: DiffLine[];
      sideBySide: SideBySideRow[];
    };
  } | null;
  globalIgnoreRegexes: string[];
  history: Array<{
    id: number;
    status: DriftStatus;
    added_count: number;
    removed_count: number;
    ignored_lines_count: number;
    checked_at: string;
  }>;
}

export type ChangeRequestStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXECUTING'
  | 'SUCCESS'
  | 'FAILED'
  | 'ROLLED_BACK';

export interface ChangeRequestRecord {
  id: number;
  title: string;
  reason: string;
  request_type: 'remediate_golden' | 'push_config' | 'restore_backup';
  target_device_ids: number[];
  target_devices: Array<{id: number; hostname: string; ip_address: string; vendor: DeviceVendor}>;
  config_text: string;
  diff_preview: Array<{
    deviceId: number;
    hostname: string;
    addedCount: number;
    removedCount: number;
    lines?: DiffLine[];
  }>;
  status: ChangeRequestStatus;
  is_emergency: boolean;
  requested_by_id: number | null;
  requested_by: string;
  approved_by_id: number | null;
  approved_by: string | null;
  rejected_by: string | null;
  rejection_reason: string | null;
  execution_log: string | null;
  requested_at: string;
  decided_at: string | null;
  executed_at: string | null;
  completed_at: string | null;
}

export interface AuditLogEntry {
  id: number;
  actor_id: number | null;
  actor_username: string;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_id: number | null;
  is_emergency: boolean;
  details: Record<string, unknown>;
  created_at: string;
}

export interface AlertRecord {
  id: number;
  device_id: number;
  hostname: string;
  ip_address: string;
  site: string;
  vendor: DeviceVendor;
  metric_type: 'cpu' | 'memory' | 'interface_down' | 'poll_timeout' | 'config_drift';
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
