import type {DeviceVendor} from '../types/noc.ts';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function extractDetailedError(data: Record<string, unknown>, status: number): string {
  const base =
    typeof data.error === 'string' && data.error.trim()
      ? data.error.trim()
      : `Request failed (HTTP ${status})`;

  const details = data.details as
    | {fieldErrors?: Record<string, string[] | undefined>; formErrors?: string[]}
    | undefined;

  if (details?.fieldErrors) {
    const fieldMessages = Object.entries(details.fieldErrors)
      .flatMap(([field, msgs]) =>
        Array.isArray(msgs) && msgs.length > 0 ? [`${field}: ${msgs[0]}`] : [],
      )
      .slice(0, 2);

    if (fieldMessages.length > 0 && !base.includes(fieldMessages[0])) {
      return `${base} (${fieldMessages.join('; ')})`;
    }
  }

  return base;
}

export async function apiFetch<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(path, {
    method: options.method || 'GET',
    headers,
    credentials: 'same-origin',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    const cleanText = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    data = {error: cleanText || `Unexpected server response (HTTP ${res.status})`};
  }

  if (!res.ok) {
    throw new ApiError(res.status, extractDetailedError(data, res.status));
  }

  return data as T;
}

export function vendorLabel(vendor: DeviceVendor | string): string {
  switch (vendor) {
    case 'cisco_ios':
      return 'Cisco IOS-XE';
    case 'cisco_nxos':
      return 'Cisco NX-OS';
    case 'arista_eos':
      return 'Arista EOS';
    case 'juniper_junos':
      return 'Juniper Junos';
    default:
      return vendor;
  }
}

export function formatUptime(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}
