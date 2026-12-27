import React, { useEffect, useState, useCallback } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  Users,
  Lock,
  RefreshCw,
  ArrowRight,
  Loader2,
  UserX,
  Activity,
} from 'lucide-react';
import { Link, Navigate } from 'react-router-dom';
import { notify as toast } from '../../lib/notify';
import { adminApi } from '../../lib/adminApi';
import { useAdminPermissions } from '../../hooks/useAdminPermissions';

export default function AdminSecurityPage() {
  const { can, initialized, role } = useAdminPermissions();
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<any>(null);

  const canView = can('security', 'view') || role === 'admin' || role === 'super_admin';

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.get('/security/overview');
      setOverview(res?.overview || null);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load security overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!canView) return;
    void loadOverview();
  }, [canView, loadOverview]);

  if (initialized && !canView) {
    return <Navigate to="/admin/dashboard" replace />;
  }

  const metrics = overview || {
    deniedCount24h: 0,
    failedCount24h: 0,
    recentLogins24h: 0,
    activeStaffCount: 0,
    suspendedStaffCount: 0,
    require2faStaff: true,
    auditRetentionDays: 365,
    recentEvents: [],
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Security Center</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Live RBAC enforcement, denied access monitoring, staff session status, and policy controls.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => void loadOverview()}
            className="flex items-center gap-2 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] text-sm font-medium whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <Link
            to="/admin/dashboard/settings?tab=security"
            className="flex items-center gap-2 px-3.5 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium shadow-sm whitespace-nowrap shrink-0"
          >
            <Lock className="w-4 h-4" />
            Security Settings
          </Link>
        </div>
      </div>

      {loading && !overview ? (
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-12 flex flex-col items-center justify-center text-[#5F5A54]">
          <Loader2 className="w-7 h-7 animate-spin text-[#C65A28] mb-2" />
          Loading live security posture...
        </div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-[#5F5A54] uppercase">Denied Access (24h)</span>
                <ShieldAlert className="h-4 w-4 text-[#B94A48]" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] tabular-nums">{metrics.deniedCount24h}</div>
              <p className="text-xs text-[#8B857D] mt-1">Blocked unauthorized requests</p>
            </div>

            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-[#5F5A54] uppercase">Staff Sign-Ins (24h)</span>
                <Activity className="h-4 w-4 text-[#C65A28]" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] tabular-nums">{metrics.recentLogins24h}</div>
              <p className="text-xs text-[#8B857D] mt-1">OTP-verified logins</p>
            </div>

            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-[#5F5A54] uppercase">Active Staff</span>
                <Users className="h-4 w-4 text-emerald-700" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] tabular-nums">{metrics.activeStaffCount}</div>
              <p className="text-xs text-[#8B857D] mt-1">2FA OTP Required: {metrics.require2faStaff ? 'On' : 'Off'}</p>
            </div>

            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-[#5F5A54] uppercase">Suspended / Inactive</span>
                <UserX className="h-4 w-4 text-amber-700" />
              </div>
              <div className="text-2xl font-bold text-[#3A2418] tabular-nums">{metrics.suspendedStaffCount}</div>
              <p className="text-xs text-[#8B857D] mt-1">Blocked from login & APIs</p>
            </div>
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
              <div className="px-6 py-4 border-b border-[#E8DCC9] flex items-center justify-between">
                <h2 className="font-bold text-[#3A2418]">Recent Security Events</h2>
                <Link
                  to="/admin/dashboard/audit"
                  className="text-xs font-semibold text-[#C65A28] hover:underline flex items-center gap-1"
                >
                  Full Audit Log <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
              <div className="divide-y divide-[#E8DCC9]">
                {Array.isArray(metrics.recentEvents) && metrics.recentEvents.length > 0 ? (
                  metrics.recentEvents.map((ev: any) => (
                    <div key={ev.id} className="px-6 py-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#3A2418] font-mono truncate">{ev.action}</p>
                        <p className="text-xs text-[#5F5A54] truncate">
                          {ev.actor_email || 'System'} · {ev.module}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <span
                          className={`text-xs font-semibold uppercase ${
                            ev.status === 'success'
                              ? 'text-emerald-700'
                              : ev.status === 'denied'
                              ? 'text-amber-700'
                              : 'text-[#B94A48]'
                          }`}
                        >
                          {ev.status}
                        </span>
                        <p className="text-[11px] text-[#8B857D] tabular-nums">
                          {new Date(ev.created_at).toLocaleString()}
                        </p>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="px-6 py-10 text-center text-sm text-[#8B857D]">
                    No recent security events recorded.
                  </div>
                )}
              </div>
            </div>

            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm p-6 space-y-4">
              <div className="flex items-center gap-2.5 text-emerald-800">
                <ShieldCheck className="w-5 h-5" />
                <h2 className="font-bold text-[#3A2418]">Platform Protection Active</h2>
              </div>
              <ul className="space-y-2.5 text-sm text-[#5F5A54]">
                <li>• Row-Level Security (RLS) enforced on audit logs, finance, staff permissions, and flash sales.</li>
                <li>• Privilege-escalation guards prevent non-super-admins from granting super admin access.</li>
                <li>• Server-side verification overrides all cart totals, flash sale pricing, and coupon redemptions.</li>
                <li>• Payment secrets remain server-only and are never exposed in frontend API responses.</li>
                <li>• Audit retention policy currently configured to {metrics.auditRetentionDays} days.</li>
              </ul>
              <div className="pt-2 flex gap-3 flex-wrap">
                <Link
                  to="/admin/dashboard/staff/roles"
                  className="px-3.5 py-2 rounded-lg border border-[#E8DCC9] hover:border-[#C65A28] text-xs font-semibold text-[#3A2418] hover:text-[#C65A28]"
                >
                  Manage Role Matrix
                </Link>
                <Link
                  to="/admin/dashboard/staff/employees"
                  className="px-3.5 py-2 rounded-lg border border-[#E8DCC9] hover:border-[#C65A28] text-xs font-semibold text-[#3A2418] hover:text-[#C65A28]"
                >
                  Review Staff Accounts
                </Link>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
