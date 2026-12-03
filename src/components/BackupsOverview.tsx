import {FileDiff} from 'lucide-react';
import {formatTimestamp, vendorLabel} from '../lib/api.ts';
import type {DeviceSummary} from '../types/noc.ts';

interface BackupsOverviewProps {
  devices: DeviceSummary[];
  onOpenDeviceBackups: (deviceId: number) => void;
}

export function BackupsOverview({devices, onOpenDeviceBackups}: BackupsOverviewProps) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Configuration Backup Archive</h1>
        <p className="text-sm text-slate-500 mt-1">
          Automated SHA-256 change-tracked running configurations across managed switches and routers.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Hostname</th>
                <th className="py-3 px-5">IP Address</th>
                <th className="py-3 px-5">Platform</th>
                <th className="py-3 px-5">Site</th>
                <th className="py-3 px-5 text-right">Versions</th>
                <th className="py-3 px-5">Last Snapshot</th>
                <th className="py-3 px-5 text-right">Inspect & Diff</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {devices.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50/80">
                  <td className="py-3 px-5 font-mono text-xs font-semibold text-slate-900">
                    {d.hostname}
                  </td>
                  <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-600">
                    {d.ip_address}
                  </td>
                  <td className="py-3 px-5 text-xs text-slate-700">{vendorLabel(d.vendor)}</td>
                  <td className="py-3 px-5 text-xs text-slate-600">{d.site}</td>
                  <td className="py-3 px-5 text-right font-mono text-xs tabular-nums text-slate-900">
                    {d.backup_count}
                  </td>
                  <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-600">
                    {formatTimestamp(d.last_backup_at)}
                  </td>
                  <td className="py-3 px-5 text-right">
                    <button
                      type="button"
                      onClick={() => onOpenDeviceBackups(d.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-600 bg-white border border-slate-300 rounded hover:bg-blue-50 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <FileDiff className="w-3.5 h-3.5" />
                      <span>View Diffs</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
