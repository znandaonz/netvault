import {useEffect, useState} from 'react';
import {Check, Copy, Download, FileCode2} from 'lucide-react';
import {apiFetch, ApiError} from '../lib/api.ts';
import type {BlueprintFile} from '../types/noc.ts';

interface PythonBlueprintViewProps {
  token: string;
}

export function PythonBlueprintView({token}: PythonBlueprintViewProps) {
  const [files, setFiles] = useState<BlueprintFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setLoading(true);
    apiFetch<{files: BlueprintFile[]}>('/api/blueprint/files', {token})
      .then((res) => {
        setFiles(res.files);
        if (res.files.length > 0) {
          setSelectedPath(res.files[0].path);
        }
      })
      .catch((err) => {
        setError(err instanceof ApiError ? err.message : 'Unable to load Python backend files');
      })
      .finally(() => setLoading(false));
  }, [token]);

  const activeFile = files.find((f) => f.path === selectedPath) || files[0] || null;

  function handleCopy() {
    if (!activeFile) return;
    navigator.clipboard.writeText(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  function handleDownloadFile() {
    if (!activeFile) return;
    const blob = new Blob([activeFile.content], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.name;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">
          Python FastAPI + PostgreSQL + Celery Backend
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Complete Python 3.11 codebase using FastAPI, SQLAlchemy 2.0, Netmiko/SNMP, Fernet credential
          encryption, 120s Celery Beat polling, and pytest verification.
        </p>
      </div>

      {error && (
        <div className="p-3 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-96 bg-white border border-slate-200 rounded-lg animate-pulse" />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">Project Files</span>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {files.length} files
              </span>
            </div>
            <div className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto">
              {files.map((file) => {
                const isSelected = file.path === activeFile?.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedPath(file.path)}
                    className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      isSelected ? 'bg-blue-50/80 text-blue-700' : 'hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                      <span className="font-mono text-xs truncate">
                        {file.path.replace(/^python_backend\//, '')}
                      </span>
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 shrink-0">
                      {file.lines}L
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg overflow-hidden">
            {activeFile ? (
              <>
                <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-4 bg-slate-50">
                  <span className="font-mono text-xs font-semibold text-slate-800 truncate">
                    {activeFile.path}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                    >
                      {copied ? (
                        <Check className="w-3.5 h-3.5 text-green-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadFile}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download</span>
                    </button>
                  </div>
                </div>
                <pre className="p-5 font-mono text-xs leading-6 text-slate-800 overflow-x-auto max-h-[600px] overflow-y-auto">
                  {activeFile.content}
                </pre>
              </>
            ) : (
              <div className="p-8 text-sm text-slate-500">No blueprint files available.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
