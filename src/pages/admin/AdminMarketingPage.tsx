import React, { useState, useEffect, useCallback } from 'react';
import {
  Megaphone,
  Ticket,
  Plus,
  Edit3,
  Trash2,
  Archive,
  Play,
  Pause,
  Loader2,
  RefreshCw,
  X,
  BarChart3,
  Upload,
} from 'lucide-react';
import AdminBannersManager from './AdminBannersManager';
import { BannerLivePreview } from '../../components/admin/BannerLivePreview';
import { notify as toast } from '../../lib/notify';
import { supabase } from '../../lib/supabase';
import { adminApi } from '../../lib/adminApi';
import { useAdminPermissions } from '../../hooks/useAdminPermissions';

export default function AdminMarketingPage() {
  const { can } = useAdminPermissions();
  const [activeTab, setActiveTab] = useState<'campaigns' | 'banners'>('campaigns');
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);

  const [form, setForm] = useState({
    title: '',
    description: '',
    campaign_type: 'banner',
    is_active: true,
    is_archived: false,
    target_segment: 'all',
    cta_text: 'Shop Now',
    cta_link: '/products',
    image_url: '',
    badge_text: 'CAMPAIGN',
    starts_at: '',
    ends_at: '',
  });

  const canEdit = can('marketing', 'edit') || can('marketing', 'create');

  const fetchCampaigns = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.get('/marketing/campaigns');
      setCampaigns(Array.isArray(res?.campaigns) ? res.campaigns : []);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load campaigns.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchCampaigns();
  }, [fetchCampaigns]);

  useEffect(() => {
    const channel = supabase
      .channel('admin_marketing_campaigns_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'marketing_campaigns' }, () => {
        void fetchCampaigns();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchCampaigns]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      title: '',
      description: '',
      campaign_type: 'banner',
      is_active: true,
      is_archived: false,
      target_segment: 'all',
      cta_text: 'Shop Now',
      cta_link: '/products',
      image_url: '',
      badge_text: 'LIMITED OFFER',
      starts_at: '',
      ends_at: '',
    });
    setShowModal(true);
  };

  const openEdit = (c: any) => {
    setEditing(c);
    setForm({
      title: c.title || '',
      description: c.description || c.body_text || '',
      campaign_type: c.campaign_type || 'banner',
      is_active: c.is_active !== false,
      is_archived: Boolean(c.is_archived),
      target_segment: c.target_segment || 'all',
      cta_text: c.cta_text || c.cta_label || 'Shop Now',
      cta_link: c.cta_link || c.cta_url || '/products',
      image_url: c.image_url || '',
      badge_text: c.badge_text || '',
      starts_at: c.starts_at ? new Date(c.starts_at).toISOString().slice(0, 16) : '',
      ends_at: c.ends_at ? new Date(c.ends_at).toISOString().slice(0, 16) : '',
    });
    setShowModal(true);
  };

  const handleImageUpload = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    try {
      const ext = file.name.split('.').pop() || 'jpg';
      const path = `campaigns/camp-${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from('products').upload(path, file, {
        upsert: true,
        contentType: file.type,
      });
      if (error) throw error;
      const { data } = supabase.storage.from('products').getPublicUrl(path);
      setForm((prev) => ({ ...prev, image_url: data.publicUrl }));
      toast.success('Campaign image uploaded.');
    } catch (err: any) {
      toast.error(err?.message || 'Image upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        title: form.title,
        description: form.description,
        campaign_type: form.campaign_type,
        target_segment: form.target_segment,
        cta_text: form.cta_text,
        cta_link: form.cta_link,
        image_url: form.image_url || null,
        badge_text: form.badge_text || null,
        is_active: form.is_active,
        is_archived: form.is_archived,
        starts_at: form.starts_at ? new Date(form.starts_at).toISOString() : null,
        ends_at: form.ends_at ? new Date(form.ends_at).toISOString() : null,
      };
      if (editing) {
        await adminApi.patch(`/marketing/campaigns/${editing.id}`, payload);
        toast.success('Campaign updated & synced to storefront.');
      } else {
        await adminApi.post('/marketing/campaigns', payload);
        toast.success('Campaign created & synced to storefront.');
      }
      setShowModal(false);
      await fetchCampaigns();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save campaign.');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickStatus = async (c: any, nextState: 'active' | 'paused' | 'archived') => {
    try {
      const patch =
        nextState === 'active'
          ? { is_active: true, is_archived: false }
          : nextState === 'archived'
            ? { is_active: false, is_archived: true }
            : { is_active: false };
      await adminApi.patch(`/marketing/campaigns/${c.id}`, patch);
      toast.success(`Campaign marked as ${nextState}.`);
      await fetchCampaigns();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to update campaign.');
    }
  };

  const handleDelete = async (c: any) => {
    if (!window.confirm(`Delete campaign "${c.title}"?`)) return;
    try {
      await adminApi.del(`/marketing/campaigns/${c.id}`);
      toast.success('Campaign deleted.');
      await fetchCampaigns();
    } catch (err: any) {
      toast.error(err?.message || 'Unable to delete campaign.');
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Marketing & Campaigns</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Launch storefront announcements, banners, buyer-segment promos, and track conversions in real time.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => void fetchCampaigns()}
            className="flex items-center gap-1.5 px-3 py-2 bg-[#FFFDF8] border border-[#E8DCC9] text-[#5F5A54] rounded-lg hover:bg-[#FAF5EC] text-sm font-medium whitespace-nowrap"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {activeTab === 'campaigns' && canEdit && (
            <button
              onClick={openCreate}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#C65A28] hover:bg-[#B24E20] text-white rounded-lg text-sm font-medium shadow-sm whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New Campaign
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[#E8DCC9] pb-1">
        <button
          onClick={() => setActiveTab('campaigns')}
          className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-t-lg border-b-2 transition-colors ${
            activeTab === 'campaigns'
              ? 'border-[#C65A28] text-[#C65A28] bg-[#FFFDF8]'
              : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'
          }`}
        >
          <Megaphone className="w-4 h-4" />
          Campaigns & Announcements
        </button>
        <button
          onClick={() => setActiveTab('banners')}
          className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-t-lg border-b-2 transition-colors ${
            activeTab === 'banners'
              ? 'border-[#C65A28] text-[#C65A28] bg-[#FFFDF8]'
              : 'border-transparent text-[#5F5A54] hover:text-[#3A2418]'
          }`}
        >
          <Ticket className="w-4 h-4" />
          Homepage Banners
        </button>
      </div>

      {activeTab === 'banners' ? (
        <AdminBannersManager />
      ) : (
        <div className="space-y-4">
          {loading && campaigns.length === 0 ? (
            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-12 text-center text-[#5F5A54]">
              <Loader2 className="w-6 h-6 animate-spin text-[#C65A28] mx-auto mb-2" />
              Loading marketing campaigns...
            </div>
          ) : campaigns.length === 0 ? (
            <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-12 text-center text-[#8B857D]">
              <Megaphone className="w-10 h-10 mx-auto mb-2 opacity-30" />
              No campaigns created yet. Click &ldquo;New Campaign&rdquo; to launch a storefront promotion.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {campaigns.map((c) => {
                const isLive = c.is_active !== false && !c.is_archived;
                const statusLabel = c.is_archived ? 'archived' : isLive ? 'active' : 'paused';
                return (
                <div
                  key={c.id}
                  className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] p-5 shadow-sm flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2.5">
                    {c.image_url && (
                      <div className="w-full h-24 rounded-xl overflow-hidden border border-[#E8DCC9]">
                        <img src={c.image_url} alt={c.title} className="w-full h-full object-cover object-center" />
                      </div>
                    )}
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 text-xs text-[#5F5A54] uppercase font-semibold">
                          <span className="text-[#C65A28]">{c.campaign_type}</span>
                          <span>·</span>
                          <span>Segment: {String(c.target_segment || 'all').replace(/_/g, ' ')}</span>
                        </div>
                        <h3 className="font-bold text-lg text-[#3A2418] mt-0.5">{c.title}</h3>
                      </div>
                      <span
                        className={`text-xs font-bold uppercase ${
                          statusLabel === 'active'
                            ? 'text-emerald-700'
                            : statusLabel === 'paused'
                            ? 'text-amber-700'
                            : 'text-[#8B857D]'
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </div>
                    {(c.description || c.body_text) && (
                      <p className="text-xs text-[#5F5A54] line-clamp-2">{c.description || c.body_text}</p>
                    )}

                    <div className="grid grid-cols-4 gap-2 pt-2 border-t border-[#E8DCC9] text-center tabular-nums">
                      <div>
                        <div className="text-[11px] text-[#8B857D]">Views</div>
                        <div className="text-sm font-bold text-[#3A2418]">{c.impressions_count ?? 0}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#8B857D]">Clicks</div>
                        <div className="text-sm font-bold text-[#3A2418]">{c.clicks_count ?? 0}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#8B857D]">Orders</div>
                        <div className="text-sm font-bold text-[#3A2418]">{c.conversions_count ?? 0}</div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#8B857D]">Revenue</div>
                        <div className="text-sm font-bold text-[#C65A28]">
                          KSh {Math.round(Number(c.attributed_revenue || 0)).toLocaleString()}
                        </div>
                      </div>
                    </div>
                  </div>

                  {canEdit && (
                    <div className="flex items-center justify-between pt-3 border-t border-[#E8DCC9] text-xs">
                      <span className="text-[#8B857D] tabular-nums">
                        {c.ends_at ? `Ends ${new Date(c.ends_at).toLocaleDateString()}` : 'No expiry'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {!isLive ? (
                          <button
                            onClick={() => void handleQuickStatus(c, 'active')}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold"
                          >
                            <Play className="w-3.5 h-3.5 inline mr-1" /> Activate
                          </button>
                        ) : (
                          <button
                            onClick={() => void handleQuickStatus(c, 'paused')}
                            className="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 font-semibold"
                          >
                            <Pause className="w-3.5 h-3.5 inline mr-1" /> Pause
                          </button>
                        )}
                        <button
                          onClick={() => openEdit(c)}
                          className="p-1.5 rounded-lg border border-[#E8DCC9] text-[#3A2418] hover:border-[#C65A28]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => void handleQuickStatus(c, 'archived')}
                          className="p-1.5 rounded-lg border border-[#E8DCC9] text-[#5F5A54]"
                          title="Archive"
                        >
                          <Archive className="w-3.5 h-3.5" />
                        </button>
                        {can('marketing', 'delete') && (
                          <button
                            onClick={() => void handleDelete(c)}
                            className="p-1.5 rounded-lg border border-red-200 text-[#B94A48] hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-50 bg-[#3A2418]/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmit}
            className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-xl max-w-2xl w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-[#E8DCC9] pb-3">
              <h2 className="text-lg font-bold text-[#3A2418]">
                {editing ? 'Edit Marketing Campaign' : 'Create Marketing Campaign'}
              </h2>
              <button type="button" onClick={() => setShowModal(false)} className="p-1 text-[#5F5A54]">
                <X className="w-5 h-5" />
              </button>
            </div>
            <BannerLivePreview
              placement={
                form.campaign_type === 'announcement'
                  ? 'announcement_bar'
                  : form.campaign_type === 'popup'
                    ? 'popup'
                    : 'promotional_banner'
              }
              preset={
                form.campaign_type === 'announcement'
                  ? 'announcement_bar'
                  : form.campaign_type === 'popup'
                    ? 'sidebar_square'
                    : 'in_content'
              }
              title={form.title}
              subtitle={form.description}
              badge={form.badge_text}
              buttonText={form.cta_text}
              desktopImageUrl={form.image_url}
              statusNote="Not live on homepage until you save or launch."
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#5F5A54] mb-1">Campaign Title *</label>
                <input
                  required
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Type</label>
                <select
                  value={form.campaign_type}
                  onChange={(e) => setForm({ ...form, campaign_type: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                >
                  <option value="banner">Campaign Banner (Mid-Page)</option>
                  <option value="flyer">Promotional Flyer (Mid-Page)</option>
                  <option value="announcement">Announcement Strip (Top)</option>
                  <option value="popup">Storefront Popup</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Audience Segment</label>
                <select
                  value={form.target_segment}
                  onChange={(e) => setForm({ ...form, target_segment: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                >
                  <option value="all">All Customers</option>
                  <option value="new_buyers">First-Time Buyers</option>
                  <option value="returning_buyers">Returning Customers</option>
                  <option value="wholesale">Wholesale Buyers</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Badge Text</label>
                <input
                  value={form.badge_text}
                  onChange={(e) => setForm({ ...form, badge_text: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div className="flex items-end pb-1.5">
                <label className="inline-flex items-center gap-2 cursor-pointer text-sm font-medium text-[#3A2418]">
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                    className="rounded border-[#E8DCC9] text-[#C65A28] focus:ring-[#C65A28]"
                  />
                  Active on Storefront
                </label>
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">CTA Button Label</label>
                <input
                  value={form.cta_text}
                  onChange={(e) => setForm({ ...form, cta_text: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">CTA Link</label>
                <input
                  value={form.cta_link}
                  onChange={(e) => setForm({ ...form, cta_link: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">Start Schedule</label>
                <input
                  type="datetime-local"
                  value={form.starts_at}
                  onChange={(e) => setForm({ ...form, starts_at: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-[#5F5A54] mb-1">End Schedule</label>
                <input
                  type="datetime-local"
                  value={form.ends_at}
                  onChange={(e) => setForm({ ...form, ends_at: e.target.value })}
                  className="w-full px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label className="block font-medium text-[#5F5A54]">Banner / Flyer Image URL</label>
                  <span className="text-[11px] font-medium text-[#C65A28]">
                    {form.campaign_type === 'announcement'
                      ? 'Top Bar: 1920×80–120 px (Desktop) · 375×60–100 px (Mobile)'
                      : form.campaign_type === 'popup'
                        ? 'Square Ad: 300×250 or 336×280 px (~6:5)'
                        : 'In-Content: 1200×400 px (Desktop, 3:1) · 600×400 px (Mobile)'}
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    value={form.image_url}
                    onChange={(e) => setForm({ ...form, image_url: e.target.value })}
                    className="flex-1 px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg"
                  />
                  <label className="px-3 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1">
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    Upload
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => void handleImageUpload(e.target.files?.[0] || null)}
                    />
                  </label>
                </div>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#5F5A54] mb-1">Promotional Message / Subtitle</label>
                <textarea
                  rows={2}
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
                {saving ? 'Saving...' : editing ? 'Save Campaign' : 'Launch Campaign'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
