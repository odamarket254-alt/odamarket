import React, { useState, useEffect, useCallback } from 'react';
import {
  Settings,
  Palette,
  Phone,
  ShoppingBag,
  Truck,
  CreditCard,
  Bell,
  Mail,
  Shield,
  Save,
  Upload,
  Loader2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { notify as toast } from '../../lib/notify';
import { supabase } from '../../lib/supabase';
import { adminApi } from '../../lib/adminApi';
import { useAdminPermissions } from '../../hooks/useAdminPermissions';

type SettingsSectionKey =
  | 'general'
  | 'branding'
  | 'contact'
  | 'orders'
  | 'delivery'
  | 'payments'
  | 'notifications'
  | 'email'
  | 'security';

const SECTIONS: Array<{ id: SettingsSectionKey; label: string; icon: any; description: string }> = [
  { id: 'general', label: 'General & Commission', icon: Settings, description: 'Marketplace name, currency, timezone & platform commission' },
  { id: 'branding', label: 'Branding & Logo', icon: Palette, description: 'Store logo, favicon & color identity' },
  { id: 'contact', label: 'Store Contact Info', icon: Phone, description: 'Support email, phone, WhatsApp & physical hub address' },
  { id: 'orders', label: 'Order Rules', icon: ShoppingBag, description: 'Minimum order amount, cancellation window & collection rules' },
  { id: 'delivery', label: 'Delivery Settings', icon: Truck, description: 'Standard, Express, Pickup fees & free delivery threshold' },
  { id: 'payments', label: 'Payment Configuration', icon: CreditCard, description: 'Gateway status & checkout timeout controls (secrets stay server-side)' },
  { id: 'notifications', label: 'Notifications', icon: Bell, description: 'Alert channels, low-stock threshold & staff notifications' },
  { id: 'email', label: 'Email Settings', icon: Mail, description: 'Sender identity & transactional confirmation toggles' },
  { id: 'security', label: 'Security Settings', icon: Shield, description: '2FA enforcement, session timeout & retention rules' },
];

export default function AdminSettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { can } = useAdminPermissions();
  const initialTab = (searchParams.get('tab') as SettingsSectionKey) || 'general';
  const [activeTab, setActiveTab] = useState<SettingsSectionKey>(
    SECTIONS.some((s) => s.id === initialTab) ? initialTab : 'general'
  );
  const [settings, setSettings] = useState<Record<string, any>>({});
  const [integrations, setIntegrations] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);

  const canEdit = can('settings', 'edit');

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.get('/settings');
      setSettings(res?.settings || {});
      setIntegrations(res?.integrations || {});
    } catch (err: any) {
      toast.error(err?.message || 'Unable to load marketplace settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  useEffect(() => {
    const channel = supabase
      .channel('admin_settings_realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'store_settings' }, () => {
        void fetchSettings();
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchSettings]);

  useEffect(() => {
    const paramTab = searchParams.get('tab');
    if (paramTab && SECTIONS.some((s) => s.id === paramTab)) {
      setActiveTab(paramTab as SettingsSectionKey);
    } else if (paramTab === 'profile') {
      setActiveTab('contact');
    }
  }, [searchParams]);

  const handleSelectTab = (tab: SettingsSectionKey) => {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  const currentSection = settings[activeTab] || {};

  const updateField = (field: string, value: any) => {
    setSettings((prev) => ({
      ...prev,
      [activeTab]: {
        ...(prev[activeTab] || {}),
        [field]: value,
      },
    }));
  };

  const handleSave = async () => {
    if (!canEdit) {
      toast.error('You do not have permission to edit marketplace settings.');
      return;
    }

    if (activeTab === 'general') {
      const comm = Number(currentSection.default_commission_rate);
      if (!Number.isFinite(comm) || comm < 0 || comm > 100) {
        toast.error('Commission rate must be between 0% and 100%.');
        return;
      }
      if (!String(currentSection.marketplace_name || '').trim()) {
        toast.error('Marketplace name is required.');
        return;
      }
    }

    if (activeTab === 'delivery') {
      if (Number(currentSection.express_fee) < 0 || Number(currentSection.standard_fee) < 0) {
        toast.error('Delivery fees cannot be negative.');
        return;
      }
    }

    setSaving(true);
    try {
      const res = await adminApi.patch(`/settings/${activeTab}`, { config: currentSection });
      setSettings((prev) => ({ ...prev, [activeTab]: res?.config || currentSection }));
      toast.success(`${SECTIONS.find((s) => s.id === activeTab)?.label} saved and synced.`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogoUpload = async (file: File | null, targetField: 'logo_url' | 'favicon_url') => {
    if (!file) return;
    setUploadingLogo(true);
    try {
      const ext = file.name.split('.').pop() || 'png';
      const path = `branding/${targetField}-${Date.now()}.${ext}`;
      const { error } = await supabase.storage.from('products').upload(path, file, {
        upsert: true,
        contentType: file.type,
      });
      if (error) throw error;
      const { data: urlData } = supabase.storage.from('products').getPublicUrl(path);
      if (urlData?.publicUrl) {
        updateField(targetField, urlData.publicUrl);
        toast.success('Uploaded image URL ready — click Save Changes to apply.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to upload branding image.');
    } finally {
      setUploadingLogo(false);
    }
  };

  const activeMeta = SECTIONS.find((s) => s.id === activeTab)!;

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-10">
      <div className="flex flex-col md:flex-row justify-between md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#3A2418] tracking-tight">Marketplace Settings</h1>
          <p className="text-sm text-[#5F5A54] mt-1">
            Persistent configuration synchronized across admin sessions and storefront checkout.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
        {/* Navigation */}
        <div className="md:col-span-3 space-y-1 bg-[#FFFDF8] p-2.5 rounded-2xl border border-[#E8DCC9] h-fit">
          {SECTIONS.map((section) => {
            const isActive = activeTab === section.id;
            return (
              <button
                key={section.id}
                onClick={() => handleSelectTab(section.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all text-sm font-medium text-left ${
                  isActive
                    ? 'bg-[#C65A28]/10 text-[#C65A28] font-semibold'
                    : 'text-[#5F5A54] hover:bg-[#FAF5EC] hover:text-[#3A2418]'
                }`}
              >
                <section.icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#C65A28]' : 'text-[#8B857D]'}`} />
                <span className="truncate">{section.label}</span>
              </button>
            );
          })}
        </div>

        {/* Form Area */}
        <div className="md:col-span-9">
          <div className="bg-[#FFFDF8] rounded-2xl border border-[#E8DCC9] shadow-sm overflow-hidden">
            <div className="p-6 border-b border-[#E8DCC9] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#3A2418]">{activeMeta.label}</h2>
                <p className="text-sm text-[#5F5A54] mt-0.5">{activeMeta.description}</p>
              </div>
              <button
                onClick={() => void handleSave()}
                disabled={saving || loading || !canEdit}
                className="flex items-center gap-2 px-5 py-2 bg-[#C65A28] hover:bg-[#B24E20] disabled:opacity-50 text-white rounded-lg font-medium shadow-sm transition-colors text-sm whitespace-nowrap shrink-0"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Save Changes
              </button>
            </div>

            {loading ? (
              <div className="p-12 flex flex-col items-center justify-center text-[#5F5A54]">
                <Loader2 className="w-6 h-6 animate-spin text-[#C65A28] mb-2" />
                Loading section configuration...
              </div>
            ) : (
              <div className="p-6 space-y-5 max-w-3xl">
                {activeTab === 'general' && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Marketplace Name</label>
                        <input
                          type="text"
                          value={currentSection.marketplace_name || ''}
                          onChange={(e) => updateField('marketplace_name', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Tagline</label>
                        <input
                          type="text"
                          value={currentSection.tagline || ''}
                          onChange={(e) => updateField('tagline', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Currency Code</label>
                        <select
                          value={currentSection.currency_code || 'KES'}
                          onChange={(e) => {
                            updateField('currency_code', e.target.value);
                            updateField('currency_symbol', e.target.value === 'KES' ? 'KSh' : '$');
                          }}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                        >
                          <option value="KES">Kenyan Shilling (KSh / KES)</option>
                          <option value="USD">US Dollar (USD)</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Timezone</label>
                        <select
                          value={currentSection.timezone || 'Africa/Nairobi'}
                          onChange={(e) => updateField('timezone', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                        >
                          <option value="Africa/Nairobi">Africa/Nairobi (EAT UTC+3)</option>
                          <option value="UTC">UTC</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">
                          Default Platform Commission (%)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          min="0"
                          max="100"
                          value={currentSection.default_commission_rate ?? 8.5}
                          onChange={(e) => updateField('default_commission_rate', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                    </div>
                    <label className="flex items-center gap-3 p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(currentSection.maintenance_mode)}
                        onChange={(e) => updateField('maintenance_mode', e.target.checked)}
                        className="rounded border-[#E8DCC9] text-[#C65A28]"
                      />
                      <div>
                        <p className="text-sm font-semibold text-[#3A2418]">Maintenance Mode</p>
                        <p className="text-xs text-[#5F5A54]">Display maintenance notice across storefront channels.</p>
                      </div>
                    </label>
                  </>
                )}

                {activeTab === 'branding' && (
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">Store Logo URL</label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={currentSection.logo_url || ''}
                          onChange={(e) => updateField('logo_url', e.target.value)}
                          placeholder="https://..."
                          className="flex-1 px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                        />
                        <label className="flex items-center gap-1.5 px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-xs font-semibold text-[#3A2418] hover:border-[#C65A28] cursor-pointer whitespace-nowrap">
                          {uploadingLogo ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                          Upload
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => void handleLogoUpload(e.target.files?.[0] || null, 'logo_url')}
                          />
                        </label>
                      </div>
                      {currentSection.logo_url && (
                        <img
                          src={currentSection.logo_url}
                          alt="Logo preview"
                          className="mt-3 h-12 object-contain p-2 rounded-lg border border-[#E8DCC9] bg-white"
                        />
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Primary Color</label>
                        <input
                          type="text"
                          value={currentSection.primary_color || '#C65A28'}
                          onChange={(e) => updateField('primary_color', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm font-mono text-[#3A2418]"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Canvas Color</label>
                        <input
                          type="text"
                          value={currentSection.secondary_color || '#FAF5EC'}
                          onChange={(e) => updateField('secondary_color', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm font-mono text-[#3A2418]"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Ink / Accent</label>
                        <input
                          type="text"
                          value={currentSection.accent_color || '#3A2418'}
                          onChange={(e) => updateField('accent_color', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm font-mono text-[#3A2418]"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">Email Header Title</label>
                      <input
                        type="text"
                        value={currentSection.email_header_text || ''}
                        onChange={(e) => updateField('email_header_text', e.target.value)}
                        className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                      />
                    </div>
                  </div>
                )}

                {activeTab === 'contact' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">Support Email</label>
                      <input
                        type="email"
                        value={currentSection.support_email || ''}
                        onChange={(e) => updateField('support_email', e.target.value)}
                        className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">Support Phone</label>
                      <input
                        type="text"
                        value={currentSection.support_phone || ''}
                        onChange={(e) => updateField('support_phone', e.target.value)}
                        className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">WhatsApp Number</label>
                      <input
                        type="text"
                        value={currentSection.whatsapp_number || ''}
                        onChange={(e) => updateField('whatsapp_number', e.target.value)}
                        className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">City</label>
                      <input
                        type="text"
                        value={currentSection.city || ''}
                        onChange={(e) => updateField('city', e.target.value)}
                        className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">Physical Store / Hub Address</label>
                      <input
                        type="text"
                        value={currentSection.physical_address || ''}
                        onChange={(e) => updateField('physical_address', e.target.value)}
                        className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                      />
                    </div>
                  </div>
                )}

                {activeTab === 'orders' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Minimum Order Amount (KSh)</label>
                        <input
                          type="number"
                          min="1"
                          value={currentSection.min_order_amount ?? 1}
                          onChange={(e) => updateField('min_order_amount', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Auto-Cancel Unpaid Orders (Hours)</label>
                        <input
                          type="number"
                          min="1"
                          value={currentSection.auto_cancel_unpaid_hours ?? 24}
                          onChange={(e) => updateField('auto_cancel_unpaid_hours', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                    </div>
                    {[
                      { key: 'require_pickup_verification', title: 'Require Pickup Verification Code', desc: 'Enforce pickup code check before parcel handover.' },
                      { key: 'enable_third_party_collection', title: 'Enable Authorized Third-Party Collection', desc: 'Allow buyers to authorize representatives via email.' },
                      { key: 'allow_guest_browsing', title: 'Allow Public Storefront Browsing', desc: 'Visitors can browse products before signing in to purchase.' },
                    ].map((opt) => (
                      <label key={opt.key} className="flex items-center gap-3 p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(currentSection[opt.key])}
                          onChange={(e) => updateField(opt.key, e.target.checked)}
                          className="rounded border-[#E8DCC9] text-[#C65A28]"
                        />
                        <div>
                          <p className="text-sm font-semibold text-[#3A2418]">{opt.title}</p>
                          <p className="text-xs text-[#5F5A54]">{opt.desc}</p>
                        </div>
                      </label>
                    ))}
                  </div>
                )}

                {activeTab === 'delivery' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Standard Delivery Fee (KSh)</label>
                        <input
                          type="number"
                          min="0"
                          value={currentSection.standard_fee ?? 0}
                          onChange={(e) => updateField('standard_fee', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Express Delivery Fee (KSh)</label>
                        <input
                          type="number"
                          min="0"
                          value={currentSection.express_fee ?? 250}
                          onChange={(e) => updateField('express_fee', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Hub Pickup Fee (KSh)</label>
                        <input
                          type="number"
                          min="0"
                          value={currentSection.pickup_fee ?? 0}
                          onChange={(e) => updateField('pickup_fee', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Free Standard Delivery Threshold (KSh)</label>
                        <input
                          type="number"
                          min="0"
                          value={currentSection.free_delivery_threshold ?? 5000}
                          onChange={(e) => updateField('free_delivery_threshold', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {[
                        { key: 'enable_standard', label: 'Enable Standard Delivery' },
                        { key: 'enable_express', label: 'Enable Express Delivery' },
                        { key: 'enable_pickup', label: 'Enable Pickup Hubs' },
                      ].map((t) => (
                        <label key={t.key} className="flex items-center gap-2.5 p-3 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] text-sm font-medium text-[#3A2418] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(currentSection[t.key])}
                            onChange={(e) => updateField(t.key, e.target.checked)}
                            className="rounded text-[#C65A28]"
                          />
                          {t.label}
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {activeTab === 'payments' && (
                  <div className="space-y-4">
                    <div className="p-4 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] space-y-2">
                      <p className="text-xs font-semibold uppercase text-[#5F5A54]">Server Integration Status</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                        <div className="flex items-center gap-2">
                          {integrations.payheroConfigured ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                          ) : (
                            <AlertCircle className="w-4 h-4 text-amber-600" />
                          )}
                          <span className="font-medium text-[#3A2418]">
                            PayHero M-Pesa STK Push: {integrations.payheroConfigured ? 'Configured (Env)' : 'Missing Env Vars'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          {integrations.resendConfigured ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                          ) : (
                            <AlertCircle className="w-4 h-4 text-amber-600" />
                          )}
                          <span className="font-medium text-[#3A2418]">
                            Resend Email Gateway: {integrations.resendConfigured ? 'Configured (Env)' : 'Missing Env Vars'}
                          </span>
                        </div>
                      </div>
                      <p className="text-xs text-[#8B857D]">
                        API credentials & service-role secrets remain exclusively inside server environment variables.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">STK Payment Timeout (Seconds)</label>
                        <input
                          type="number"
                          min="30"
                          max="600"
                          value={currentSection.payment_timeout_seconds ?? 120}
                          onChange={(e) => updateField('payment_timeout_seconds', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                    </div>
                    {[
                      { key: 'mpesa_enabled', label: 'Enable M-Pesa Checkout' },
                      { key: 'payhero_enabled', label: 'Enable PayHero STK Gateway Verification' },
                      { key: 'allow_manual_confirmation', label: 'Allow Admin Manual Re-verification Button' },
                    ].map((opt) => (
                      <label key={opt.key} className="flex items-center gap-3 p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] cursor-pointer text-sm font-medium text-[#3A2418]">
                        <input
                          type="checkbox"
                          checked={Boolean(currentSection[opt.key])}
                          onChange={(e) => updateField(opt.key, e.target.checked)}
                          className="rounded text-[#C65A28]"
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                )}

                {activeTab === 'notifications' && (
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-[#5F5A54] mb-1">Low Stock Alert Threshold (Units)</label>
                      <input
                        type="number"
                        min="1"
                        value={currentSection.low_stock_alert_threshold ?? 10}
                        onChange={(e) => updateField('low_stock_alert_threshold', Number(e.target.value))}
                        className="w-full max-w-xs px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                      />
                    </div>
                    {[
                      { key: 'notify_admin_new_order', label: 'Notify Admins on Verified Paid Orders' },
                      { key: 'notify_admin_refund_request', label: 'Notify Admins on Refund Requests' },
                      { key: 'notify_admin_low_stock', label: 'Trigger Low Stock Alerts' },
                      { key: 'sms_alerts_enabled', label: 'Enable SMS Dispatch Notifications' },
                    ].map((opt) => (
                      <label key={opt.key} className="flex items-center gap-3 p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] cursor-pointer text-sm font-medium text-[#3A2418]">
                        <input
                          type="checkbox"
                          checked={Boolean(currentSection[opt.key])}
                          onChange={(e) => updateField(opt.key, e.target.checked)}
                          className="rounded text-[#C65A28]"
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                )}

                {activeTab === 'email' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Sender Display Name</label>
                        <input
                          type="text"
                          value={currentSection.sender_name || ''}
                          onChange={(e) => updateField('sender_name', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Sender Address</label>
                        <input
                          type="email"
                          value={currentSection.sender_email || ''}
                          onChange={(e) => updateField('sender_email', e.target.value)}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418]"
                        />
                      </div>
                    </div>
                    {[
                      { key: 'send_order_confirmation', label: 'Send Buyer Order Confirmation Emails' },
                      { key: 'send_payment_failed', label: 'Send Payment Retry / Failure Alerts' },
                      { key: 'send_third_party_authorization', label: 'Send Authorized Representative Approval Emails' },
                    ].map((opt) => (
                      <label key={opt.key} className="flex items-center gap-3 p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] cursor-pointer text-sm font-medium text-[#3A2418]">
                        <input
                          type="checkbox"
                          checked={Boolean(currentSection[opt.key])}
                          onChange={(e) => updateField(opt.key, e.target.checked)}
                          className="rounded text-[#C65A28]"
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                )}

                {activeTab === 'security' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Session Timeout (Minutes)</label>
                        <input
                          type="number"
                          min="15"
                          max="1440"
                          value={currentSection.session_timeout_minutes ?? 480}
                          onChange={(e) => updateField('session_timeout_minutes', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-[#5F5A54] mb-1">Audit Log Retention (Days)</label>
                        <input
                          type="number"
                          min="30"
                          max="3650"
                          value={currentSection.audit_retention_days ?? 365}
                          onChange={(e) => updateField('audit_retention_days', Number(e.target.value))}
                          className="w-full px-3.5 py-2 bg-[#FAF5EC] border border-[#E8DCC9] rounded-lg text-sm text-[#3A2418] tabular-nums"
                        />
                      </div>
                    </div>
                    {[
                      { key: 'require_2fa_staff', label: 'Require 6-Digit Email OTP Verification on Staff Login' },
                      { key: 'prevent_self_role_escalation', label: 'Block Self-Role Escalation & Peer Super Admin Modifications' },
                    ].map((opt) => (
                      <label key={opt.key} className="flex items-center gap-3 p-3.5 rounded-xl bg-[#FAF5EC] border border-[#E8DCC9] cursor-pointer text-sm font-medium text-[#3A2418]">
                        <input
                          type="checkbox"
                          checked={Boolean(currentSection[opt.key])}
                          onChange={(e) => updateField(opt.key, e.target.checked)}
                          className="rounded text-[#C65A28]"
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
