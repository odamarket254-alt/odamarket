import express from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  ADMIN_STAFF_ROLES,
  DEFAULT_ROLE_DEFINITIONS,
  RBAC_MODULES,
  PermissionAction,
  RbacModule,
  StaffUserContext,
  assertCanModifyStaffTarget,
  getDefaultPermissionsForRole,
  hasModulePermission,
  isStaffRole,
  resolveStaffUserContext
} from './adminRbacService.js';
import { extractRequestAuditMeta, recordAdminAuditLog } from './adminAuditService.js';
import {
  DEFAULT_DELIVERY_SETTINGS,
  getActiveFlashSalesMap,
  getCommissionRate,
  getDeliverySettings,
  validateCouponForOrder
} from './promotionsService.js';
import { CUSTOMER_MESSAGES } from '../src/lib/errorMapper.js';
import { sendSafeApiError } from './apiErrorHandler.js';

const router = express.Router();

function getSupabaseAdmin(): SupabaseClient | null {
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  if (!url || !key) return null;
  return createClient(url, key);
}

const DEFAULT_SETTINGS_MAP: Record<string, { config: Record<string, any>; is_public: boolean }> = {
  general: {
    is_public: true,
    config: {
      store_name: 'ODA Market',
      tagline: 'Fresh Groceries & Marketplace Essentials Delivered Fast',
      currency: 'KES',
      currency_symbol: 'KSh',
      timezone: 'Africa/Nairobi',
      maintenance_mode: false,
      default_commission_rate: 8.5,
      vat_rate: 16,
      prices_include_vat: true
    }
  },
  branding: {
    is_public: true,
    config: {
      logo_url: '',
      favicon_url: '',
      primary_color: '#C65A28',
      accent_color: '#3A2418',
      hero_badge_text: 'WELCOME TO ODA'
    }
  },
  contact: {
    is_public: true,
    config: {
      support_email: 'info@odamarket.co.ke',
      sales_email: 'odamarket254@gmail.com',
      phone: '+254 792 867386',
      whatsapp: '+254 792 867386',
      address: 'Kimathi Street, Nairobi',
      city: 'Nairobi',
      country: 'Kenya',
      business_hours: 'Mon-Sat 8:00 AM - 8:00 PM'
    }
  },
  orders: {
    is_public: true,
    config: {
      order_prefix: 'ODA-',
      min_order_amount: 0,
      auto_cancel_unpaid_minutes: 180,
      enable_coupons: true,
      enable_flash_sales: true,
      require_pickup_verification: true,
      allow_guest_catalog: true
    }
  },
  delivery: {
    is_public: true,
    config: { ...DEFAULT_DELIVERY_SETTINGS }
  },
  payments: {
    is_public: false,
    config: {
      mpesa_payhero_enabled: true,
      mpesa_payhero_mode: 'live',
      cash_on_pickup_enabled: false,
      currency: 'KES',
      require_server_verification: true
    }
  },
  notifications: {
    is_public: false,
    config: {
      notify_admin_new_paid_order: true,
      notify_buyer_confirmation: true,
      notify_buyer_status_updates: true,
      low_stock_threshold_default: 10,
      enable_sms_alerts: true
    }
  },
  email: {
    is_public: false,
    config: {
      sender_name: 'ODA Market',
      sender_email: 'team@odamarket.co.ke',
      reply_to: 'info@odamarket.co.ke',
      send_welcome_email: true,
      send_receipt_pdf: true,
      send_abandoned_reminder: true
    }
  },
  security: {
    is_public: false,
    config: {
      require_login_otp: true,
      max_login_attempts: 5,
      session_timeout_minutes: 480,
      require_third_party_buyer_email_auth: true,
      audit_retention_days: 365,
      ip_rate_limit_per_15m: 600
    }
  }
};

function sanitizeSettingsInput(raw: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw || {})) {
    const lk = k.toLowerCase();
    // Never accept or persist raw secret keys into store_settings
    if (
      lk.includes('secret') ||
      lk.includes('password') ||
      lk.includes('service_role') ||
      lk.includes('private_key') ||
      lk === 'api_key' ||
      lk === 'resend_api_key' ||
      lk === 'payhero_api_key' ||
      lk === 'payhero_api_secret'
    ) {
      continue;
    }
    out[k] = v;
  }
  return out;
}

function getIntegrationStatusSummary() {
  const clean = (v?: string) => (v || '').trim().replace(/^["']|["']$/g, '');
  return {
    payheroConfigured: Boolean(clean(process.env.PAYHERO_API_USERNAME) && clean(process.env.PAYHERO_API_PASSWORD)),
    payheroChannelConfigured: Boolean(clean(process.env.PAYHERO_CHANNEL_ID)),
    resendConfigured: Boolean(clean(process.env.RESEND_API_KEY)),
    supabaseServiceConfigured: Boolean(clean(process.env.SUPABASE_SERVICE_ROLE_KEY)),
    gcsConfigured: Boolean(clean(process.env.GOOGLE_CLOUD_BUCKET_NAME) && clean(process.env.GOOGLE_CLOUD_PROJECT_ID))
  };
}

function requireStaff(module?: RbacModule | string, action: PermissionAction = 'view') {
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        errorCode: 'SESSION_EXPIRED',
        error: CUSTOMER_MESSAGES.sessionExpired
      });
    }

    const token = authHeader.slice(7).trim();
    const supabase = getSupabaseAdmin();
    if (!supabase) {
      return sendSafeApiError(res, new Error('Supabase configuration missing'), {
        operation: 'admin',
        httpStatus: 500
      });
    }

    try {
      const {
        data: { user },
        error: authErr
      } = await supabase.auth.getUser(token);
      if (authErr || !user) {
        return res.status(401).json({
          success: false,
          errorCode: 'SESSION_EXPIRED',
          error: CUSTOMER_MESSAGES.sessionExpired
        });
      }

      if (user.app_metadata?.is_deleted || user.user_metadata?.is_deleted) {
        return res.status(403).json({
          success: false,
          errorCode: 'ACCOUNT_DEACTIVATED',
          error: 'Your account is deactivated. Contact support.'
        });
      }

      const staffCtx = await resolveStaffUserContext(supabase, user.id, user.email || '');
      if (!staffCtx || !isStaffRole(staffCtx.role)) {
        return res.status(403).json({
          success: false,
          errorCode: 'FORBIDDEN',
          error: CUSTOMER_MESSAGES.unauthorized
        });
      }

      if (staffCtx.isDeleted || staffCtx.status !== 'active') {
        return res.status(403).json({
          success: false,
          errorCode: 'ACCOUNT_SUSPENDED',
          error:
            staffCtx.status === 'suspended'
              ? 'Your staff account is currently suspended.'
              : 'Your staff account is inactive.'
        });
      }

      if (module && !hasModulePermission(staffCtx, module, action)) {
        const meta = extractRequestAuditMeta(req);
        void recordAdminAuditLog(supabase, {
          actor: {
            userId: staffCtx.userId,
            email: staffCtx.email,
            name: staffCtx.name,
            role: staffCtx.role
          },
          action: `${module}.access_denied`,
          module: String(module),
          entityType: 'rbac_guard',
          entityId: req.originalUrl,
          entityLabel: `${action} on ${module}`,
          status: 'denied',
          metadata: { method: req.method, action },
          ...meta
        });
        return res.status(403).json({
          success: false,
          errorCode: 'PERMISSION_DENIED',
          error: `You do not have "${action}" permission for the ${module} module.`
        });
      }

      (req as any).supabaseAdmin = supabase;
      (req as any).authUser = user;
      (req as any).staffCtx = staffCtx as StaffUserContext;
      next();
    } catch (err: any) {
      return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
    }
  };
}

// =========================================================================
// PUBLIC STOREFRONT ENDPOINTS (No secrets, safe storefront data only)
// =========================================================================

router.get('/public/store-config', async (_req, res) => {
  const supabase = getSupabaseAdmin();
  const base = {
    general: DEFAULT_SETTINGS_MAP.general.config,
    branding: DEFAULT_SETTINGS_MAP.branding.config,
    contact: DEFAULT_SETTINGS_MAP.contact.config,
    orders: DEFAULT_SETTINGS_MAP.orders.config,
    delivery: DEFAULT_SETTINGS_MAP.delivery.config,
    payments: {
      mpesa_payhero_enabled: true,
      cash_on_pickup_enabled: false,
      currency: 'KES'
    }
  };

  if (!supabase) {
    return res.status(200).json({ success: true, config: base });
  }

  try {
    const { data, error } = await supabase
      .from('store_settings')
      .select('section, config, is_public')
      .in('section', ['general', 'branding', 'contact', 'orders', 'delivery', 'payments']);

    if (!error && Array.isArray(data)) {
      for (const row of data) {
        if (row.section === 'payments') {
          base.payments = {
            mpesa_payhero_enabled: Boolean(row.config?.mpesa_payhero_enabled ?? true),
            cash_on_pickup_enabled: Boolean(row.config?.cash_on_pickup_enabled ?? false),
            currency: String(row.config?.currency || 'KES')
          };
        } else if ((base as any)[row.section]) {
          (base as any)[row.section] = {
            ...(base as any)[row.section],
            ...(row.config || {})
          };
        }
      }
    }
  } catch {
    // Serve safe defaults if table isn't migrated yet
  }

  return res.status(200).json({ success: true, config: base });
});

