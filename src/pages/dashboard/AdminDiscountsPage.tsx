import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Search, Tag, Edit3, Trash2, CheckCircle2, Ban, X, Loader2, RefreshCw } from 'lucide-react';
import { notify as toast } from '../../lib/notify';
import { supabase } from '../../lib/supabase';
import { adminApi } from '../../lib/adminApi';
import { useAdminPermissions } from '../../hooks/useAdminPermissions';

export default function AdminDiscountsPage() {
  const { can } = useAdminPermissions();
  const [coupons, setCoupons] = useState<any[]>([]);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'expired'>('all');
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    code: '',
    description: '',
    discount_type: 'percentage',
    discount_value: '10',
    min_order_amount: '0',
    max_discount_amount: '',
    usage_limit: '',
    per_user_limit: '1',
    target_segment: 'all',
    campaign_id: '',
    starts_at: '',
    expires_at: '',
    is_active: true,
  });

  const canCreate = can('marketing', 'create');
  const canEdit = can('marketing', 'edit');
  const canDelete = can('marketing', 'delete');

  const fetchCoupons = useCallback(async () => {
    setLoading(true);
    try {
      const [cRes, campRes] = await Promise.all([
        adminApi.get('/marketing/coupons'),
        adminApi.get('/marketing/campaigns').catch(() => ({ campaigns: [] })),
      ]);
      setCoupons(Array.isArray(cRes?.coupons) ? cRes.coupons : []);
      setCampaigns(Array.isArray(campRes?.campaigns) ? campRes.campaigns : []);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load discount coupons.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchCoupons();
  }, [fetchCoupons]);

  useEffect(() => {
    const channel = supabase
      .channel('admin_coupons_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'discount_coupons' }, () => {
        void fetchCoupons();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchCoupons]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      code: '',
      description: '',
      discount_type: 'percentage',
      discount_value: '10',
      min_order_amount: '0',
      max_discount_amount: '',
      usage_limit: '',
      per_user_limit: '1',
      target_segment: 'all',
      campaign_id: '',
      starts_at: '',
      expires_at: '',
      is_active: true,
    });
    setShowModal(true);
  };

  const openEdit = (c: any) => {
    setEditing(c);
    setForm({
      code: c.code || '',
      description: c.description || '',
      discount_type: c.discount_type || 'percentage',
      discount_value: String(c.discount_value ?? 0),
      min_order_amount: String(c.min_order_amount ?? 0),
      max_discount_amount: c.max_discount_amount != null ? String(c.max_discount_amount) : '',
      usage_limit: c.usage_limit != null ? String(c.usage_limit) : '',
      per_user_limit: c.per_user_limit != null ? String(c.per_user_limit) : '1',
      target_segment: c.target_segment || 'all',
      campaign_id: c.campaign_id || '',
      starts_at: c.starts_at ? new Date(c.starts_at).toISOString().slice(0, 16) : '',
      expires_at: c.expires_at ? new Date(c.expires_at).toISOString().slice(0, 16) : '',
      is_active: Boolean(c.is_active),
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = form.code.trim().toUpperCase();
    if (!cleanCode) {
      toast.error('Coupon code is required.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        code: cleanCode,
        description: form.description || null,
        discount_type: form.discount_type,
        discount_value: Number(form.discount_value || 0),
        min_order_amount: Number(form.min_order_amount || 0),
        max_discount_amount: form.max_discount_amount ? Number(form.max_discount_amount) : null,
        usage_limit: form.usage_limit ? Number(form.usage_limit) : null,
        per_user_limit: form.per_user_limit ? Number(form.per_user_limit) : null,
        target_segment: form.target_segment,
        campaign_id: form.campaign_id || null,
        starts_at: form.starts_at ? new Date(form.starts_at).toISOString() : null,
        expires_at: form.expires_at ? new Date(form.expires_at).toISOString() : null,
        is_active: form.is_active,
      };
      if (editing) {
        await adminApi.patch(`/marketing/coupons/${editing.id}`, payload);
        toast.success(`Coupon ${cleanCode} updated.`);
      } else {
        await adminApi.post('/marketing/coupons', payload);
        toast.success(`Coupon ${cleanCode} created.`);
      }
      setShowModal(false);
      await fetchCoupons();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to save coupon.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (c: any) => {
    try {
      await adminApi.patch(`/marketing/coupons/${c.id}`, { is_active: !c.is_active });
      toast.success(`${c.code} ${!c.is_active ? 'activated' : 'disabled'}.`);
      await fetchCoupons();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update coupon.');
    }
  };

  const handleDelete = async (c: any) => {
    if (!window.confirm(`Archive or delete coupon "${c.code}"?`)) return;
    try {
      await adminApi.del(`/marketing/coupons/${c.id}`);
      toast.success(`Coupon ${c.code} removed.`);
      await fetchCoupons();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete coupon.');
    }
  };

  const nowMs = Date.now();
  const filtered = coupons.filter((c) => {
    const isExpired = c.expires_at && new Date(c.expires_at).getTime() < nowMs;
    if (statusFilter === 'active' && (!c.is_active || isExpired)) return false;
    if (statusFilter === 'inactive' && c.is_active) return false;
    if (statusFilter === 'expired' && !isExpired) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      String(c.code || '').toLowerCase().includes(q) ||
      String(c.description || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Discounts & Coupons</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Create server-validated promo codes with usage caps, segment rules, and live checkout validation.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => void fetchCoupons()}
            className="flex items-center gap-1.5 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] text-sm font-medium whitespace-nowrap"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canCreate && (
            <button
              onClick={openCreate}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium shadow-sm whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New Coupon
            </button>
          )}
        </div>
      </div>

      <div className="bg-[#FFFDF8] p-4 rounded-2xl border border-[#E8DCC9] flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[#8B857D] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search coupon code or description..."
            className="w-full pl-9 pr-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as any)}
          className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm"
        >
          <option value="all">All Coupons</option>
          <option value="active">Active</option>
          <option value="inactive">Disabled</option>
          <option value="expired">Expired</option>
        </select>
      </div>

      <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#FAF5EC] border-b border-[#E8DCC9] text-xs uppercase text-[#5F5A54]">
              <tr>
                <th className="px-5 py-3.5 font-semibold">Code</th>
                <th className="px-5 py-3.5 font-semibold">Discount</th>
                <th className="px-5 py-3.5 font-semibold">Rules</th>
                <th className="px-5 py-3.5 font-semibold">Redemptions</th>
                <th className="px-5 py-3.5 font-semibold">Status</th>
                <th className="px-5 py-3.5 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E8DCC9]">
              {loading && coupons.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-[#5F5A54]">
                    <Loader2 className="w-6 h-6 animate-spin text-[#C65A28] mx-auto mb-2" />
                    Loading coupons...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-12 text-center text-[#8B857D]">
                    <Tag className="w-10 h-10 mx-auto mb-2 opacity-30" />
                    No discount coupons found.
                  </td>
                </tr>
              ) : (
                filtered.map((c) => {
                  const isExpired = c.expires_at && new Date(c.expires_at).getTime() < nowMs;
                  return (
                    <tr key={c.id} className="hover:bg-[#FAF5EC]/60">
                      <td className="px-5 py-3.5">
                        <div className="font-mono font-bold text-[#3A2418]">{c.code}</div>
                        {c.description && <div className="text-xs text-[#5F5A54]">{c.description}</div>}
                      </td>
                      <td className="px-5 py-3.5 font-semibold text-[#C65A28] tabular-nums">
                        {c.discount_type === 'percentage'
                          ? `${c.discount_value}% off`
                          : c.discount_type === 'free_shipping'
                          ? 'Free Delivery'
                          : `KSh ${Number(c.discount_value).toLocaleString()} off`}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-[#5F5A54]">
                        <div>Min: KSh {Number(c.min_order_amount || 0).toLocaleString()}</div>
                        <div>Segment: {String(c.target_segment || 'all').replace(/_/g, ' ')}</div>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-[#3A2418] tabular-nums">
                        <div className="font-semibold">
                          {c.used_count ?? 0} {c.usage_limit ? `/ ${c.usage_limit}` : 'used'}
                        </div>
                        <div className="text-[#8B857D]">
                          Saved: KSh {Math.round(Number(c.total_discount_given || 0)).toLocaleString()}
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <span
                          className={`text-xs font-bold uppercase ${
                            isExpired ? 'text-[#B94A48]' : c.is_active ? 'text-emerald-700' : 'text-[#8B857D]'
                          }`}
                        >
                          {isExpired ? 'Expired' : c.is_active ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap space-x-1">
                        {canEdit && (
                          <>
                            <button
                              onClick={() => openEdit(c)}
                              className="p-1.5 rounded-lg border border-[#E8DCC9] text-[#3A2418] hover:border-[#C65A28]"
                              title="Edit Coupon"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => void handleToggleActive(c)}
                              className="p-1.5 rounded-lg border border-[#E8DCC9] text-[#5F5A54]"
                              title={c.is_active ? 'Disable' : 'Activate'}
                            >
                              {c.is_active ? <Ban className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                            </button>
                          </>
                        )}
                        {canDelete && (
                          <button
                            onClick={() => void handleDelete(c)}
                            className="p-1.5 rounded-lg border border-red-200 text-[#B94A48] hover:bg-red-50"
                            title="Delete Coupon"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-[#3A2418]/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSave}
            className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-[#E8DCC9] pb-3">
              <h2 className="text-lg font-bold text-[#3A2418]">
                {editing ? `Edit Coupon: ${editing.code}` : 'Create Discount Coupon'}
              </h2>
              <button type="button" onClick={() => setShowModal(false)} className="p-1 text-[#5F5A54]">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#5F5A54] mb-1">Coupon Code *</label>
                <input
                  required
                  value={form.code}
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                  placeholder="e.g. KARIBU15"
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg font-mono uppercase"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Discount Type</label>
                <select
                  value={form.discount_type}
                  onChange={(e) => setForm({ ...form, discount_type: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                >
                  <option value="percentage">Percentage (%)</option>
                  <option value="fixed">Fixed Amount (KSh)</option>
                  <option value="free_shipping">Free Delivery</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">
                  {form.discount_type === 'percentage' ? 'Percent Value (%)' : 'Amount (KSh)'}
                </label>
                <input
                  type="number"
                  min="0"
                  disabled={form.discount_type === 'free_shipping'}
                  value={form.discount_value}
                  onChange={(e) => setForm({ ...form, discount_value: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg disabled:opacity-50"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Min Order (KSh)</label>
                <input
                  type="number"
                  min="0"
                  value={form.min_order_amount}
                  onChange={(e) => setForm({ ...form, min_order_amount: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Max Discount Cap (KSh)</label>
                <input
                  type="number"
                  min="0"
                  placeholder="Unlimited"
                  value={form.max_discount_amount}
                  onChange={(e) => setForm({ ...form, max_discount_amount: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Global Usage Limit</label>
                <input
                  type="number"
                  min="1"
                  placeholder="Unlimited"
                  value={form.usage_limit}
                  onChange={(e) => setForm({ ...form, usage_limit: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Per-Buyer Limit</label>
                <input
                  type="number"
                  min="1"
                  value={form.per_user_limit}
                  onChange={(e) => setForm({ ...form, per_user_limit: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Audience Segment</label>
                <select
                  value={form.target_segment}
                  onChange={(e) => setForm({ ...form, target_segment: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                >
                  <option value="all">All Customers</option>
                  <option value="new_buyers">New Buyers Only</option>
                  <option value="returning_buyers">Returning Buyers</option>
                  <option value="wholesale">Wholesale Orders</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Linked Campaign</label>
                <select
                  value={form.campaign_id}
                  onChange={(e) => setForm({ ...form, campaign_id: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                >
                  <option value="">None</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Valid From</label>
                <input
                  type="datetime-local"
                  value={form.starts_at}
                  onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Expires At</label>
                <input
                  type="datetime-local"
                  value={form.expires_at}
                  onChange={(e) => setForm({ ...form, expires_at: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#5F5A54] mb-1">Description</label>
                <input
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-2 border-t border-[#E8DCC9]">
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="px-4 py-2 border border-[#E8DCC9] rounded-lg text-sm font-medium text-[#5F5A54]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-50 text-white rounded-lg text-sm font-medium"
              >
                {saving ? 'Saving...' : editing ? 'Save Coupon' : 'Create Coupon'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
