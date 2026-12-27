import React, { useState, useEffect, useCallback } from 'react';
import {
  Search,
  Download,
  ShieldCheck,
  Filter,
  Calendar,
  Eye,
  X,
  RefreshCw,
  Clock,
  Lock,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { Navigate } from 'react-router-dom';
import { notify as toast } from '../../lib/notify';
import { supabase } from '../../lib/supabase';
import { adminApi } from '../../lib/adminApi';
import { useAdminPermissions } from '../../hooks/useAdminPermissions';

interface AuditLogEntry {
  id: string;
  actor_id: string | null;
  actor_email: string | null;
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  module: string;
  target_table: string | null;
  target_id: string | null;
  target_label: string | null;
  previous_values: any;
  new_values: any;
  status: 'success' | 'denied' | 'failed';
  error_message: string | null;
  ip_address: string | null;
  user_agent: string | null;
  source: string | null;
  created_at: string;
}

const MODULES = [
  'all',
  'orders',
  'products',
  'inventory',
  'finance',
  'marketing',
  'flash_sales',
  'staff',
  'settings',
  'security',
  'delivery',
  'audit',
];

export default function AdminAuditPage() {
  const { can, initialized, role } = useAdminPermissions();
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedLog, setSelectedLog] = useState<AuditLogEntry | null>(null);
  const [warningNote, setWarningNote] = useState<string | null>(null);

  const canView = can('audit', 'view') || role === 'admin' || role === 'super_admin';

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (moduleFilter !== 'all') params.set('module', moduleFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());
      if (dateFrom) params.set('from', new Date(dateFrom).toISOString());
      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        params.set('to', end.toISOString());
      }
      params.set('limit', '150');

      const res = await adminApi.get(`/audit-logs?${params.toString()}`);
      setLogs(Array.isArray(res?.logs) ? res.logs : []);
      setTotal(Number(res?.total || 0));
      setWarningNote(res?.warning || null);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [moduleFilter, statusFilter, search, dateFrom, dateTo]);

  useEffect(() => {
    if (!canView) return;
    void fetchLogs();
  }, [canView, fetchLogs]);

  useEffect(() => {
    if (!canView) return;
    const channel = supabase
      .channel('admin_audit_logs_realtime')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'admin_audit_logs' },
        (payload) => {
          const row = payload.new as AuditLogEntry;
          if (!row?.id) return;
          setLogs((prev) => [row, ...prev.slice(0, 149)]);
          setTotal((t) => t + 1);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [canView]);

  if (initialized && !canView) {
    return <Navigate to="/admin/dashboard" replace />;
  }

  const handleExportCsv = () => {
    const header = ['Timestamp', 'Actor', 'Role', 'Module', 'Action', 'Target', 'Status', 'Source', 'IP'];
    const rows = logs.map((l) => [
      l.created_at,
      l.actor_email || l.actor_name || 'System',
      l.actor_role || '',
      l.module,
      l.action,
      l.target_label || l.target_id || '',
      l.status,
      l.source || 'server',
      l.ip_address || '',
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `oda-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Audit Logs</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Append-only administrative, financial, inventory, and authentication ledger ({total.toLocaleString()} records).
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FAF5EC] border border-[#E8DCC9] text-xs font-medium text-[#5F5A54] whitespace-nowrap shrink-0">
            <Lock className="w-3.5 h-3.5 text-[#C65A28]" />
            <span>Tamper-Resistant</span>
          </div>
          <button
            onClick={() => void fetchLogs()}
            className="flex items-center gap-2 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] transition-colors text-sm font-medium whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={handleExportCsv}
            disabled={logs.length === 0}
            className="flex items-center gap-2 px-3.5 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-50 text-white rounded-lg transition-colors text-sm font-medium shadow-sm whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            Export CSV
          </button>
        </div>
      </div>

      {warningNote && (
        <div className="flex items-center gap-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
          <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
          <span>{warningNote}</span>
        </div>
      )}

      {/* Filters */}
      <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-4 shadow-sm space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-4 relative">
            <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search actor email, action, record..."
              className="w-full pl-9 pr-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] focus:outline-none focus:ring-2 focus:ring-[#C65A28]/20 focus:border-[#C65A28]"
            />
          </div>
          <div className="md:col-span-3 flex items-center gap-2">
            <Filter className="w-4 h-4 text-[#8B857D] shrink-0" />
            <select
              value={moduleFilter}
              onChange={(e) => setModuleFilter(e.target.value)}
              className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] capitalize focus:outline-none focus:border-[#C65A28]"
            >
              {MODULES.map((m) => (
                <option key={m} value={m}>
                  {m === 'all' ? 'All Modules' : m.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] focus:outline-none focus:border-[#C65A28]"
            >
              <option value="all">All Statuses</option>
              <option value="success">Success</option>
              <option value="denied">Denied</option>
              <option value="failed">Failed</option>
            </select>
          </div>
          <div className="md:col-span-3 flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[#8B857D] shrink-0" />
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full px-2 py-1.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-xs text-[#3A2418]"
              aria-label="From date"
            />
            <span className="text-xs text-[#8B857D]">to</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full px-2 py-1.5 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-xs text-[#3A2418]"
              aria-label="To date"
            />
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
              <tr>
                <th className="px-5 py-3.5 font-semibold">Timestamp</th>
                <th className="px-5 py-3.5 font-semibold">Actor</th>
                <th className="px-5 py-3.5 font-semibold">Module</th>
                <th className="px-5 py-3.5 font-semibold">Action & Target</th>
                <th className="px-5 py-3.5 font-semibold">Status</th>
                <th className="px-5 py-3.5 font-semibold text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8DCC9]">
              {loading && logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-[#5F5A54]">
                    <Loader2 className="w-6 h-6 animate-spin text-[#C65A28] mx-auto mb-2" />
                    Loading audit events...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-[#8B857D]">
                    <ShieldCheck className="w-10 h-10 mx-auto mb-2 opacity-30" />
                    No audit records match the selected filters.
                  </td>
                </tr>
              ) : (
                logs.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[#FAF5EC]/60 transition-colors">
                    <td className="px-5 py-3.5 text-xs text-[#5F5A54] tabular-nums whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-[#8B857D]" />
                        {new Date(entry.created_at).toLocaleString()}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-[#3A2418] text-sm">
                        {entry.actor_name || entry.actor_email || 'Database Trigger'}
                      </div>
                      <div className="text-xs text-[#8B857D]">
                        {entry.actor_email ? `${entry.actor_email} · ` : ''}
                        <span className="capitalize">{(entry.actor_role || 'system').replace(/_/g, ' ')}</span>
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <span className="inline-block px-2 py-0.5 rounded-md bg-[#FAF5EC] border border-[#E8DCC9] text-xs font-medium text-[#5F5A54] capitalize">
                        {entry.module.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="font-mono text-xs font-semibold text-[#3A2418]">{entry.action}</div>
                      {(entry.target_label || entry.target_id) && (
                        <div className="text-xs text-[#5F5A54] truncate max-w-xs">
                          {entry.target_table ? `${entry.target_table}: ` : ''}
                          {entry.target_label || entry.target_id}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`text-xs font-semibold uppercase tracking-wide ${
                          entry.status === 'success'
                            ? 'text-emerald-700'
                            : entry.status === 'denied'
                            ? 'text-amber-700'
                            : 'text-[#B94A48]'
                        }`}
                      >
                        {entry.status}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <button
                        onClick={() => setSelectedLog(entry)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E8DCC9] hover:border-[#C65A28] text-xs font-medium text-[#3A2418] hover:text-[#C65A28] transition-colors whitespace-nowrap"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inspection Drawer */}
      {selectedLog && (
        <div className="fixed inset-0 z-50 bg-[#3A2418]/40 flex justify-end">
          <div className="w-full max-w-xl bg-[#FFFDF8] h-full shadow-2xl border-l border-[#E8DCC9] flex flex-col">
            <div className="px-6 py-4 border-b border-[#E8DCC9] flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-[#3A2418]">{selectedLog.action}</h2>
                <p className="text-xs text-[#5F5A54] mt-0.5 tabular-nums">
                  {new Date(selectedLog.created_at).toLocaleString()} · Source: {selectedLog.source || 'server'}
                </p>
              </div>
              <button
                onClick={() => setSelectedLog(null)}
                className="p-2 rounded-lg hover:bg-[#FAF5EC] text-[#5F5A54]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-5 text-sm">
              <div className="grid grid-cols-2 gap-4 bg-[#FAF5EC] p-4 rounded-xl border border-[#E8DCC9]">
                <div>
                  <p className="text-xs text-[#8B857D] uppercase font-medium">Actor</p>
                  <p className="font-semibold text-[#3A2418] mt-0.5">
                    {selectedLog.actor_email || selectedLog.actor_name || 'System'}
                  </p>
                  <p className="text-xs text-[#5F5A54] capitalize">
                    Role: {(selectedLog.actor_role || 'system').replace(/_/g, ' ')}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#8B857D] uppercase font-medium">Target Record</p>
                  <p className="font-semibold text-[#3A2418] mt-0.5 break-all">
                    {selectedLog.target_label || selectedLog.target_id || '—'}
                  </p>
                  <p className="text-xs text-[#5F5A54]">
                    Table: {selectedLog.target_table || '—'} · IP: {selectedLog.ip_address || '—'}
                  </p>
                </div>
              </div>

              {selectedLog.error_message && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs">
                  <strong>Message:</strong> {selectedLog.error_message}
                </div>
              )}

              <div>
                <h3 className="text-xs font-semibold uppercase text-[#5F5A54] mb-2">Previous Values</h3>
                <pre className="p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] text-xs text-[#3A2418] overflow-x-auto font-mono max-h-60">
                  {selectedLog.previous_values ? JSON.stringify(selectedLog.previous_values, null, 2) : 'None recorded'}
                </pre>
              </div>

              <div>
                <h3 className="text-xs font-semibold uppercase text-[#5F5A54] mb-2">New Values</h3>
                <pre className="p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] text-xs text-[#3A2418] overflow-x-auto font-mono max-h-60">
                  {selectedLog.new_values ? JSON.stringify(selectedLog.new_values, null, 2) : 'None recorded'}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