router.get('/public/flash-sales', async (_req, res) => {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return res.status(200).json({ success: true, sales: [], upcomingSales: [], nextTransitionAt: null, items: [] });
  }
  const result = await getActiveFlashSalesMap(supabase);
  return res.status(200).json({
    success: true,
    serverNow: new Date().toISOString(),
    nextTransitionAt: result.nextTransitionAt,
    upcomingSales: result.upcomingSales,
    sales: result.sales.map((s) => ({
      id: s.id,
      title: s.title,
      description: s.description,
      badge_text: s.badge_text,
      starts_at: s.starts_at || s.start_time,
      ends_at: s.ends_at || s.end_time
    })),
    items: result.items
  });
});

router.get('/public/products/:id/information', async (req, res) => {
  const supabase = getSupabaseAdmin();
  const id = String(req.params.id || '').trim();
  if (!supabase || !id) {
    return res.status(200).json({ success: true, information: '' });
  }

  const sectionKey = `product_info:${id}`;
  try {
    const { data, error } = await supabase
      .from('store_settings')
      .select('config')
      .eq('section', sectionKey)
      .maybeSingle();

    if (!error) {
      return res.status(200).json({
        success: true,
        information: typeof data?.config?.text === 'string' ? data.config.text : ''
      });
    }

    if (error.code === '42P01' || error.code === 'PGRST205') {
      const { data: fallbackRow, error: fallbackErr } = await supabase
        .from('settings')
        .select('value')
        .eq('key', sectionKey)
        .maybeSingle();

      if (!fallbackErr) {
        return res.status(200).json({
          success: true,
          information: typeof fallbackRow?.value?.text === 'string' ? fallbackRow.value.text : ''
        });
      }
    }
  } catch {
    // Return empty information gracefully if storage lookup fails
  }

  return res.status(200).json({ success: true, information: '' });
});

router.patch('/products/:id/information', requireStaff('products', 'edit'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const staff = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();

  if (!id) {
    return res.status(400).json({ success: false, error: 'Product ID is required.' });
  }

  const information = String(req.body?.information ?? '').trim();
  const sectionKey = `product_info:${id}`;

  try {
    const { error } = await supabase
      .from('store_settings')
      .upsert(
        {
          section: sectionKey,
          config: { text: information },
          is_public: true,
          updated_by: staff.userId,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'section' }
      );

    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        const { error: fallbackErr } = await supabase
          .from('settings')
          .upsert(
            {
              key: sectionKey,
              value: { text: information },
              description: 'Admin-authored product information',
              updated_by: staff.userId,
              updated_at: new Date().toISOString()
            },
            { onConflict: 'key' }
          );
        if (fallbackErr) throw fallbackErr;
      } else {
        throw error;
      }
    }

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: staff.userId, email: staff.email, name: staff.name, role: staff.role },
      action: 'product.information_updated',
      module: 'products',
      entityType: 'products',
      entityId: id,
      entityLabel: `Product Information (${id})`,
      newValues: { information },
      ...meta
    });

    return res.status(200).json({ success: true, information });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/public/campaigns', async (_req, res) => {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return res.status(200).json({ success: true, campaigns: [] });
  }
  try {
    const nowIso = new Date().toISOString();
    const { data, error } = await supabase
      .from('marketing_campaigns')
      .select('id, title, description, campaign_type, target_segment, cta_text, cta_link, image_url, badge_text, starts_at, ends_at')
      .eq('is_active', true)
      .eq('is_archived', false)
      .order('created_at', { ascending: false });

    if (error) {
      return res.status(200).json({ success: true, campaigns: [] });
    }

    const activeNow = (data || []).filter((c: any) => {
      if (c.starts_at && c.starts_at > nowIso) return false;
      if (c.ends_at && c.ends_at < nowIso) return false;
      return true;
    });

    return res.status(200).json({ success: true, campaigns: activeNow });
  } catch {
    return res.status(200).json({ success: true, campaigns: [] });
  }
});

router.post('/public/campaigns/:id/track', async (req, res) => {
  const supabase = getSupabaseAdmin();
  const id = String(req.params.id || '').trim();
  const eventType = req.body?.event === 'impression' ? 'impression' : 'click';
  if (!supabase || !id) {
    return res.status(200).json({ success: true });
  }
  try {
    const { data: camp } = await supabase
      .from('marketing_campaigns')
      .select('id, impressions_count, clicks_count')
      .eq('id', id)
      .maybeSingle();
    if (camp) {
      const patch =
        eventType === 'impression'
          ? { impressions_count: Number(camp.impressions_count || 0) + 1 }
          : { clicks_count: Number(camp.clicks_count || 0) + 1 };
      await supabase.from('marketing_campaigns').update(patch).eq('id', id);
    }
  } catch {
    // Non-fatal
  }
  return res.status(200).json({ success: true });
});

router.post('/public/validate-coupon', async (req, res) => {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return res.status(503).json({ success: false, error: 'Service unavailable' });
  }

  try {
    const { code, subtotal, deliveryMethod, hasWholesaleItems } = req.body || {};
    let userId: string | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const { data } = await supabase.auth.getUser(token);
      userId = data?.user?.id || null;
    }

    const deliveryCfg = await getDeliverySettings(supabase);
    const numSub = Math.max(0, Number(subtotal || 0));
    const method = deliveryMethod === 'express' || deliveryMethod === 'pickup' ? deliveryMethod : 'standard';
    let baseFee =
      method === 'express'
        ? deliveryCfg.express_fee
        : method === 'pickup'
        ? deliveryCfg.pickup_fee
        : deliveryCfg.standard_fee;

    if (method === 'standard' && deliveryCfg.free_delivery_threshold > 0 && numSub >= deliveryCfg.free_delivery_threshold) {
      baseFee = 0;
    }

    const result = await validateCouponForOrder(supabase, {
      code: String(code || ''),
      subtotal: numSub,
      deliveryFee: baseFee,
      userId,
      hasWholesaleItems: Boolean(hasWholesaleItems)
    });

    if (!result.valid) {
      return res.status(400).json({
        success: false,
        error: result.error || 'Invalid coupon code.',
        errorCode: result.errorCode
      });
    }

    return res.status(200).json({
      success: true,
      coupon: {
        id: result.coupon.id,
        code: result.coupon.code,
        discount_type: result.coupon.discount_type,
        discount_value: Number(result.coupon.discount_value),
        description: result.coupon.description || ''
      },
      discountAmount: result.discountAmount,
      freeShipping: result.freeShipping,
      effectiveDeliveryFee: result.freeShipping ? 0 : baseFee
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'general', httpStatus: 500 });
  }
});

// =========================================================================
// AUTHENTICATED ADMIN SESSION & AUDIT LOGS
// =========================================================================

router.get('/staff/me', requireStaff(), async (req, res) => {
  const ctx = (req as any).staffCtx as StaffUserContext;
  return res.status(200).json({
    success: true,
    profile: {
      userId: ctx.userId,
      email: ctx.email,
      name: ctx.name,
      role: ctx.role,
      status: ctx.status
    },
    permissions: ctx.permissions,
    modules: RBAC_MODULES
  });
});

router.post('/audit/session-event', async (req, res) => {
  const authHeader = req.headers.authorization;
  const supabase = getSupabaseAdmin();
  if (!authHeader || !authHeader.startsWith('Bearer ') || !supabase) {
    return res.status(200).json({ success: true });
  }
  try {
    const token = authHeader.slice(7).trim();
    const {
      data: { user }
    } = await supabase.auth.getUser(token);
    if (!user) return res.status(200).json({ success: true });

    const staffCtx = await resolveStaffUserContext(supabase, user.id, user.email || '');
    const eventType = req.body?.event === 'logout' ? 'auth.logout' : 'auth.login';
    const meta = extractRequestAuditMeta(req);

    if (eventType === 'auth.login') {
      try {
        await supabase
          .from('profiles')
          .update({ last_login_at: new Date().toISOString() } as any)
          .eq('id', user.id);
      } catch {
        // Ignore if column not yet present
      }
    }

    await recordAdminAuditLog(supabase, {
      actor: {
        userId: user.id,
        email: staffCtx?.email || user.email || '',
        name: staffCtx?.name || user.email || 'User',
        role: staffCtx?.role || 'customer'
      },
      action: eventType,
      module: 'auth',
      entityType: 'session',
      entityId: user.id,
      entityLabel: staffCtx?.email || user.email || user.id,
      status: 'success',
      metadata: { via: req.body?.via || 'dashboard' },
      ...meta
    });
  } catch {
    // Non-fatal
  }
  return res.status(200).json({ success: true });
});

router.get('/audit-logs', requireStaff('audit', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const {
      search = '',
      module = '',
      action = '',
      status = '',
      actorId = '',
      dateFrom = '',
      dateTo = '',
      limit = '100',
      offset = '0'
    } = req.query as Record<string, string>;

    const lim = Math.min(250, Math.max(10, parseInt(limit || '100', 10) || 100));
    const off = Math.max(0, parseInt(offset || '0', 10) || 0);

    let q = supabase
      .from('admin_audit_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(off, off + lim - 1);

    if (module && module !== 'all') q = q.eq('module', module);
    if (status && status !== 'all') q = q.eq('status', status);
    if (actorId) q = q.eq('actor_user_id', actorId);
    if (action) q = q.ilike('action', `%${action.trim()}%`);
    if (dateFrom) q = q.gte('created_at', new Date(dateFrom).toISOString());
    if (dateTo) {
      const end = new Date(dateTo);
      if (dateTo.length <= 10) end.setHours(23, 59, 59, 999);
      q = q.lte('created_at', end.toISOString());
    }
    if (search && search.trim()) {
      const s = search.trim();
      q = q.or(
        `action.ilike.%${s}%,module.ilike.%${s}%,actor_email.ilike.%${s}%,actor_name.ilike.%${s}%,entity_label.ilike.%${s}%,entity_id.ilike.%${s}%`
      );
    }

    const { data, count, error } = await q;
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        return res.status(200).json({
          success: true,
          logs: [],
          total: 0,
          migrationPending: true
        });
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      logs: data || [],
      total: count ?? (data?.length || 0)
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

// =========================================================================
// STORE SETTINGS MODULE (Persistent, Realtime, Zero Secret Exposure)
// =========================================================================

router.get('/settings', requireStaff('settings', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const sections: Record<string, Record<string, any>> = {};
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS_MAP)) {
    sections[k] = { ...v.config };
  }

  let migrationPending = false;
  try {
    const { data, error } = await supabase.from('store_settings').select('*');
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        migrationPending = true;
      } else {
        throw error;
      }
    } else if (Array.isArray(data)) {
      for (const row of data) {
        sections[row.section] = {
          ...(sections[row.section] || {}),
          ...(row.config || {})
        };
      }
    }
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }

  return res.status(200).json({
    success: true,
    settings: sections,
    integrations: getIntegrationStatusSummary(),
    migrationPending
  });
});

