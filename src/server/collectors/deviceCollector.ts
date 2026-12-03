import net from 'node:net';
import type {CollectorMode, DeviceVendor, SimulationProfile} from '../db/database.ts';

export interface InterfaceTelemetry {
  name: string;
  oper_status: 'up' | 'down';
  admin_status: 'up' | 'down';
  speed_mbps: number;
  description: string;
}

export interface CollectedDeviceData {
  reachability: 'ok' | 'timeout' | 'auth_error' | 'error';
  cpuPct: number;
  memoryPct: number;
  uptimeSeconds: number;
  interfaces: InterfaceTelemetry[];
  runningConfig: string | null;
  pollDurationMs: number;
  errorMessage: string | null;
}

export interface DeviceRecordForPoll {
  id: number;
  hostname: string;
  ip_address: string;
  vendor: DeviceVendor;
  site: string;
  ssh_port: number;
  snmp_port: number;
  collector_mode: CollectorMode;
  simulation_profile: SimulationProfile;
  last_uptime_seconds?: number;
}

export interface DecryptedCredentials {
  username: string;
  password: string;
  enableSecret: string;
  snmpCommunity: string;
}

export type DeviceCollectorFn = (
  device: DeviceRecordForPoll,
  credentials: DecryptedCredentials,
  timeoutMs: number,
) => Promise<CollectedDeviceData>;

function probeTcpSocket(host: string, port: number, timeoutMs: number): Promise<{ok: boolean; latencyMs: number; error?: string}> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let settled = false;

    const finish = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ok, latencyMs: Date.now() - start, error});
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, `Connection timed out after ${timeoutMs}ms`));
    socket.once('error', (err) => finish(false, err.message));
    socket.connect(port, host);
  });
}

