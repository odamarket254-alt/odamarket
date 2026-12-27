import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  UserPlus,
  Shield,
  Key,
  Search,
  CheckCircle2,
  Ban,
  Edit3,
  Clock,
  Activity,
  X,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { notify as toast } from '../../lib/notify';
import { supabase } from '../../lib/supabase';
import { adminApi } from '../../lib/adminApi';
import { useAdminPermissions } from '../../hooks/useAdminPermissions';

interface AdminStaffPageProps {
  defaultTab?: 'employees' | 'roles' | 'permissions';
}

const ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'export'] as const;

export default function AdminStaffPage({ defaultTab = 'employees' }: AdminStaffPageProps) {
  const { can, role: currentRole } = useAdminPermissions();
  const [activeTab, setActiveTab] = useState<'employees' | 'roles' | 'permissions'>(defaultTab);
  const [staff, setStaff] = useState<any[]>([]);
  const [roles, setRoles] = useState<any[]>([]);
  const [modules, setModules] = useState<string[]>([]);
  const [roleMatrix, setRoleMatrix] = useState<Record<string, Record<string, any>>>({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  // Invite modal
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteForm, setInviteForm] = useState({
    email: '',
    firstName: '',
    lastName: '',
    phone: '',
    role: 'manager',
    department: 'Operations',
    jobTitle: '',
    sendInviteEmail: true,
  });
  const [submitting, setSubmitting] = useState(false);

  // Edit modal
  const [editingMember, setEditingMember] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    role: 'manager',
    department: '',
    jobTitle: '',
  });

  // Activity drawer
  const [activityMember, setActivityMember] = useState<any | null>(null);
  const [activityLogs, setActivityLogs] = useState<any[]>([]);
  const [loadingActivity, setLoadingActivity] = useState(false);

  // Per-user permission override selection
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [userOverrides, setUserOverrides] = useState<Record<string, Record<string, boolean>>>({});

  useEffect(() => {
    setActiveTab(defaultTab);
  }, [defaultTab]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [dirRes, rolesRes] = await Promise.all([
        adminApi.get('/staff/directory'),
        adminApi.get('/staff/roles'),
      ]);
      const list = Array.isArray(dirRes?.staff) ? dirRes.staff : [];
      setStaff(list);
      setRoles(Array.isArray(rolesRes?.roles) ? rolesRes.roles : []);
      setModules(Array.isArray(rolesRes?.modules) ? rolesRes.modules : []);
      setRoleMatrix(rolesRes?.matrix || {});
      if (!selectedUserId && list.length > 0) {
        setSelectedUserId(list[0].id);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load staff & permissions.');
    } finally {
      setLoading(false);
    }
  }, [selectedUserId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const channel = supabase
      .channel('admin_staff_rbac_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => void loadData())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_role_permissions' }, () => void loadData())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_user_permissions' }, () => void loadData())
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [loadData]);

  const canManageStaff = can('staff', 'edit') || currentRole === 'super_admin' || currentRole === 'admin';

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await adminApi.post('/staff/invite', inviteForm);
      toast.success(`Staff account ready for ${inviteForm.email}.`);
      setShowInviteModal(false);
      setInviteForm({
        email: '',
        firstName: '',
        lastName: '',
        phone: '',
        role: 'manager',
        department: 'Operations',
        jobTitle: '',
        sendInviteEmail: true,
      });
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Could not add staff member.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEdit = (member: any) => {
    setEditingMember(member);
    setEditForm({
      firstName: member.first_name || '',
      lastName: member.last_name || '',
      phone: member.phone_number || member.phone || '',
      role: member.role || 'manager',
      department: member.department || 'Operations',
      jobTitle: member.job_title || '',
    });
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMember) return;
    setSubmitting(true);
    try {
      await adminApi.patch(`/staff/${editingMember.id}`, editForm);
      toast.success('Staff profile & role updated.');
      setEditingMember(null);
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update staff member.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (member: any, status: 'active' | 'deactivated' | 'suspended') => {
    try {
      await adminApi.patch(`/staff/${member.id}/status`, { status });
      toast.success(`${member.email} marked as ${status}.`);
      await loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update staff status.');
    }
  };

  const handleInspectActivity = async (member: any) => {
    setActivityMember(member);
    setLoadingActivity(true);
    try {
      const res = await adminApi.get(`/staff/${member.id}/activity`);
      setActivityLogs(Array.isArray(res?.logs) ? res.logs : []);
    } catch (err: any) {
      toast.error(err?.message || 'Could not load activity history.');
    } finally {
      setLoadingActivity(false);
    }
  };

  const handleToggleRolePermission = async (roleKey: string, mod: string, action: string, currentVal: boolean) => {
    const existing = roleMatrix[roleKey]?.[mod] || {
      can_view: false,
      can_create: false,
      can_edit: false,
      can_delete: false,
      can_approve: false,
      can_export: false,
    };
    const nextMod = { ...existing, [`can_${action}`]: !currentVal };
    const nextRolePerms = { ...(roleMatrix[roleKey] || {}), [mod]: nextMod };
    setRoleMatrix((prev) => ({ ...prev, [roleKey]: nextRolePerms }));

    try {
      await adminApi.patch(`/staff/roles/${roleKey}/permissions`, { permissions: nextRolePerms });
      toast.success(`Updated ${roleKey.replace(/_/g, ' ')} permissions.`);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to update role permission.');
      void loadData();
    }
  };

  const handleLoadUserOverrides = (memberId: string) => {
    setSelectedUserId(memberId);
    const member = staff.find((s) => s.id === memberId);
    const base = roleMatrix[member?.role || 'customer'] || {};
    const next: Record<string, Record<string, boolean>> = {};
    for (const mod of modules) {
      const row = base[mod] || {};
      next[mod] = {
        view: Boolean(row.can_view),
        create: Boolean(row.can_create),
        edit: Boolean(row.can_edit),
        delete: Boolean(row.can_delete),
        approve: Boolean(row.can_approve),
        export: Boolean(row.can_export),
      };
    }
    setUserOverrides(next);
  };

  useEffect(() => {
    if (selectedUserId && modules.length > 0 && staff.length > 0) {
      handleLoadUserOverrides(selectedUserId);
    }
  }, [selectedUserId, modules.length, staff.length]);

  const handleSaveUserOverrides = async () => {
    if (!selectedUserId) return;
    setSubmitting(true);
    try {
      await adminApi.patch(`/staff/${selectedUserId}/permissions`, { overrides: userOverrides });
      toast.success('Per-user permission overrides saved and synced.');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save user overrides.');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredStaff = staff.filter((s) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (
      String(s.email || '').toLowerCase().includes(q) ||
      String(s.first_name || '').toLowerCase().includes(q) ||
      String(s.last_name || '').toLowerCase().includes(q) ||
      String(s.role || '').toLowerCase().includes(q) ||
      String(s.department || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Staff & Access Control</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Manage marketplace staff accounts, roles, account lifecycle, and granular module permissions.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => void loadData()}
            className="flex items-center gap-2 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] text-sm font-medium whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {can('staff', 'create') && (
            <button
              onClick={() => setShowInviteModal(true)}
              className="flex items-center gap-2 px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium shadow-sm whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-4 h-4" />
              Add / Invite Staff
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[#E8DCC9] pb-1 overflow-x-auto">
        {[
          { id: 'employees', label: 'Staff Directory', icon: Users },
          { id: 'roles', label: 'Role Matrix', icon: Shield },
          { id: 'permissions', label: 'User Overrides', icon: Key },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as any)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-t-lg border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === tab.id
                ? 'border-[#C65A28] text-[#C65A28] bg-[#FFFDF8]'
                : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'
            }`}
          >
            <tab.icon className="w-4 h-4" />
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'employees' && (
        <div className="space-y-4">
          <div className="bg-[#FFFDF8] p-4 rounded-2xl border border-[#E8DCC9] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search staff by name, email, role, department..."
                className="w-full pl-9 pr-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
              />
            </div>
            <div className="text-xs text-[#5F5A54] tabular-nums">
              {filteredStaff.length} staff member(s)
            </div>
          </div>

          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
                  <tr>
                    <th className="px-5 py-3.5 font-semibold">Staff Member</th>
                    <th className="px-5 py-3.5 font-semibold">Role & Dept</th>
                    <th className="px-5 py-3.5 font-semibold">Status</th>
                    <th className="px-5 py-3.5 font-semibold">Last Login</th>
                    <th className="px-5 py-3.5 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E8DCC9]">
                  {loading && staff.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-12 text-center text-[#5F5A54]">
                        <Loader2 className="w-6 h-6 animate-spin text-[#C65A28] mx-auto mb-2" />
                        Loading staff accounts...
                      </td>
                    </tr>
                  ) : filteredStaff.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-12 text-center text-[#8B857D]">
                        No staff members match your search.
                      </td>
                    </tr>
                  ) : (
                    filteredStaff.map((member) => {
                      const status = member.status || (member.is_deleted ? 'deactivated' : 'active');
                      return (
                        <tr key={member.id} className="hover:bg-[#FAF5EC]/60">
                          <td className="px-5 py-3.5">
                            <div className="font-semibold text-[#3A2418]">
                              {[member.first_name, member.last_name].filter(Boolean).join(' ') || member.email}
                            </div>
                            <div className="text-xs text-[#5F5A54]">
                              {member.email} {member.phone_number || member.phone ? `· ${member.phone_number || member.phone}` : ''}
                            </div>
                          </td>
                          <td className="px-5 py-3.5">
                            <span className="inline-block px-2 py-0.5 rounded-md bg-[#FAF5EC] border border-[#E8DCC9] text-xs font-semibold text-[#3A2418] capitalize">
                              {String(member.role || '').replace(/_/g, ' ')}
                            </span>
                            {member.department && (
                              <div className="text-xs text-[#8B857D] mt-0.5">{member.department}</div>
                            )}
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`text-xs font-semibold uppercase ${
                                status === 'active'
                                  ? 'text-emerald-700'
                                  : status === 'suspended'
                                  ? 'text-[#B94A48]'
                                  : 'text-amber-700'
                              }`}
                            >
                              {status}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-xs text-[#5F5A54] tabular-nums">
                            {member.last_login_at ? (
                              <span className="flex items-center gap-1">
                                <Clock className="w-3.5 h-3.5 text-[#8B857D]" />
                                {new Date(member.last_login_at).toLocaleString()}
                              </span>
                            ) : (
                              'Never'
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-right">
                            <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                              <button
                                onClick={() => void handleInspectActivity(member)}
                                className="px-2.5 py-1.5 rounded-lg border border-[#E8DCC9] text-xs font-medium text-[#5F5A54] hover:text-[#3A2418]"
                                title="View Activity History"
                              >
                                <Activity className="w-3.5 h-3.5" />
                              </button>
                              {canManageStaff && (
                                <>
                                  <button
                                    onClick={() => handleOpenEdit(member)}
                                    className="px-2.5 py-1.5 rounded-lg border border-[#E8DCC9] text-xs font-medium text-[#3A2418] hover:border-[#C65A28]"
                                    title="Edit Staff & Role"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  {status !== 'active' ? (
                                    <button
                                      onClick={() => void handleStatusChange(member, 'active')}
                                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 whitespace-nowrap"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5 inline mr-1" />
                                      Activate
                                    </button>
                                  ) : (
                                    <button
                                      onClick={() => void handleStatusChange(member, 'suspended')}
                                      className="px-2.5 py-1.5 rounded-lg bg-red-50 border border-red-200 text-xs font-semibold text-[#B94A48] hover:bg-red-100 whitespace-nowrap"
                                    >
                                      <Ban className="w-3.5 h-3.5 inline mr-1" />
                                      Suspend
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'roles' && (
        <div className="space-y-6">
          {roles.map((r) => (
            <div key={r.role_key} className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
              <div className="px-5 py-3.5 bg-[#FAF5EC] border-b border-[#E8DCC9] flex items-center justify-between">
                <div>
                  <h3 className="font-bold text-[#3A2418]">{r.display_name}</h3>
                  <p className="text-xs text-[#5F5A54]">{r.description}</p>
                </div>
                <span className="text-xs font-mono text-[#8B857D]">{r.role_key}</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="border-b border-[#E8DCC9] text-[#5F5A54]">
                    <tr>
                      <th className="px-5 py-2.5 font-semibold">Module</th>
                      {ACTIONS.map((a) => (
                        <th key={a} className="px-3 py-2.5 font-semibold text-center capitalize">
                          {a}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E8DCC9]">
                    {modules.map((mod) => {
                      const row = roleMatrix[r.role_key]?.[mod] || {};
                      return (
                        <tr key={mod} className="hover:bg-[#FAF5EC]/50">
                          <td className="px-5 py-2.5 font-medium text-[#3A2418] capitalize">
                            {mod.replace(/_/g, ' ')}
                          </td>
                          {ACTIONS.map((action) => {
                            const checked = Boolean(row[`can_${action}`]);
                            return (
                              <td key={action} className="px-3 py-2.5 text-center">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={!canManageStaff || r.role_key === 'super_admin'}
                                  onChange={() =>
                                    void handleToggleRolePermission(r.role_key, mod, action, checked)
                                  }
                                  className="rounded border-[#E8DCC9] text-[#C65A28] cursor-pointer disabled:opacity-50"
                                />
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {activeTab === 'permissions' && (
        <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="max-w-md w-full">
              <label className="block text-xs font-semibold uppercase text-[#5F5A54] mb-1">
                Select Staff Member for Granular Overrides
              </label>
              <select
                value={selectedUserId}
                onChange={(e) => handleLoadUserOverrides(e.target.value)}
                className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
              >
                {staff.map((s) => (
                  <option key={s.id} value={s.id}>
                    {[s.first_name, s.last_name].filter(Boolean).join(' ') || s.email} ({s.role})
                  </option>
                ))}
              </select>
            </div>
            {canManageStaff && (
              <button
                onClick={() => void handleSaveUserOverrides()}
                disabled={submitting || !selectedUserId}
                className="px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-50 text-white rounded-lg text-sm font-medium whitespace-nowrap shrink-0"
              >
                {submitting ? 'Saving...' : 'Save User Overrides'}
              </button>
            )}
          </div>

          <div className="overflow-x-auto border border-[#E8DCC9] rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-[#5F5A54]">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Module</th>
                  {ACTIONS.map((a) => (
                    <th key={a} className="px-3 py-2.5 font-semibold text-center capitalize">
                      {a}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E8DCC9]">
                {modules.map((mod) => (
                  <tr key={mod}>
                    <td className="px-4 py-2.5 font-medium text-[#3A2418] capitalize">{mod.replace(/_/g, ' ')}</td>
                    {ACTIONS.map((action) => (
                      <td key={action} className="px-3 py-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={Boolean(userOverrides[mod]?.[action])}
                          disabled={!canManageStaff}
                          onChange={(e) =>
                            setUserOverrides((prev) => ({
                              ...prev,
                              [mod]: { ...(prev[mod] || {}), [action]: e.target.checked },
                            }))
                          }
                          className="rounded border-[#E8DCC9] text-[#C65A28]"
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Invite Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-50 bg-[#3A2418]/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleInviteSubmit}
            className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-xl max-w-lg w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#E8DCC9] pb-3">
              <h2 className="text-lg font-bold text-[#3A2418]">Add or Invite Staff Member</h2>
              <button type="button" onClick={() => setShowInviteModal(false)} className="p-1 text-[#5F5A54]">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#5F5A54] mb-1">Work Email *</label>
                <input
                  type="email"
                  required
                  value={inviteForm.email}
                  onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">First Name</label>
                <input
                  type="text"
                  value={inviteForm.firstName}
                  onChange={(e) => setInviteForm({ ...inviteForm, firstName: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Last Name</label>
                <input
                  type="text"
                  value={inviteForm.lastName}
                  onChange={(e) => setInviteForm({ ...inviteForm, lastName: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Role *</label>
                <select
                  value={inviteForm.role}
                  onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                >
                  {roles
                    .filter((r) => currentRole === 'super_admin' || r.role_key !== 'super_admin')
                    .map((r) => (
                      <option key={r.role_key} value={r.role_key}>
                        {r.display_name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Department</label>
                <input
                  type="text"
                  value={inviteForm.department}
                  onChange={(e) => setInviteForm({ ...inviteForm, department: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Phone</label>
                <input
                  type="text"
                  value={inviteForm.phone}
                  onChange={(e) => setInviteForm({ ...inviteForm, phone: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Job Title</label>
                <input
                  type="text"
                  value={inviteForm.jobTitle}
                  onChange={(e) => setInviteForm({ ...inviteForm, jobTitle: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2.5 pt-2 border-t border-[#E8DCC9]">
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="px-4 py-2 border border-[#E8DCC9] rounded-lg text-sm font-medium text-[#5F5A54]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-50 text-white rounded-lg text-sm font-medium"
              >
                {submitting ? 'Saving...' : 'Create / Invite Staff'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Modal */}
      {editingMember && (
        <div className="fixed inset-0 z-50 bg-[#3A2418]/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEdit}
            className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-xl max-w-lg w-full p-6 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[#E8DCC9] pb-3">
              <h2 className="text-lg font-bold text-[#3A2418]">Edit Staff: {editingMember.email}</h2>
              <button type="button" onClick={() => setEditingMember(null)} className="p-1 text-[#5F5A54]">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">First Name</label>
                <input
                  type="text"
                  value={editForm.firstName}
                  onChange={(e) => setEditForm({ ...editForm, firstName: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Last Name</label>
                <input
                  type="text"
                  value={editForm.lastName}
                  onChange={(e) => setEditForm({ ...editForm, lastName: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Role</label>
                <select
                  value={editForm.role}
                  onChange={(e) => setEditForm({ ...editForm, role: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                >
                  {roles
                    .filter((r) => currentRole === 'super_admin' || r.role_key !== 'super_admin')
                    .map((r) => (
                      <option key={r.role_key} value={r.role_key}>
                        {r.display_name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Department</label>
                <input
                  type="text"
                  value={editForm.department}
                  onChange={(e) => setEditForm({ ...editForm, department: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Phone</label>
                <input
                  type="text"
                  value={editForm.phone}
                  onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Job Title</label>
                <input
                  type="text"
                  value={editForm.jobTitle}
                  onChange={(e) => setEditForm({ ...editForm, jobTitle: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2.5 pt-2 border-t border-[#E8DCC9]">
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="px-4 py-2 border border-[#E8DCC9] rounded-lg text-sm font-medium text-[#5F5A54]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-50 text-white rounded-lg text-sm font-medium"
              >
                {submitting ? 'Saving...' : 'Save Updates'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Activity Drawer */}
      {activityMember && (
        <div className="fixed inset-0 z-50 bg-[#3A2418]/40 flex justify-end">
          <div className="w-full max-w-lg bg-[#FFFDF8] h-full border-l border-[#E8DCC9] shadow-2xl flex flex-col">
            <div className="px-6 py-4 border-b border-[#E8DCC9] flex items-center justify-between">
              <div>
                <h2 className="font-bold text-[#3A2418]">Activity History</h2>
                <p className="text-xs text-[#5F5A54]">{activityMember.email}</p>
              </div>
              <button onClick={() => setActivityMember(null)} className="p-1 text-[#5F5A54]">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-3">
              {loadingActivity ? (
                <div className="py-10 text-center text-sm text-[#5F5A54]">
                  <Loader2 className="w-5 h-5 animate-spin text-[#C65A28] mx-auto mb-2" />
                  Loading staff logs...
                </div>
              ) : activityLogs.length === 0 ? (
                <p className="text-sm text-[#8B857D] text-center py-8">No recorded actions for this staff member yet.</p>
              ) : (
                activityLogs.map((l) => (
                  <div key={l.id} className="p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9]">
                    <div className="flex justify-between items-center text-xs">
                      <span className="font-mono font-semibold text-[#3A2418]">{l.action}</span>
                      <span className="text-[#8B857D] tabular-nums">{new Date(l.created_at).toLocaleString()}</span>
                    </div>
                    <p className="text-xs text-[#5F5A54] mt-1">
                      Module: {l.module} · Target: {l.target_label || l.target_id || '—'} · Status: {l.status}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