router.put('/settings/:section', requireStaff('settings', 'edit'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const staff = (req as any).staffCtx as StaffUserContext;
  const section = String(req.params.section || '').trim().toLowerCase();

  if (!DEFAULT_SETTINGS_MAP[section]) {
    return res.status(400).json({ success: false, error: 'Unsupported settings section.' });
  }

  const incomingConfig = sanitizeSettingsInput(req.body?.config || req.body || {});
  if (section === 'general' && incomingConfig.default_commission_rate !== undefined) {
    const rate = Number(incomingConfig.default_commission_rate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      return res.status(400).json({ success: false, error: 'Commission rate must be between 0 and 100%.' });
    }
  }
  if (section === 'delivery') {
    for (const feeKey of ['standard_fee', 'express_fee', 'pickup_fee', 'free_delivery_threshold']) {
      if (incomingConfig[feeKey] !== undefined && (Number.isNaN(Number(incomingConfig[feeKey])) || Number(incomingConfig[feeKey]) < 0)) {
        return res.status(400).json({ success: false, error: 'Delivery fees cannot be negative.' });
      }
    }
  }

  try {
    const { data: existing } = await supabase
      .from('store_settings')
      .select('config, is_public')
      .eq('section', section)
      .maybeSingle();

    const prevConfig = existing?.config || DEFAULT_SETTINGS_MAP[section].config;
    const mergedConfig = {
      ...DEFAULT_SETTINGS_MAP[section].config,
      ...prevConfig,
      ...incomingConfig
    };

    const { data: saved, error } = await supabase
      .from('store_settings')
      .upsert(
        {
          section,
          config: mergedConfig,
          is_public: existing?.is_public ?? DEFAULT_SETTINGS_MAP[section].is_public,
          updated_by: staff.userId,
          updated_at: new Date().toISOString()
        },
        { onConflict: 'section' }
      )
      .select()
      .single();

    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: staff.userId, email: staff.email, name: staff.name, role: staff.role },
      action: `settings.${section}_updated`,
      module: 'settings',
      entityType: 'store_settings',
      entityId: section,
      entityLabel: `Settings: ${section}`,
      previousValues: prevConfig,
      newValues: mergedConfig,
      ...meta
    });

    return res.status(200).json({
      success: true,
      section,
      config: saved?.config || mergedConfig
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

// =========================================================================
// STAFF MANAGEMENT & RBAC MODULE
// =========================================================================

router.get('/staff/directory', requireStaff('staff', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { data: authUsersData, error: authErr } = await supabase.auth.admin.listUsers({ perPage: 1000 });
    if (authErr) throw authErr;

    const { data: profiles, error: profErr } = await supabase
      .from('profiles')
      .select('*')
      .neq('role', 'customer')
      .order('created_at', { ascending: false });

    let allStaffProfiles = profiles || [];
    if (profErr) {
      const fb = await supabase.from('profiles').select('id, email, first_name, last_name, phone, role, verified, created_at').limit(1000);
      allStaffProfiles = fb.data || [];
    }

    const authById = new Map<string, any>();
    for (const u of authUsersData?.users || []) {
      authById.set(u.id, u);
    }

    const staffList = allStaffProfiles
      .filter((p: any) => isStaffRole(String(p.role || '')))
      .map((p: any) => {
        const authUser = authById.get(p.id);
        const isBanned = Boolean(authUser?.banned_until && new Date(authUser.banned_until).getTime() > Date.now());
        const effectiveStatus = p.is_deleted
          ? 'inactive'
          : isBanned
          ? p.status === 'suspended'
            ? 'suspended'
            : 'inactive'
          : p.status || 'active';

        return {
          id: p.id,
          email: p.email || authUser?.email || '',
          first_name: p.first_name || '',
          last_name: p.last_name || '',
          full_name: [p.first_name, p.last_name].filter(Boolean).join(' ').trim() || p.email || 'Staff Member',
          phone: p.phone || p.phone_number || authUser?.phone || '',
          role: p.role,
          status: effectiveStatus,
          department: p.department || '',
          job_title: p.job_title || '',
          suspended_reason: p.suspended_reason || null,
          last_login_at: p.last_login_at || authUser?.last_sign_in_at || null,
          created_at: p.created_at,
          email_confirmed: Boolean(authUser?.email_confirmed_at)
        };
      });

    return res.status(200).json({
      success: true,
      staff: staffList,
      roles: DEFAULT_ROLE_DEFINITIONS
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/staff/invite', requireStaff('staff', 'create'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;

  try {
    const {
      email,
      first_name,
      last_name,
      phone,
      role = 'manager',
      department = '',
      job_title = '',
      password
    } = req.body || {};

    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanRole = String(role || '').trim().toLowerCase();

    if (!cleanEmail || !cleanEmail.includes('@')) {
      return res.status(400).json({ success: false, error: 'A valid staff email address is required.' });
    }
    if (!isStaffRole(cleanRole)) {
      return res.status(400).json({ success: false, error: 'Invalid staff role selected.' });
    }

    const permCheck = assertCanModifyStaffTarget(actor, cleanRole, undefined, cleanRole);
    if (!permCheck.allowed) {
      return res.status(403).json({ success: false, error: permCheck.reason });
    }

    // Check if auth user already exists; promote if safe or create new
    const { data: listData } = await supabase.auth.admin.listUsers({ perPage: 1000 });
    const existingAuthUser = (listData?.users || []).find(
      (u: any) => String(u.email || '').toLowerCase() === cleanEmail
    );

    let targetUserId = existingAuthUser?.id || '';
    let isNewAccount = false;

    if (!targetUserId) {
      isNewAccount = true;
      const tempPassword =
        password && String(password).length >= 8
          ? String(password)
          : `OdaStaff#${Math.random().toString(36).slice(2, 10)}!9`;

      const { data: created, error: createErr } = await supabase.auth.admin.createUser({
        email: cleanEmail,
        password: tempPassword,
        email_confirm: true,
        phone: phone ? String(phone).trim() : undefined,
        user_metadata: {
          first_name: String(first_name || '').trim(),
          last_name: String(last_name || '').trim(),
          full_name: [first_name, last_name].filter(Boolean).join(' ').trim(),
          role: cleanRole
        },
        app_metadata: { role: cleanRole }
      });

      if (createErr || !created?.user) {
        return res.status(400).json({
          success: false,
          error: createErr?.message || 'Unable to create staff account.'
        });
      }
      targetUserId = created.user.id;
    } else {
      const { data: existingProf } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', targetUserId)
        .maybeSingle();

      const existingRole = String(existingProf?.role || 'customer').toLowerCase();
      const escalateCheck = assertCanModifyStaffTarget(actor, existingRole, targetUserId, cleanRole);
      if (!escalateCheck.allowed) {
        return res.status(403).json({ success: false, error: escalateCheck.reason });
      }

      await supabase.auth.admin.updateUserById(targetUserId, {
        ban_duration: 'none',
        app_metadata: { ...(existingAuthUser?.app_metadata || {}), role: cleanRole, is_deleted: false },
        user_metadata: {
          ...(existingAuthUser?.user_metadata || {}),
          first_name: String(first_name || existingAuthUser?.user_metadata?.first_name || '').trim(),
          last_name: String(last_name || existingAuthUser?.user_metadata?.last_name || '').trim(),
          role: cleanRole,
          is_deleted: false
        }
      });
    }

    const nowIso = new Date().toISOString();
    const profilePayload: Record<string, any> = {
      id: targetUserId,
      email: cleanEmail,
      first_name: String(first_name || '').trim() || existingAuthUser?.user_metadata?.first_name || 'Staff',
      last_name: String(last_name || '').trim() || existingAuthUser?.user_metadata?.last_name || '',
      phone: phone ? String(phone).trim() : null,
      role: cleanRole,
      verified: true,
      status: 'active',
      is_deleted: false,
      deleted_at: null,
      suspended_at: null,
      suspended_reason: null,
      department: String(department || '').trim() || null,
      job_title: String(job_title || '').trim() || null,
      invited_by: actor.userId,
      invited_at: nowIso,
      updated_at: nowIso
    };

    const { error: upsertErr } = await supabase
      .from('profiles')
      .upsert(profilePayload as any, { onConflict: 'id' });

    if (upsertErr && /status|department|job_title|invited_by/i.test(upsertErr.message || '')) {
      await supabase
        .from('profiles')
        .upsert(
          {
            id: targetUserId,
            email: cleanEmail,
            first_name: profilePayload.first_name,
            last_name: profilePayload.last_name,
            phone: profilePayload.phone,
            role: cleanRole,
            verified: true,
            updated_at: nowIso
          } as any,
          { onConflict: 'id' }
        );
    } else if (upsertErr) {
      throw upsertErr;
    }

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: isNewAccount ? 'staff.created' : 'staff.promoted',
      module: 'staff',
      entityType: 'staff_member',
      entityId: targetUserId,
      entityLabel: `${profilePayload.first_name} ${profilePayload.last_name} (${cleanEmail})`,
      newValues: { email: cleanEmail, role: cleanRole, department, job_title, status: 'active' },
      ...meta
    });

    return res.status(200).json({
      success: true,
      userId: targetUserId,
      isNewAccount,
      message: isNewAccount
        ? `Staff account created for ${cleanEmail} with role ${cleanRole}.`
        : `${cleanEmail} assigned as ${cleanRole}.`
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.patch('/staff/:userId', requireStaff('staff', 'edit'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const targetUserId = String(req.params.userId || '').trim();

  try {
    const { data: existingProf, error: fetchErr } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', targetUserId)
      .maybeSingle();

    if (fetchErr || !existingProf) {
      return res.status(404).json({ success: false, error: 'Staff profile not found.' });
    }

    const proposedRole = req.body?.role ? String(req.body.role).trim().toLowerCase() : existingProf.role;
    if (!isStaffRole(proposedRole)) {
      return res.status(400).json({ success: false, error: 'Invalid staff role.' });
    }

    const permCheck = assertCanModifyStaffTarget(actor, existingProf.role, targetUserId, proposedRole);
    if (!permCheck.allowed) {
      return res.status(403).json({ success: false, error: permCheck.reason });
    }

    const patch: Record<string, any> = {
      updated_at: new Date().toISOString()
    };
    if (req.body?.first_name !== undefined) patch.first_name = String(req.body.first_name || '').trim();
    if (req.body?.last_name !== undefined) patch.last_name = String(req.body.last_name || '').trim();
    if (req.body?.phone !== undefined) patch.phone = String(req.body.phone || '').trim() || null;
    if (req.body?.department !== undefined) patch.department = String(req.body.department || '').trim() || null;
    if (req.body?.job_title !== undefined) patch.job_title = String(req.body.job_title || '').trim() || null;
    if (req.body?.role !== undefined) patch.role = proposedRole;

    const { error: updErr } = await supabase.from('profiles').update(patch as any).eq('id', targetUserId);
    if (updErr) throw updErr;

    try {
      await supabase.auth.admin.updateUserById(targetUserId, {
        app_metadata: { role: proposedRole },
        user_metadata: {
          first_name: patch.first_name ?? existingProf.first_name,
          last_name: patch.last_name ?? existingProf.last_name,
          role: proposedRole
        }
      });
    } catch {
      // Non-fatal
    }

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'staff.updated',
      module: 'staff',
      entityType: 'staff_member',
      entityId: targetUserId,
      entityLabel: existingProf.email || targetUserId,
      previousValues: {
        first_name: existingProf.first_name,
        last_name: existingProf.last_name,
        phone: existingProf.phone,
        department: existingProf.department,
        job_title: existingProf.job_title,
        role: existingProf.role
      },
      newValues: patch,
      ...meta
    });

    return res.status(200).json({ success: true, message: 'Staff details updated.' });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/staff/:userId/status', requireStaff('staff', 'manage_sensitive'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const targetUserId = String(req.params.userId || '').trim();
  const status = String(req.body?.status || '').trim().toLowerCase();
  const reason = String(req.body?.reason || '').trim();

  if (!['active', 'inactive', 'suspended'].includes(status)) {
    return res.status(400).json({ success: false, error: 'Status must be active, inactive, or suspended.' });
  }

  if (targetUserId === actor.userId && status !== 'active') {
    return res.status(400).json({ success: false, error: 'You cannot deactivate or suspend your own active session.' });
  }

  try {
    const { data: existingProf } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', targetUserId)
      .maybeSingle();

    if (!existingProf) {
      return res.status(404).json({ success: false, error: 'Staff member not found.' });
    }

    const permCheck = assertCanModifyStaffTarget(actor, existingProf.role, targetUserId);
    if (!permCheck.allowed) {
      return res.status(403).json({ success: false, error: permCheck.reason });
    }

    const nowIso = new Date().toISOString();
    const isActive = status === 'active';

    await supabase.auth.admin.updateUserById(targetUserId, {
      ban_duration: isActive ? 'none' : '876600h',
      app_metadata: { status, is_deleted: false },
      user_metadata: { status, is_deleted: false }
    });

    if (!isActive) {
      await supabase.auth.admin.signOut(targetUserId).catch(() => {});
    }

    await supabase
      .from('profiles')
      .update({
        status,
        suspended_at: status === 'suspended' ? nowIso : null,
        suspended_reason: status === 'suspended' ? reason || 'Suspended by administrator' : null,
        is_deleted: false,
        updated_at: nowIso
      } as any)
      .eq('id', targetUserId);

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: `staff.status_${status}`,
      module: 'staff',
      entityType: 'staff_member',
      entityId: targetUserId,
      entityLabel: existingProf.email || targetUserId,
      previousValues: { status: existingProf.status || 'active' },
      newValues: { status, reason: reason || null },
      ...meta
    });

    return res.status(200).json({ success: true, status, message: `Staff account marked as ${status}.` });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/staff/roles', requireStaff('staff', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { data: roleRows } = await supabase.from('staff_roles').select('*').order('hierarchy_level', { ascending: false });
    const { data: permRows } = await supabase.from('staff_role_permissions').select('*');

    const roles = Array.isArray(roleRows) && roleRows.length > 0 ? roleRows : DEFAULT_ROLE_DEFINITIONS;
    const matrixByRole: Record<string, Record<string, any>> = {};

    for (const r of roles) {
      matrixByRole[r.role_key] = getDefaultPermissionsForRole(r.role_key);
    }

    if (Array.isArray(permRows)) {
      for (const row of permRows) {
        if (!matrixByRole[row.role_key]) matrixByRole[row.role_key] = {};
        matrixByRole[row.role_key][row.module] = {
          view: Boolean(row.can_view),
          create: Boolean(row.can_create),
          edit: Boolean(row.can_edit),
          delete: Boolean(row.can_delete),
          export: Boolean(row.can_export),
          manage_sensitive: Boolean(row.can_manage_sensitive)
        };
      }
    }

    return res.status(200).json({
      success: true,
      roles,
      modules: RBAC_MODULES,
      matrixByRole
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.put('/staff/roles/:roleKey/permissions', requireStaff('staff', 'manage_sensitive'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const roleKey = String(req.params.roleKey || '').trim().toLowerCase();

  if (!isStaffRole(roleKey)) {
    return res.status(400).json({ success: false, error: 'Invalid role key.' });
  }
  if (roleKey === 'super_admin' && actor.role !== 'super_admin') {
    return res.status(403).json({ success: false, error: 'Only Super Admin can alter Super Admin permissions.' });
  }
  if (roleKey === 'super_admin') {
    return res.status(400).json({ success: false, error: 'Super Administrator always retains full system permissions.' });
  }

  const permCheck = assertCanModifyStaffTarget(actor, roleKey);
  if (!permCheck.allowed) {
    return res.status(403).json({ success: false, error: permCheck.reason });
  }

  const incomingMatrix = req.body?.permissions || {};
  try {
    const upserts = [];
    for (const mod of RBAC_MODULES) {
      const m = incomingMatrix[mod];
      if (!m) continue;
      // Privilege-escalation guard: non-super_admin cannot grant permissions they lack
      if (actor.role !== 'super_admin') {
        const actorMod = actor.permissions[mod];
        if (
          (m.view && !actorMod?.view) ||
          (m.create && !actorMod?.create) ||
          (m.edit && !actorMod?.edit) ||
          (m.delete && !actorMod?.delete) ||
          (m.export && !actorMod?.export) ||
          (m.manage_sensitive && !actorMod?.manage_sensitive)
        ) {
          return res.status(403).json({
            success: false,
            error: `Privilege escalation blocked: you cannot grant ${mod} permissions you do not hold.`
          });
        }
      }

      upserts.push({
        role_key: roleKey,
        module: mod,
        can_view: Boolean(m.view),
        can_create: Boolean(m.create),
        can_edit: Boolean(m.edit),
        can_delete: Boolean(m.delete),
        can_export: Boolean(m.export),
        can_manage_sensitive: Boolean(m.manage_sensitive),
        updated_by: actor.userId,
        updated_at: new Date().toISOString()
      });
    }

    if (upserts.length > 0) {
      const { error } = await supabase
        .from('staff_role_permissions')
        .upsert(upserts, { onConflict: 'role_key,module' });
      if (error) throw error;
    }

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'staff.role_permissions_updated',
      module: 'staff',
      entityType: 'staff_role_permissions',
      entityId: roleKey,
      entityLabel: `Role: ${roleKey}`,
      newValues: incomingMatrix,
      ...meta
    });

    return res.status(200).json({ success: true, message: `Permissions updated for role "${roleKey}".` });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/staff/:userId/permissions', requireStaff('staff', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const targetUserId = String(req.params.userId || '').trim();
  try {
    const ctx = await resolveStaffUserContext(supabase, targetUserId);
    if (!ctx) {
      return res.status(404).json({ success: false, error: 'Staff member not found.' });
    }
    return res.status(200).json({
      success: true,
      userId: targetUserId,
      role: ctx.role,
      hasUserOverrides: ctx.hasUserOverrides,
      permissions: ctx.permissions
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.put('/staff/:userId/permissions', requireStaff('staff', 'manage_sensitive'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const targetUserId = String(req.params.userId || '').trim();

  try {
    const targetCtx = await resolveStaffUserContext(supabase, targetUserId);
    if (!targetCtx) {
      return res.status(404).json({ success: false, error: 'Staff user not found.' });
    }

    const check = assertCanModifyStaffTarget(actor, targetCtx.role, targetUserId);
    if (!check.allowed) {
      return res.status(403).json({ success: false, error: check.reason });
    }

    if (req.body?.resetToRoleDefaults) {
      await supabase.from('staff_user_permissions').delete().eq('user_id', targetUserId);
      return res.status(200).json({ success: true, message: 'Custom user overrides cleared.' });
    }

    const incoming = req.body?.permissions || {};
    const upserts = [];
    for (const mod of RBAC_MODULES) {
      const m = incoming[mod];
      if (!m) continue;
      if (actor.role !== 'super_admin') {
        const actorMod = actor.permissions[mod];
        if (
          (m.view && !actorMod?.view) ||
          (m.create && !actorMod?.create) ||
          (m.edit && !actorMod?.edit) ||
          (m.delete && !actorMod?.delete) ||
          (m.export && !actorMod?.export) ||
          (m.manage_sensitive && !actorMod?.manage_sensitive)
        ) {
          return res.status(403).json({
            success: false,
            error: `Privilege escalation blocked on module ${mod}.`
          });
        }
      }
      upserts.push({
        user_id: targetUserId,
        module: mod,
        can_view: Boolean(m.view),
        can_create: Boolean(m.create),
        can_edit: Boolean(m.edit),
        can_delete: Boolean(m.delete),
        can_export: Boolean(m.export),
        can_manage_sensitive: Boolean(m.manage_sensitive),
        updated_by: actor.userId,
        updated_at: new Date().toISOString()
      });
    }

    if (upserts.length > 0) {
      const { error } = await supabase
        .from('staff_user_permissions')
        .upsert(upserts, { onConflict: 'user_id,module' });
      if (error) throw error;
    }

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'staff.user_permissions_updated',
      module: 'staff',
      entityType: 'staff_user_permissions',
      entityId: targetUserId,
      entityLabel: targetCtx.email,
      previousValues: targetCtx.permissions,
      newValues: incoming,
      ...meta
    });

    return res.status(200).json({ success: true, message: 'User permission overrides saved.' });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/staff/:userId/activity', requireStaff('staff', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const targetUserId = String(req.params.userId || '').trim();
  try {
    const { data, error } = await supabase
      .from('admin_audit_logs')
      .select('*')
      .eq('actor_user_id', targetUserId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error && (error.code === '42P01' || error.code === 'PGRST205')) {
      return res.status(200).json({ success: true, logs: [] });
    }
    if (error) throw error;
    return res.status(200).json({ success: true, logs: data || [] });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

// =========================================================================
// FINANCE MODULE (Verified Revenue Only, Ledgers, Refunds, Expenses, CSV)
// =========================================================================

router.get('/finance/summary', requireStaff('finance', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { dateFrom, dateTo } = req.query as Record<string, string>;
    const commissionRate = await getCommissionRate(supabase);

    let paidQ = supabase
      .from('orders')
      .select('id, order_number, total, subtotal, delivery_fee, discount_amount, commission_amount, commission_rate, payment_status, payment_provider, mpesa_receipt_number, paid_at, created_at')
      .eq('payment_status', 'success')
      .order('created_at', { ascending: false });

    let pendingQ = supabase
      .from('orders')
      .select('id, total, payment_status, created_at')
      .in('payment_status', ['pending', 'processing']);

    let failedQ = supabase
      .from('orders')
      .select('id, total, payment_status, created_at')
      .in('payment_status', ['failed', 'cancelled', 'abandoned']);

    if (dateFrom) {
      const iso = new Date(dateFrom).toISOString();
      paidQ = paidQ.gte('created_at', iso);
      pendingQ = pendingQ.gte('created_at', iso);
      failedQ = failedQ.gte('created_at', iso);
    }
    if (dateTo) {
      const end = new Date(dateTo);
      if (dateTo.length <= 10) end.setHours(23, 59, 59, 999);
      const isoEnd = end.toISOString();
      paidQ = paidQ.lte('created_at', isoEnd);
      pendingQ = pendingQ.lte('created_at', isoEnd);
      failedQ = failedQ.lte('created_at', isoEnd);
    }

    const [paidRes, pendingRes, failedRes] = await Promise.all([paidQ, pendingQ, failedQ]);
    if (paidRes.error) throw paidRes.error;

    const paidOrders = paidRes.data || [];
    const pendingOrders = pendingRes.data || [];
    const failedOrders = failedRes.data || [];

    let refunds: any[] = [];
    try {
      let refQ = supabase.from('payment_refunds').select('*').order('created_at', { ascending: false });
      if (dateFrom) refQ = refQ.gte('created_at', new Date(dateFrom).toISOString());
      if (dateTo) {
        const end = new Date(dateTo);
        if (dateTo.length <= 10) end.setHours(23, 59, 59, 999);
        refQ = refQ.lte('created_at', end.toISOString());
      }
      const refRes = await refQ;
      if (!refRes.error && Array.isArray(refRes.data)) refunds = refRes.data;
    } catch {
      refunds = [];
    }

    let expenses: any[] = [];
    try {
      let expQ = supabase.from('finance_expenses').select('*').order('expense_date', { ascending: false });
      if (dateFrom) expQ = expQ.gte('expense_date', dateFrom.slice(0, 10));
      if (dateTo) expQ = expQ.lte('expense_date', dateTo.slice(0, 10));
      const expRes = await expQ;
      if (!expRes.error && Array.isArray(expRes.data)) expenses = expRes.data;
    } catch {
      expenses = [];
    }

    const grossVerifiedRevenue = paidOrders.reduce((s, o) => s + Number(o.total || 0), 0);
    const totalDeliveryFees = paidOrders.reduce((s, o) => s + Number(o.delivery_fee || 0), 0);
    const totalDiscounts = paidOrders.reduce((s, o) => s + Number(o.discount_amount || 0), 0);
    const totalCommissions = paidOrders.reduce((s, o) => {
      if (o.commission_amount !== null && o.commission_amount !== undefined && Number(o.commission_amount) > 0) {
        return s + Number(o.commission_amount);
      }
      const netProductBase = Math.max(0, Number(o.subtotal ?? o.total ?? 0) - Number(o.discount_amount || 0));
      return s + Math.round(netProductBase * (commissionRate / 100) * 100) / 100;
    }, 0);

    const processedRefunds = refunds.filter((r) => r.status === 'processed' || r.status === 'approved');
    const totalRefundsAmount = processedRefunds.reduce((s, r) => s + Number(r.amount || 0), 0);
    const totalExpensesAmount = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const netRevenue = Math.max(0, grossVerifiedRevenue - totalRefundsAmount);
    const netProfit = netRevenue - totalExpensesAmount;

    // Daily trend series for charts
    const dailyMap = new Map<string, { date: string; revenue: number; orders: number; expenses: number; refunds: number }>();
    for (const o of paidOrders) {
      const day = String(o.paid_at || o.created_at || '').slice(0, 10);
      if (!day) continue;
      const cur = dailyMap.get(day) || { date: day, revenue: 0, orders: 0, expenses: 0, refunds: 0 };
      cur.revenue += Number(o.total || 0);
      cur.orders += 1;
      dailyMap.set(day, cur);
    }
    for (const e of expenses) {
      const day = String(e.expense_date || '').slice(0, 10);
      if (!day) continue;
      const cur = dailyMap.get(day) || { date: day, revenue: 0, orders: 0, expenses: 0, refunds: 0 };
      cur.expenses += Number(e.amount || 0);
      dailyMap.set(day, cur);
    }
    for (const r of processedRefunds) {
      const day = String(r.created_at || '').slice(0, 10);
      if (!day) continue;
      const cur = dailyMap.get(day) || { date: day, revenue: 0, orders: 0, expenses: 0, refunds: 0 };
      cur.refunds += Number(r.amount || 0);
      dailyMap.set(day, cur);
    }

    const dailySeries = Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    return res.status(200).json({
      success: true,
      summary: {
        grossVerifiedRevenue: Math.round(grossVerifiedRevenue * 100) / 100,
        netRevenue: Math.round(netRevenue * 100) / 100,
        netProfit: Math.round(netProfit * 100) / 100,
        totalDeliveryFees: Math.round(totalDeliveryFees * 100) / 100,
        totalDiscounts: Math.round(totalDiscounts * 100) / 100,
        totalCommissions: Math.round(totalCommissions * 100) / 100,
        commissionRate,
        totalRefundsAmount: Math.round(totalRefundsAmount * 100) / 100,
        totalExpensesAmount: Math.round(totalExpensesAmount * 100) / 100,
        paidOrdersCount: paidOrders.length,
        pendingOrdersCount: pendingOrders.length,
        pendingValue: Math.round(pendingOrders.reduce((s, o) => s + Number(o.total || 0), 0) * 100) / 100,
        failedOrdersCount: failedOrders.length,
        averageOrderValue: paidOrders.length > 0 ? Math.round((grossVerifiedRevenue / paidOrders.length) * 100) / 100 : 0
      },
      dailySeries,
      recentPaidOrders: paidOrders.slice(0, 20)
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/finance/transactions', requireStaff('finance', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { status = 'all', search = '', dateFrom = '', dateTo = '' } = req.query as Record<string, string>;

    let q = supabase
      .from('payment_transactions')
      .select('id, order_id, user_id, payment_provider, external_reference, payhero_reference, checkout_request_id, mpesa_receipt_number, amount, currency, phone_number, customer_name, payment_status, result_code, result_description, transaction_date, created_at, order:orders(order_number, status, payment_status)')
      .order('created_at', { ascending: false })
      .limit(200);

    if (status && status !== 'all') q = q.eq('payment_status', status);
    if (dateFrom) q = q.gte('created_at', new Date(dateFrom).toISOString());
    if (dateTo) {
      const end = new Date(dateTo);
      if (dateTo.length <= 10) end.setHours(23, 59, 59, 999);
      q = q.lte('created_at', end.toISOString());
    }
    if (search && search.trim()) {
      const s = search.trim();
      q = q.or(`mpesa_receipt_number.ilike.%${s}%,payhero_reference.ilike.%${s}%,external_reference.ilike.%${s}%,phone_number.ilike.%${s}%,customer_name.ilike.%${s}%`);
    }

    const { data, error } = await q;
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        const fallbackOrders = await supabase
          .from('orders')
          .select('id, order_number, payment_reference, payhero_reference, mpesa_receipt_number, payment_phone, total, payment_status, paid_at, created_at')
          .order('created_at', { ascending: false })
          .limit(150);
        return res.status(200).json({
          success: true,
          transactions: (fallbackOrders.data || []).map((o: any) => ({
            id: o.id,
            order_id: o.id,
            external_reference: o.payment_reference,
            payhero_reference: o.payhero_reference,
            mpesa_receipt_number: o.mpesa_receipt_number,
            phone_number: o.payment_phone || '',
            amount: o.total,
            currency: 'KES',
            payment_status: o.payment_status === 'success' ? 'successful' : o.payment_status,
            created_at: o.paid_at || o.created_at,
            order: { order_number: o.order_number, payment_status: o.payment_status }
          }))
        });
      }
      throw error;
    }

    return res.status(200).json({ success: true, transactions: data || [] });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/finance/refunds', requireStaff('finance', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { data, error } = await supabase
      .from('payment_refunds')
      .select('*, order:orders(order_number, total, payment_status, mpesa_receipt_number)')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error && (error.code === '42P01' || error.code === 'PGRST205')) {
      return res.status(200).json({ success: true, refunds: [] });
    }
    if (error) throw error;
    return res.status(200).json({ success: true, refunds: data || [] });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/finance/refunds', requireStaff('finance', 'create'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  try {
    const { orderId, amount, reason, notes } = req.body || {};
    if (!orderId || !reason || Number(amount) <= 0) {
      return res.status(400).json({ success: false, error: 'Order ID, positive refund amount, and reason are required.' });
    }

    const { data: order, error: ordErr } = await supabase
      .from('orders')
      .select('id, order_number, total, payment_status, mpesa_receipt_number')
      .eq('id', orderId)
      .maybeSingle();

    if (ordErr || !order) {
      return res.status(404).json({ success: false, error: 'Order not found.' });
    }
    if (order.payment_status !== 'success') {
      return res.status(400).json({ success: false, error: 'Only verified paid orders can be refunded.' });
    }
    if (Number(amount) > Number(order.total || 0)) {
      return res.status(400).json({ success: false, error: `Refund amount cannot exceed paid order total (KSh ${order.total}).` });
    }

    const { data: refund, error: insErr } = await supabase
      .from('payment_refunds')
      .insert({
        order_id: order.id,
        order_number: order.order_number,
        mpesa_receipt_number: order.mpesa_receipt_number || null,
        amount: Number(amount),
        reason: String(reason).trim(),
        notes: notes ? String(notes).trim() : null,
        status: 'pending',
        requested_by: actor.userId
      })
      .select()
      .single();

    if (insErr) throw insErr;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'finance.refund_requested',
      module: 'finance',
      entityType: 'payment_refunds',
      entityId: refund.id,
      entityLabel: `${order.order_number || order.id} (KSh ${amount})`,
      newValues: refund,
      ...meta
    });

    return res.status(200).json({ success: true, refund });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.patch('/finance/refunds/:id', requireStaff('finance', 'manage_sensitive'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const refundId = String(req.params.id || '').trim();
  const nextStatus = String(req.body?.status || '').trim().toLowerCase();
  const refundReference = req.body?.refund_reference ? String(req.body.refund_reference).trim() : null;

  if (!['approved', 'processed', 'rejected'].includes(nextStatus)) {
    return res.status(400).json({ success: false, error: 'Invalid refund status transition.' });
  }

  try {
    const { data: existing } = await supabase.from('payment_refunds').select('*').eq('id', refundId).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Refund record not found.' });

    const { data: updated, error } = await supabase
      .from('payment_refunds')
      .update({
        status: nextStatus,
        refund_reference: refundReference || existing.refund_reference,
        processed_by: actor.userId,
        processed_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', refundId)
      .select()
      .single();

    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: `finance.refund_${nextStatus}`,
      module: 'finance',
      entityType: 'payment_refunds',
      entityId: refundId,
      entityLabel: existing.order_number || refundId,
      previousValues: { status: existing.status },
      newValues: { status: nextStatus, refund_reference: updated.refund_reference },
      ...meta
    });

    return res.status(200).json({ success: true, refund: updated });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/finance/expenses', requireStaff('finance', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { data, error } = await supabase
      .from('finance_expenses')
      .select('*')
      .order('expense_date', { ascending: false })
      .limit(250);
    if (error && (error.code === '42P01' || error.code === 'PGRST205')) {
      return res.status(200).json({ success: true, expenses: [] });
    }
    if (error) throw error;
    return res.status(200).json({ success: true, expenses: data || [] });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/finance/expenses', requireStaff('finance', 'create'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  try {
    const { title, category, amount, expense_date, vendor_name, reference_number, notes } = req.body || {};
    if (!title || !category || Number(amount) <= 0) {
      return res.status(400).json({ success: false, error: 'Title, category, and positive amount are required.' });
    }

    const { data: expense, error } = await supabase
      .from('finance_expenses')
      .insert({
        title: String(title).trim(),
        category: String(category).trim(),
        amount: Number(amount),
        expense_date: expense_date || new Date().toISOString().slice(0, 10),
        vendor_name: vendor_name ? String(vendor_name).trim() : null,
        reference_number: reference_number ? String(reference_number).trim() : null,
        notes: notes ? String(notes).trim() : null,
        recorded_by: actor.userId
      })
      .select()
      .single();

    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'finance.expense_created',
      module: 'finance',
      entityType: 'finance_expenses',
      entityId: expense.id,
      entityLabel: `${expense.title} (KSh ${expense.amount})`,
      newValues: expense,
      ...meta
    });

    return res.status(200).json({ success: true, expense });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.delete('/finance/expenses/:id', requireStaff('finance', 'delete'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();
  try {
    const { data: existing } = await supabase.from('finance_expenses').select('*').eq('id', id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Expense not found.' });

    const { error } = await supabase.from('finance_expenses').delete().eq('id', id);
    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'finance.expense_deleted',
      module: 'finance',
      entityType: 'finance_expenses',
      entityId: id,
      entityLabel: existing.title,
      previousValues: existing,
      ...meta
    });

    return res.status(200).json({ success: true });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

// =========================================================================
// MARKETING CAMPAIGNS & COUPONS MODULE
// =========================================================================

router.get('/marketing/campaigns', requireStaff('marketing', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { data, error } = await supabase
      .from('marketing_campaigns')
      .select('*')
      .order('created_at', { ascending: false });
    if (error && (error.code === '42P01' || error.code === 'PGRST205')) {
      return res.status(200).json({ success: true, campaigns: [] });
    }
    if (error) throw error;
    return res.status(200).json({ success: true, campaigns: data || [] });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/marketing/campaigns', requireStaff('marketing', 'create'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  try {
    const { title, description, campaign_type, target_segment, cta_text, cta_link, image_url, badge_text, starts_at, ends_at, is_active } = req.body || {};
    if (!title || !String(title).trim()) {
      return res.status(400).json({ success: false, error: 'Campaign title is required.' });
    }
    if (starts_at && ends_at && new Date(ends_at) <= new Date(starts_at)) {
      return res.status(400).json({ success: false, error: 'Campaign end date must be after start date.' });
    }

    const { data, error } = await supabase
      .from('marketing_campaigns')
      .insert({
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        campaign_type: campaign_type || 'banner',
        target_segment: target_segment || 'all',
        cta_text: cta_text || null,
        cta_link: cta_link || null,
        image_url: image_url || null,
        badge_text: badge_text || null,
        starts_at: starts_at || null,
        ends_at: ends_at || null,
        is_active: is_active !== false,
        created_by: actor.userId
      })
      .select()
      .single();

    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'marketing.campaign_created',
      module: 'marketing',
      entityType: 'marketing_campaigns',
      entityId: data.id,
      entityLabel: data.title,
      newValues: data,
      ...meta
    });

    return res.status(200).json({ success: true, campaign: data });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.patch('/marketing/campaigns/:id', requireStaff('marketing', 'edit'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();
  try {
    const { data: existing } = await supabase.from('marketing_campaigns').select('*').eq('id', id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Campaign not found.' });

    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    for (const k of ['title', 'description', 'campaign_type', 'target_segment', 'cta_text', 'cta_link', 'image_url', 'badge_text', 'starts_at', 'ends_at', 'is_active', 'is_archived']) {
      if (req.body?.[k] !== undefined) patch[k] = req.body[k];
    }

    const { data: updated, error } = await supabase
      .from('marketing_campaigns')
      .update(patch)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'marketing.campaign_updated',
      module: 'marketing',
      entityType: 'marketing_campaigns',
      entityId: id,
      entityLabel: updated.title,
      previousValues: existing,
      newValues: updated,
      ...meta
    });

    return res.status(200).json({ success: true, campaign: updated });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.delete('/marketing/campaigns/:id', requireStaff('marketing', 'delete'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();
  try {
    const { data: existing } = await supabase.from('marketing_campaigns').select('*').eq('id', id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Campaign not found.' });

    const { error } = await supabase.from('marketing_campaigns').delete().eq('id', id);
    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'marketing.campaign_deleted',
      module: 'marketing',
      entityType: 'marketing_campaigns',
      entityId: id,
      entityLabel: existing.title,
      previousValues: existing,
      ...meta
    });

    return res.status(200).json({ success: true });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/marketing/coupons', requireStaff('marketing', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { data, error } = await supabase
      .from('discount_coupons')
      .select('*, campaign:marketing_campaigns(id, title)')
      .order('created_at', { ascending: false });
    if (error && (error.code === '42P01' || error.code === 'PGRST205')) {
      return res.status(200).json({ success: true, coupons: [] });
    }
    if (error) throw error;
    return res.status(200).json({ success: true, coupons: data || [] });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/marketing/coupons', requireStaff('marketing', 'create'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  try {
    const {
      code,
      description,
      discount_type,
      discount_value,
      min_order_amount,
      max_discount_amount,
      usage_limit,
      per_user_limit,
      target_segment,
      campaign_id,
      starts_at,
      expires_at,
      is_active
    } = req.body || {};

    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!cleanCode || cleanCode.length < 3) {
      return res.status(400).json({ success: false, error: 'Coupon code must be at least 3 alphanumeric characters.' });
    }
    if (!['percentage', 'fixed', 'free_shipping'].includes(discount_type)) {
      return res.status(400).json({ success: false, error: 'Invalid discount type.' });
    }
    if (discount_type === 'percentage' && (Number(discount_value) <= 0 || Number(discount_value) > 95)) {
      return res.status(400).json({ success: false, error: 'Percentage discount must be between 1% and 95%.' });
    }
    if (discount_type === 'fixed' && Number(discount_value) <= 0) {
      return res.status(400).json({ success: false, error: 'Fixed discount amount must be greater than 0.' });
    }

    const { data, error } = await supabase
      .from('discount_coupons')
      .insert({
        code: cleanCode,
        description: description ? String(description).trim() : null,
        discount_type,
        discount_value: discount_type === 'free_shipping' ? 0 : Number(discount_value || 0),
        min_order_amount: Number(min_order_amount || 0),
        max_discount_amount: max_discount_amount ? Number(max_discount_amount) : null,
        usage_limit: usage_limit ? Number(usage_limit) : null,
        per_user_limit: per_user_limit ? Number(per_user_limit) : 1,
        target_segment: target_segment || 'all',
        campaign_id: campaign_id || null,
        starts_at: starts_at || null,
        expires_at: expires_at || null,
        is_active: is_active !== false,
        created_by: actor.userId
      })
      .select()
      .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(400).json({ success: false, error: `Coupon code "${cleanCode}" already exists.` });
      }
      throw error;
    }

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'marketing.coupon_created',
      module: 'marketing',
      entityType: 'discount_coupons',
      entityId: data.id,
      entityLabel: data.code,
      newValues: data,
      ...meta
    });

    return res.status(200).json({ success: true, coupon: data });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.patch('/marketing/coupons/:id', requireStaff('marketing', 'edit'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();
  try {
    const { data: existing } = await supabase.from('discount_coupons').select('*').eq('id', id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Coupon not found.' });

    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    for (const k of ['description', 'discount_type', 'discount_value', 'min_order_amount', 'max_discount_amount', 'usage_limit', 'per_user_limit', 'target_segment', 'campaign_id', 'starts_at', 'expires_at', 'is_active', 'is_archived']) {
      if (req.body?.[k] !== undefined) patch[k] = req.body[k];
    }
    if (req.body?.code !== undefined) {
      patch.code = String(req.body.code).trim().toUpperCase();
    }

    const { data: updated, error } = await supabase
      .from('discount_coupons')
      .update(patch)
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'marketing.coupon_updated',
      module: 'marketing',
      entityType: 'discount_coupons',
      entityId: id,
      entityLabel: updated.code,
      previousValues: existing,
      newValues: updated,
      ...meta
    });

    return res.status(200).json({ success: true, coupon: updated });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.delete('/marketing/coupons/:id', requireStaff('marketing', 'delete'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();
  try {
    const { data: existing } = await supabase.from('discount_coupons').select('*').eq('id', id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Coupon not found.' });

    const { error } = await supabase.from('discount_coupons').delete().eq('id', id);
    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'marketing.coupon_deleted',
      module: 'marketing',
      entityType: 'discount_coupons',
      entityId: id,
      entityLabel: existing.code,
      previousValues: existing,
      ...meta
    });

    return res.status(200).json({ success: true });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

// =========================================================================
// FLASH SALES MODULE (Full CRUD, Validation, Countdown & Product Sync)
// =========================================================================

const FLASH_LEGACY_COLUMN_DEFAULTS: Record<string, (row: Record<string, any>) => any> = {
  discount_price: (r) => r.flash_price,
  quantity_limit: (r) => r.promo_stock_limit,
  sold_quantity: () => 0,
  start_time: (r) => r.starts_at,
  end_time: (r) => r.ends_at,
  name: (r) => r.title,
};

function extractMissingOrNullColumn(err: any): { kind: 'not_null' | 'missing_col' | null; column: string | null } {
  const msg = String(err?.message || '') + ' ' + String(err?.details || '');
  if (err?.code === '23502') {
    const m = msg.match(/null value in column "([^"]+)"/i);
    return { kind: 'not_null', column: m?.[1] || null };
  }
  if (err?.code === 'PGRST204' || /Could not find the '([^']+)' column/i.test(msg)) {
    const m = msg.match(/Could not find the '([^']+)' column/i) || msg.match(/column "([^"]+)"/i);
    return { kind: 'missing_col', column: m?.[1] || null };
  }
  return { kind: null, column: null };
}

async function writeFlashTableWithLegacyCompat(
  exec: (payload: any) => Promise<{ data: any; error: any }>,
  initialPayload: Record<string, any> | Record<string, any>[]
): Promise<{ data: any; error: any }> {
  const isArray = Array.isArray(initialPayload);
  let rows = (isArray ? initialPayload : [initialPayload]).map((r) => ({ ...r }));

  let lastResult = await exec(isArray ? rows : rows[0]);
  for (let attempt = 0; attempt < 5 && lastResult.error; attempt++) {
    const { kind, column } = extractMissingOrNullColumn(lastResult.error);
    if (kind === 'not_null' && column && FLASH_LEGACY_COLUMN_DEFAULTS[column]) {
      const resolver = FLASH_LEGACY_COLUMN_DEFAULTS[column];
      rows = rows.map((r) => ({ ...r, [column]: resolver(r) }));
      lastResult = await exec(isArray ? rows : rows[0]);
      continue;
    }
    if (kind === 'missing_col' && column) {
      rows = rows.map((r) => {
        const copy = { ...r };
        delete copy[column];
        return copy;
      });
      lastResult = await exec(isArray ? rows : rows[0]);
      continue;
    }
    break;
  }

  return lastResult;
}

router.get('/flash-sales', requireStaff('flash_sales', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const { data, error } = await supabase
      .from('flash_sales')
      .select(`
        *,
        items:flash_sale_items(
          *,
          product:products(id, name, price, sale_price, stock, image_url, is_active)
        )
      `)
      .order('starts_at', { ascending: false });

    if (error && (error.code === '42P01' || error.code === 'PGRST205')) {
      return res.status(200).json({ success: true, flashSales: [] });
    }
    if (error) throw error;

    const normalized = (data || []).map((sale: any) => ({
      ...sale,
      starts_at: sale.starts_at || sale.start_time,
      ends_at: sale.ends_at || sale.end_time,
      items: Array.isArray(sale.items)
        ? sale.items.map((it: any) => {
            const prod = Array.isArray(it.product) ? it.product[0] : it.product;
            return {
              ...it,
              original_price: Number(it.original_price ?? prod?.price ?? 0),
              flash_price: Number(it.flash_price ?? it.discount_price ?? 0),
              promo_stock_limit: Number(it.promo_stock_limit ?? it.quantity_limit ?? 0),
              promo_sold_count: Number(it.promo_sold_count ?? it.sold_quantity ?? 0),
            };
          })
        : [],
    }));

    return res.status(200).json({ success: true, flashSales: normalized });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/flash-sales', requireStaff('flash_sales', 'create'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  try {
    const { title, description, badge_text, starts_at, ends_at, is_active = true, items = [] } = req.body || {};
    if (!title || !starts_at || !ends_at) {
      return res.status(400).json({ success: false, error: 'Title, start date, and end date are required.' });
    }
    if (new Date(ends_at).getTime() <= new Date(starts_at).getTime()) {
      return res.status(400).json({ success: false, error: 'End date/time must be after start date/time.' });
    }

    // Validate all product items before creating flash sale
    const validatedItems: any[] = [];
    for (const item of items) {
      if (!item.product_id) continue;
      const { data: prod, error: prodErr } = await supabase
        .from('products')
        .select('id, name, price, sale_price, stock')
        .eq('id', item.product_id)
        .maybeSingle();

      if (prodErr || !prod) {
        return res.status(400).json({ success: false, error: 'Selected product was not found.' });
      }
      const origPrice = Number(prod.price || prod.sale_price || 0);
      const flashPrice = Number(item.flash_price);
      const limit = Math.floor(Number(item.promo_stock_limit || 0));
      const maxPerOrder = Math.max(1, Math.floor(Number(item.max_qty_per_order || 5)));

      if (!Number.isFinite(flashPrice) || flashPrice < 0 || flashPrice >= origPrice) {
        return res.status(400).json({
          success: false,
          error: `Flash price for "${prod.name}" (KSh ${flashPrice}) must be less than regular price (KSh ${origPrice}).`
        });
      }
      if (!Number.isFinite(limit) || limit < 1 || limit > Number(prod.stock || 0)) {
        return res.status(400).json({
          success: false,
          error: `Promo stock limit for "${prod.name}" (${limit}) must be between 1 and available stock (${prod.stock}).`
        });
      }

      validatedItems.push({
        product_id: prod.id,
        original_price: origPrice,
        flash_price: flashPrice,
        promo_stock_limit: limit,
        max_qty_per_order: maxPerOrder,
        is_active: true
      });
    }

    const { data: sale, error: saleErr } = await writeFlashTableWithLegacyCompat(
      async (payload) =>
        await supabase.from('flash_sales').insert(payload).select().single(),
      {
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        badge_text: badge_text ? String(badge_text).trim() : 'FLASH SALE',
        starts_at,
        ends_at,
        is_active: Boolean(is_active),
        created_by: actor.userId
      }
    );

    if (saleErr) throw saleErr;

    if (validatedItems.length > 0) {
      const { error: itemsErr } = await writeFlashTableWithLegacyCompat(
        async (payload) => await supabase.from('flash_sale_items').insert(payload),
        validatedItems.map((it) => ({ ...it, flash_sale_id: sale.id }))
      );
      if (itemsErr) {
        await supabase.from('flash_sales').delete().eq('id', sale.id);
        throw itemsErr;
      }

      // Sync flag on products for backwards-compatible homepage query
      await supabase
        .from('products')
        .update({ is_flash_sale: true })
        .in('id', validatedItems.map((it) => it.product_id));
    }

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'flash_sales.created',
      module: 'flash_sales',
      entityType: 'flash_sales',
      entityId: sale.id,
      entityLabel: sale.title,
      newValues: { ...sale, items_count: validatedItems.length },
      ...meta
    });

    return res.status(200).json({ success: true, flashSale: sale });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.patch('/flash-sales/:id', requireStaff('flash_sales', 'edit'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();
  try {
    const { data: existing } = await supabase.from('flash_sales').select('*').eq('id', id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Flash sale not found.' });

    const startsAt = req.body?.starts_at ?? existing.starts_at ?? existing.start_time;
    const endsAt = req.body?.ends_at ?? existing.ends_at ?? existing.end_time;
    if (!startsAt || !endsAt || new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      return res.status(400).json({ success: false, error: 'End date/time must be after start date/time.' });
    }

    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    for (const k of ['title', 'description', 'badge_text', 'starts_at', 'ends_at', 'is_active']) {
      if (req.body?.[k] !== undefined) patch[k] = req.body[k];
    }
    if (existing.start_time !== undefined && req.body?.starts_at !== undefined) {
      patch.start_time = req.body.starts_at;
    }
    if (existing.end_time !== undefined && req.body?.ends_at !== undefined) {
      patch.end_time = req.body.ends_at;
    }

    const { data: updated, error } = await writeFlashTableWithLegacyCompat(
      async (payload) =>
        await supabase
          .from('flash_sales')
          .update(payload)
          .eq('id', id)
          .select()
          .single(),
      patch
    );

    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'flash_sales.updated',
      module: 'flash_sales',
      entityType: 'flash_sales',
      entityId: id,
      entityLabel: updated.title,
      previousValues: existing,
      newValues: updated,
      ...meta
    });

    return res.status(200).json({ success: true, flashSale: updated });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/flash-sales/:id/items', requireStaff('flash_sales', 'edit'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const flashSaleId = String(req.params.id || '').trim();
  try {
    const { product_id, flash_price, promo_stock_limit, max_qty_per_order = 5 } = req.body || {};
    const { data: prod, error: prodErr } = await supabase
      .from('products')
      .select('id, name, price, sale_price, stock')
      .eq('id', product_id)
      .maybeSingle();

    if (prodErr || !prod) {
      return res.status(404).json({ success: false, error: 'Product not found.' });
    }

    const origPrice = Number(prod.price || prod.sale_price || 0);
    const fPrice = Number(flash_price);
    const limit = Math.floor(Number(promo_stock_limit || 0));

    if (!Number.isFinite(fPrice) || fPrice < 0 || fPrice >= origPrice) {
      return res.status(400).json({
        success: false,
        error: `Flash price (KSh ${fPrice}) must be less than product price (KSh ${origPrice}).`
      });
    }
    if (!Number.isFinite(limit) || limit < 1 || limit > Number(prod.stock || 0)) {
      return res.status(400).json({
        success: false,
        error: `Promo stock limit (${limit}) must be between 1 and available stock (${prod.stock}).`
      });
    }

    const { data: item, error } = await writeFlashTableWithLegacyCompat(
      async (payload) =>
        await supabase
          .from('flash_sale_items')
          .upsert(payload, { onConflict: 'flash_sale_id,product_id' })
          .select()
          .single(),
      {
        flash_sale_id: flashSaleId,
        product_id: prod.id,
        original_price: origPrice,
        flash_price: fPrice,
        promo_stock_limit: limit,
        max_qty_per_order: Math.max(1, Math.floor(Number(max_qty_per_order || 5))),
        is_active: true,
        updated_at: new Date().toISOString()
      }
    );

    if (error) throw error;

    await supabase.from('products').update({ is_flash_sale: true }).eq('id', prod.id);

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'flash_sales.item_added',
      module: 'flash_sales',
      entityType: 'flash_sale_items',
      entityId: item.id,
      entityLabel: `${prod.name} (KSh ${fPrice})`,
      newValues: item,
      ...meta
    });

    return res.status(200).json({
      success: true,
      item: {
        ...item,
        flash_price: Number(item.flash_price ?? item.discount_price ?? fPrice),
        promo_stock_limit: Number(item.promo_stock_limit ?? item.quantity_limit ?? limit),
      }
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.delete('/flash-sales/:id/items/:itemId', requireStaff('flash_sales', 'delete'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const itemId = String(req.params.itemId || '').trim();
  try {
    const { data: existing } = await supabase.from('flash_sale_items').select('*').eq('id', itemId).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Flash sale item not found.' });

    const { error } = await supabase.from('flash_sale_items').delete().eq('id', itemId);
    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'flash_sales.item_removed',
      module: 'flash_sales',
      entityType: 'flash_sale_items',
      entityId: itemId,
      previousValues: existing,
      ...meta
    });

    return res.status(200).json({ success: true });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.delete('/flash-sales/:id', requireStaff('flash_sales', 'delete'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  const actor = (req as any).staffCtx as StaffUserContext;
  const id = String(req.params.id || '').trim();
  try {
    const { data: existing } = await supabase.from('flash_sales').select('*').eq('id', id).maybeSingle();
    if (!existing) return res.status(404).json({ success: false, error: 'Flash sale not found.' });

    const { error } = await supabase.from('flash_sales').delete().eq('id', id);
    if (error) throw error;

    const meta = extractRequestAuditMeta(req);
    await recordAdminAuditLog(supabase, {
      actor: { userId: actor.userId, email: actor.email, name: actor.name, role: actor.role },
      action: 'flash_sales.deleted',
      module: 'flash_sales',
      entityType: 'flash_sales',
      entityId: id,
      entityLabel: existing.title,
      previousValues: existing,
      ...meta
    });

    return res.status(200).json({ success: true });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

// =========================================================================
// SECURITY OVERVIEW TELEMETRY (Real Database Queries, No Mock Numbers)
// =========================================================================

router.get('/security/overview', requireStaff('security', 'view'), async (req, res) => {
  const supabase = (req as any).supabaseAdmin as SupabaseClient;
  try {
    const last24hIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const [
      { count: deniedCount },
      { count: suspendedCount },
      { count: failedVerificationsCount },
      { data: recentSecurityLogs },
      { data: securitySettingsRow }
    ] = await Promise.all([
      supabase
        .from('admin_audit_logs')
        .select('id', { count: 'exact', head: true })
        .in('status', ['denied', 'failed'])
        .gte('created_at', last24hIso),
      supabase
        .from('profiles')
        .select('id', { count: 'exact', head: true })
        .in('status', ['suspended', 'inactive']),
      supabase
        .from('pickup_verification_attempts')
        .select('id', { count: 'exact', head: true })
        .neq('outcome', 'verified')
        .gte('created_at', last24hIso),
      supabase
        .from('admin_audit_logs')
        .select('*')
        .in('module', ['auth', 'security', 'staff', 'settings'])
        .order('created_at', { ascending: false })
        .limit(15),
      supabase
        .from('store_settings')
        .select('config')
        .eq('section', 'security')
        .maybeSingle()
    ]);

    return res.status(200).json({
      success: true,
      overview: {
        deniedOrFailed24h: deniedCount || 0,
        suspendedStaffCount: suspendedCount || 0,
        failedPickupChecks24h: failedVerificationsCount || 0,
        integrations: getIntegrationStatusSummary(),
        securityPolicy: securitySettingsRow?.config || DEFAULT_SETTINGS_MAP.security.config,
        recentEvents: recentSecurityLogs || []
      }
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

export default router;