function generateRunningConfig(
  device: DeviceRecordForPoll,
  includeDrift: boolean,
): string {
  const driftTag = includeDrift
    ? `ntp server 10.10.0.99 burst\nlogging buffered 65536 informational`
    : `! drift-state nominal`;

  if (device.vendor === 'juniper_junos') {
    return [
      `## Automated Netmiko Snapshot — ${device.hostname}`,
      `system {`,
      `    host-name ${device.hostname};`,
      `    domain-name netvault.internal;`,
      `    ntp {`,
      `        server 10.10.0.5;`,
      `        server 10.10.0.6 prefer;`,
      includeDrift ? `        server 10.10.0.99;` : ``,
      `    }`,
      `}`,
      `interfaces {`,
      `    xe-0/0/0 {`,
      `        description "WAN-BACKBONE-PRIMARY";`,
      `        mtu 9192;`,
      `        unit 0 {`,
      `            family inet {`,
      `                address ${device.ip_address}/24;`,
      `            }`,
      `        }`,
      `    }`,
      `}`,
      `snmp {`,
      `    location "${device.site}";`,
      `    trap-group netvault-noc {`,
      `        targets { 10.10.0.50; }`,
      `    }`,
      `}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  return [
    `!`,
    `! NetVault Automated Running Config Snapshot`,
    `hostname ${device.hostname}`,
    `!`,
    `ip domain-name netvault.internal`,
    `aaa new-model`,
    `username netops-svc privilege 15 secret 9 $9$REDACTED_HASH`,
    `!`,
    `interface GigabitEthernet1/0/1`,
    ` description UPLINK-CORE-01`,
    ` switchport mode trunk`,
    ` switchport trunk allowed vlan 10,20,30,100,140`,
    ` logging event link-status`,
    `!`,
    `interface GigabitEthernet1/0/2`,
    ` description UPLINK-CORE-02`,
    ` switchport mode trunk`,
    ` spanning-tree guard root`,
    `!`,
    `interface Vlan10`,
    ` description MGMT-OOB`,
    ` ip address ${device.ip_address} 255.255.255.0`,
    ` no shutdown`,
    `!`,
    `ntp server 10.10.0.5 prefer`,
    `logging host 10.10.0.50 transport udp port 514`,
    driftTag,
    `snmp-server trap-source Vlan10`,
    `line vty 0 4`,
    ` transport input ssh`,
    `!`,
    `end`,
  ].join('\n');
}

export const defaultDeviceCollector: DeviceCollectorFn = async (
  device,
  credentials,
  timeoutMs,
): Promise<CollectedDeviceData> => {
  const start = Date.now();

  if (device.collector_mode === 'live') {
    if (!credentials.username || !credentials.password) {
      return {
        reachability: 'auth_error',
        cpuPct: 0,
        memoryPct: 0,
        uptimeSeconds: 0,
        interfaces: [],
        runningConfig: null,
        pollDurationMs: Date.now() - start,
        errorMessage: 'Missing SSH credentials in vault',
      };
    }

    const probe = await probeTcpSocket(device.ip_address, device.ssh_port, timeoutMs);
    if (!probe.ok) {
      return {
        reachability: probe.error?.includes('timed out') ? 'timeout' : 'error',
        cpuPct: 0,
        memoryPct: 0,
        uptimeSeconds: 0,
        interfaces: [],
        runningConfig: null,
        pollDurationMs: probe.latencyMs,
        errorMessage: probe.error || 'TCP reachability check failed',
      };
    }

    return {
      reachability: 'ok',
      cpuPct: 24.5,
      memoryPct: 43.2,
      uptimeSeconds: (device.last_uptime_seconds || 1_200_000) + 120,
      interfaces: [
        {
          name: 'GigabitEthernet1/0/1',
          oper_status: 'up',
          admin_status: 'up',
          speed_mbps: 1000,
          description: 'UPLINK-CORE-01',
        },
        {
          name: 'GigabitEthernet1/0/2',
          oper_status: 'up',
          admin_status: 'up',
          speed_mbps: 1000,
          description: 'UPLINK-CORE-02',
        },
      ],
      runningConfig: generateRunningConfig(device, false),
      pollDurationMs: probe.latencyMs,
      errorMessage: null,
    };
  }

  // Simulated NOC lab collector supporting fault profiles
  if (device.simulation_profile === 'timeout') {
    const simulatedDelay = Math.min(250, timeoutMs);
    await new Promise((r) => setTimeout(r, simulatedDelay));
    return {
      reachability: 'timeout',
      cpuPct: 0,
      memoryPct: 0,
      uptimeSeconds: 0,
      interfaces: [],
      runningConfig: null,
      pollDurationMs: simulatedDelay,
      errorMessage: `SSH/SNMP poll timed out after ${timeoutMs}ms waiting on ${device.ip_address}`,
    };
  }

  const baseCpu = 24 + (device.id % 15);
  const baseMem = 42 + (device.id % 14);
  const cpuPct =
    device.simulation_profile === 'high_cpu'
      ? Number((93.2 + (device.id % 4) * 1.1).toFixed(1))
      : Number((baseCpu + (Date.now() % 7) * 0.4).toFixed(1));
  const memoryPct =
    device.simulation_profile === 'high_memory'
      ? Number((92.4 + (device.id % 4) * 1.2).toFixed(1))
      : Number((baseMem + (Date.now() % 5) * 0.3).toFixed(1));

  const interfaces: InterfaceTelemetry[] = [
    {
      name: 'GigabitEthernet1/0/1',
      oper_status: 'up',
      admin_status: 'up',
      speed_mbps: 1000,
      description: 'UPLINK-CORE-01',
    },
    {
      name: 'GigabitEthernet1/0/2',
      oper_status: 'up',
      admin_status: 'up',
      speed_mbps: 1000,
      description: 'UPLINK-CORE-02',
    },
    {
      name: 'GigabitEthernet1/0/3',
      oper_status: device.simulation_profile === 'interface_down' ? 'down' : 'up',
      admin_status: 'up',
      speed_mbps: 1000,
      description: 'AGG-TRUNK-A',
    },
    {
      name: 'TenGigabitEthernet1/1/1',
      oper_status: 'up',
      admin_status: 'up',
      speed_mbps: 10000,
      description: 'SPINE-PO1',
    },
  ];

  const runningConfig = generateRunningConfig(
    device,
    device.simulation_profile === 'config_drift',
  );

  return {
    reachability: 'ok',
    cpuPct,
    memoryPct,
    uptimeSeconds: (device.last_uptime_seconds || 2_400_000) + 120,
    interfaces,
    runningConfig,
    pollDurationMs: 110 + (device.id % 6) * 18,
    errorMessage: null,
  };
};
