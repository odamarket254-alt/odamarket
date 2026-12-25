import express from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  computeLookupCodeHash,
  ensureOrderPickupVerificationCode,
  extractOrderPickupMeta,
  maskPhoneNumber,
  maskPickupCodeForAudit,
  normalizePickupCodeInput,
  safeParseOrderNotes,
  verifyPickupCodeTimingSafe
} from './pickupCodeService.js';
import { sendOrderStatusEmailForOrder } from '../emailService.js';
import { sendSafeApiError, logServerError } from './apiErrorHandler.js';
import { CUSTOMER_MESSAGES } from '../src/lib/errorMapper.js';

const router = express.Router();

// Prevent CDN/browser caching on dynamic delivery & pickup API responses in production
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

export type VerificationOutcome =
  | 'Valid Order – Ready for Collection'
  | 'Invalid Order Code'
  | 'Order Not Found'
  | 'Payment Pending'
  | 'Parcel Not Yet Ready'
  | 'Wrong Pickup Location'
  | 'Already Collected'
  | 'Order Cancelled';

export interface PersonnelContext {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  phone: string | null;
  employee_code: string | null;
  pickup_point_id: string | null;
  status: 'pending_approval' | 'active' | 'inactive' | 'suspended';
  is_approved: boolean;
  suspension_reason?: string | null;
  pickup_point?: {
    id: string;
    name: string;
    code: string;
    city: string;
    address: string;
    phone?: string | null;
    operating_hours?: string | null;
    is_active: boolean;
  } | null;
}

export interface VerifiedParcelPreview {
  orderId: string;
  orderNumber: string;
  customerName: string;
  maskedPhone: string;
  items: Array<{
    name: string;
    quantity: number;
    image?: string | null;
  }>;
  itemCount: number;
  pickupPointId: string;
  pickupPointName: string;
  pickupPointAddress: string;
  orderDate: string;
  collectionEligibility: string;
  parcelStatus: string;
}

export interface VerifyPickupResult {
  valid: boolean;
  outcome: VerificationOutcome;
  reason: string;
  httpStatus?: number;
  parcel?: VerifiedParcelPreview;
  collectedAt?: string | null;
}

export interface CollectParcelResult {
  success: boolean;
  outcome: VerificationOutcome | 'Parcel Collected';
  message: string;
  httpStatus: number;
  auditRecord?: any;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADMIN_ALLOWED_ROLES = ['admin', 'super_admin', 'manager', 'moderator', 'support_agent'];

function cleanEnvValue(val?: string): string {
  return (val || '').trim().replace(/^["']|["']$/g, '').trim();
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminKey = '';

function getSupabaseAdmin(): SupabaseClient | null {
  const url = cleanEnvValue(
    process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  );
  const serviceKey = cleanEnvValue(
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY
  );
  if (!url || !serviceKey || url.includes('placeholder') || serviceKey.includes('placeholder')) {
    return null;
  }
  const cacheKey = `${url}::${serviceKey}`;
  if (cachedAdminClient && cachedAdminKey === cacheKey) {
    return cachedAdminClient;
  }
  cachedAdminClient = createClient(url, serviceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  });
  cachedAdminKey = cacheKey;
  return cachedAdminClient;
}

/**
 * Best-effort REST broadcast via Supabase Realtime (`httpSend`) so connected
 * delivery attendants and admins receive instant zero-refresh updates even in
 * stateless serverless deployments (Vercel) and before SQL publication is applied.
 */
export async function broadcastDeliveryHubUpdate(
  supabase: SupabaseClient,
  hubIds: Array<string | null | undefined>,
  payload: {
    type: string;
    orderId?: string;
    pickupPointId?: string | null;
    personnelId?: string;
    userId?: string;
  }
): Promise<void> {
  try {
    if (!supabase || typeof (supabase as any).channel !== 'function') return;

    const channelsToNotify = new Set<string>(['delivery-admin']);
    for (const rawId of hubIds) {
      const cleanId = typeof rawId === 'string' ? rawId.trim() : '';
      if (cleanId && UUID_REGEX.test(cleanId)) {
        channelsToNotify.add(`delivery-hub:${cleanId}`);
      }
    }

    const eventBody = {
      ...payload,
      timestamp: new Date().toISOString()
    };

    const sendTasks = Array.from(channelsToNotify).map(async (channelName) => {
      const channel: any = (supabase as any).channel(channelName);
      try {
        if (typeof channel?.httpSend === 'function') {
          await channel.httpSend('hub_update', eventBody, { timeout: 1200 });
        }
      } catch {
        // Non-fatal
      } finally {
        if (typeof (supabase as any).removeChannel === 'function') {
          void (supabase as any).removeChannel(channel).catch(() => {});
        }
      }
    });

    await Promise.race([
      Promise.allSettled(sendTasks),
      new Promise<void>((resolve) => setTimeout(resolve, 1300))
    ]);
  } catch {
    // Non-fatal: UI also has postgres_changes + live polling fallback
  }
}

const TOKEN_AUTH_CACHE_TTL_MS = 15_000;
const verifiedAuthUserCache = new Map<string, { user: any; expiresAt: number }>();
const lastActiveTouchCache = new Map<string, number>();

async function getVerifiedAuthUser(supabase: SupabaseClient, token: string): Promise<any | null> {
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  const cached = verifiedAuthUserCache.get(tokenHash);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }

  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    verifiedAuthUserCache.delete(tokenHash);
    return null;
  }

  if (verifiedAuthUserCache.size > 500) {
    verifiedAuthUserCache.clear();
  }
  verifiedAuthUserCache.set(tokenHash, { user, expiresAt: now + TOKEN_AUTH_CACHE_TTL_MS });
  return user;
}

function isMissingRelationOrColumnError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || err.details || '').toLowerCase();
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('could not find the table')
  );
}

const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    errorCode: 'RATE_LIMITED',
    error: 'Too many verification attempts. Please wait a few minutes and try again.'
  }
});

async function requireAdminContext(
  req: express.Request,
  res: express.Response
): Promise<{ supabase: SupabaseClient; adminUser: { id: string; email: string; name: string; role: string } } | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, errorCode: 'SESSION_EXPIRED', error: CUSTOMER_MESSAGES.sessionExpired });
    return null;
  }
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ success: false, error: 'Database service unavailable.' });
    return null;
  }

  const user = await getVerifiedAuthUser(supabase, token);
  if (!user) {
    res.status(401).json({ success: false, errorCode: 'SESSION_EXPIRED', error: CUSTOMER_MESSAGES.sessionExpired });
    return null;
  }
  if (user.app_metadata?.is_deleted || user.user_metadata?.is_deleted) {
    res.status(403).json({ success: false, errorCode: 'ACCOUNT_DEACTIVATED', error: CUSTOMER_MESSAGES.accountDeactivated });
    return null;
  }

  const { data: profile, error: profErr } = await supabase
    .from('profiles')
    .select('id, role, first_name, last_name, email')
    .eq('id', user.id)
    .maybeSingle();

  const role = String(profile?.role || '').toLowerCase();
  if (profErr || !profile || !ADMIN_ALLOWED_ROLES.includes(role)) {
    res.status(403).json({ success: false, errorCode: 'FORBIDDEN', error: CUSTOMER_MESSAGES.unauthorized });
    return null;
  }

  const name =
    `${profile.first_name || ''} ${profile.last_name || ''}`.trim() ||
    String(user.user_metadata?.full_name || '').trim() ||
    profile.email ||
    user.email ||
    'Administrator';

  return {
    supabase,
    adminUser: {
      id: user.id,
      email: profile.email || user.email || '',
      name,
      role
    }
  };
}

async function requireDeliveryPersonnelContext(
  req: express.Request,
  res: express.Response,
  options: { requireAssignedPickupPoint?: boolean } = {}
): Promise<{ supabase: SupabaseClient; personnel: PersonnelContext } | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, errorCode: 'SESSION_EXPIRED', error: CUSTOMER_MESSAGES.sessionExpired });
    return null;
  }
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    res.status(500).json({ success: false, error: 'Database service unavailable.' });
    return null;
  }

  const user = await getVerifiedAuthUser(supabase, token);
  if (!user) {
    res.status(401).json({ success: false, errorCode: 'SESSION_EXPIRED', error: CUSTOMER_MESSAGES.sessionExpired });
    return null;
  }
  if (user.app_metadata?.is_deleted || user.user_metadata?.is_deleted) {
    res.status(403).json({ success: false, errorCode: 'ACCOUNT_DEACTIVATED', error: CUSTOMER_MESSAGES.accountDeactivated });
    return null;
  }

  let personnelRow: any = null;
  let dpErr: any = null;

  // Fetch personnel + linked pickup_point in 1 roundtrip when FK relationship exists
  const joinedRes = await supabase
    .from('delivery_personnel')
    .select('*, pickup_point:pickup_points(id, name, code, city, address, phone, operating_hours, is_active)')
    .eq('user_id', user.id)
    .maybeSingle();

  if (joinedRes.error) {
    const plainRes = await supabase
      .from('delivery_personnel')
      .select('*')
      .eq('user_id', user.id)
      .maybeSingle();
    personnelRow = plainRes.data;
    dpErr = plainRes.error;
  } else {
    personnelRow = joinedRes.data;
    dpErr = joinedRes.error;
  }

  if (dpErr) {
    if (isMissingRelationOrColumnError(dpErr)) {
      res.status(503).json({
        success: false,
        errorCode: 'MIGRATION_REQUIRED',
        error: 'Pickup & Delivery database tables have not been initialized yet. Please contact an administrator.'
      });
      return null;
    }
    res.status(500).json({ success: false, error: 'Failed to load personnel credentials.' });
    return null;
  }

  if (!personnelRow) {
    res.status(403).json({
      success: false,
      errorCode: 'FORBIDDEN',
      error: 'You are not registered as authorized delivery personnel.'
    });
    return null;
  }

  if (personnelRow.status === 'suspended' || personnelRow.status === 'inactive') {
    res.status(403).json({
      success: false,
      errorCode: 'ACCOUNT_SUSPENDED',
      error: `Your delivery personnel account is currently ${personnelRow.status}.${personnelRow.suspension_reason ? ` Reason: ${personnelRow.suspension_reason}` : ' Please contact an administrator.'}`
    });
    return null;
  }

  if (!personnelRow.is_approved || personnelRow.status !== 'active') {
    res.status(403).json({
      success: false,
      errorCode: 'ACCOUNT_PENDING_APPROVAL',
      error: 'Your delivery personnel account has not been approved yet.'
    });
    return null;
  }

  let pickupPoint: PersonnelContext['pickup_point'] = Array.isArray(personnelRow.pickup_point)
    ? (personnelRow.pickup_point[0] || null)
    : (personnelRow.pickup_point || null);

  if (!pickupPoint && personnelRow.pickup_point_id) {
    const { data: hub } = await supabase
      .from('pickup_points')
      .select('id, name, code, city, address, phone, operating_hours, is_active')
      .eq('id', personnelRow.pickup_point_id)
      .maybeSingle();
    if (hub) {
      pickupPoint = hub;
    }
  }

  if (options.requireAssignedPickupPoint !== false && (!personnelRow.pickup_point_id || !pickupPoint)) {
    res.status(403).json({
      success: false,
      errorCode: 'NO_PICKUP_POINT',
      error: 'No pickup point is assigned to your account. Please ask an administrator to assign your pickup location.'
    });
    return null;
  }

  if (options.requireAssignedPickupPoint !== false && pickupPoint && !pickupPoint.is_active) {
    res.status(403).json({
      success: false,
      errorCode: 'PICKUP_POINT_INACTIVE',
      error: 'Your assigned pickup point is currently inactive.'
    });
    return null;
  }

  // Throttle last_active_at updates to at most once every 5 minutes per personnel ID
  const nowMs = Date.now();
  const lastTouched = lastActiveTouchCache.get(personnelRow.id) || 0;
  if (nowMs - lastTouched > 5 * 60 * 1000) {
    lastActiveTouchCache.set(personnelRow.id, nowMs);
    void supabase
      .from('delivery_personnel')
      .update({ last_active_at: new Date().toISOString() })
      .eq('id', personnelRow.id)
      .then(() => {});
  }

  return {
    supabase,
    personnel: {
      ...personnelRow,
      pickup_point: pickupPoint
    }
  };
}

function buildBuyerContactFromProfileAndOrder(
  profile: any | null,
  order: any
): { exists: boolean; customerName: string; phone: string } {
  const parsedNotes = safeParseOrderNotes(order?.notes);
  let customerName = '';
  let phone = '';
  let exists = false;

  if (profile) {
    exists = true;
    customerName =
      String(profile.full_name || '').trim() ||
      `${profile.first_name || ''} ${profile.last_name || ''}`.trim();
    phone = String(profile.phone_number || profile.phone || '').trim();
  }

  if (!customerName && parsedNotes?.contactDetails?.fullName) {
    customerName = String(parsedNotes.contactDetails.fullName).trim();
    exists = true;
  }
  if (!customerName && parsedNotes?.shippingDetails?.recipientName) {
    customerName = String(parsedNotes.shippingDetails.recipientName).trim();
    exists = true;
  }
  if (!customerName && order?.customer_name) {
    customerName = String(order.customer_name).trim();
    exists = true;
  }

  if (!phone) {
    phone = String(
      parsedNotes?.contactDetails?.userPhone ||
      parsedNotes?.shippingDetails?.recipientPhone ||
      order?.payment_phone ||
      order?.customer_phone ||
      ''
    ).trim();
  }

  return {
    exists: exists || Boolean(order?.user_id),
    customerName: customerName || 'Registered Customer',
    phone
  };
}

async function resolveBuyerContactSummary(
  supabase: SupabaseClient,
  order: any
): Promise<{ exists: boolean; customerName: string; phone: string }> {
  let profile: any = null;
  if (order?.user_id) {
    const { data } = await supabase
      .from('profiles')
      .select('id, first_name, last_name, phone_number')
      .eq('id', order.user_id)
      .maybeSingle();
    profile = data;
  }
  return buildBuyerContactFromProfileAndOrder(profile, order);
}

async function resolveBuyerContactsBatch(
  supabase: SupabaseClient,
  orders: any[]
): Promise<Map<string, { exists: boolean; customerName: string; phone: string }>> {
  const result = new Map<string, { exists: boolean; customerName: string; phone: string }>();
  if (!orders || orders.length === 0) return result;

  const uniqueUserIds = Array.from(
    new Set(orders.map((o) => o?.user_id).filter((id): id is string => typeof id === 'string' && id.length > 0))
  );

  const profileMap = new Map<string, any>();
  if (uniqueUserIds.length > 0) {
    // Query profiles in chunks of 200 to prevent URL length limits while avoiding N+1 queries
    const chunkPromises: Promise<void>[] = [];
    for (let i = 0; i < uniqueUserIds.length; i += 200) {
      const slice = uniqueUserIds.slice(i, i + 200);
      chunkPromises.push(
        Promise.resolve(
          supabase
            .from('profiles')
            .select('id, first_name, last_name, phone_number')
            .in('id', slice)
        ).then(({ data }) => {
          for (const p of data || []) {
            if (p?.id) profileMap.set(p.id, p);
          }
        })
      );
    }
    await Promise.all(chunkPromises);
  }

  for (const order of orders) {
    const profile = order?.user_id ? profileMap.get(order.user_id) || null : null;
    result.set(order.id, buildBuyerContactFromProfileAndOrder(profile, order));
  }

  return result;
}

function isOrderReadyForCollection(order: any): boolean {
  const meta = extractOrderPickupMeta(order);
  if (meta.collectionStatus === 'ready_for_collection') return true;
  const notes = safeParseOrderNotes(order?.notes);
  const subStatus = String(notes?.sub_status || '').toLowerCase().trim();
  const status = String(order?.status || '').toLowerCase().trim();
  return (
    subStatus === 'ready_for_pickup' ||
    subStatus === 'ready' ||
    status === 'ready_for_pickup'
  );
}

function isOrderAlreadyCollected(order: any): boolean {
  const meta = extractOrderPickupMeta(order);
  const status = String(order?.status || '').toLowerCase().trim();
  const notes = safeParseOrderNotes(order?.notes);
  const subStatus = String(notes?.sub_status || '').toLowerCase().trim();
  return Boolean(
    meta.collectedAt ||
    meta.usedAt ||
    meta.collectionStatus === 'collected' ||
    status === 'delivered' ||
    subStatus === 'delivered'
  );
}

function isOrderCancelled(order: any): boolean {
  const meta = extractOrderPickupMeta(order);
  const status = String(order?.status || '').toLowerCase().trim();
  const notes = safeParseOrderNotes(order?.notes);
  const subStatus = String(notes?.sub_status || '').toLowerCase().trim();
  return (
    status === 'cancelled' ||
    status === 'refunded' ||
    subStatus === 'cancelled' ||
    subStatus === 'refunded' ||
    meta.collectionStatus === 'cancelled'
  );
}

async function logVerificationAttempt(
  supabase: SupabaseClient,
  params: {
    personnel: PersonnelContext;
    submittedOrderRef?: string | null;
    submittedCode?: string | null;
    orderId?: string | null;
    outcome: string;
    reason: string;
    ipAddress?: string | null;
    userAgent?: string | null;
  }
): Promise<void> {
  try {
    await supabase.from('pickup_verification_attempts').insert({
      delivery_personnel_id: params.personnel.id,
      user_id: params.personnel.user_id,
      pickup_point_id: params.personnel.pickup_point_id,
      submitted_order_ref: params.submittedOrderRef ? String(params.submittedOrderRef).slice(0, 64) : null,
      submitted_code_masked: params.submittedCode ? maskPickupCodeForAudit(params.submittedCode) : null,
      order_id: params.orderId || null,
      outcome: params.outcome,
      reason: params.reason,
      ip_address: params.ipAddress || null,
      user_agent: params.userAgent ? String(params.userAgent).slice(0, 255) : null
    });
  } catch {
    // Non-fatal if audit table insert fails
  }
}

/**
 * Pure server-side 9-point verification engine.
 * Exported so both HTTP endpoints and automated tests execute the exact same verification logic.
 */
export async function verifyOrderPickupCodeService(
  supabase: SupabaseClient,
  personnel: PersonnelContext,
  input: { pickupCode: string; orderReference?: string },
  auditMeta: { ipAddress?: string; userAgent?: string; skipAuditLog?: boolean } = {}
): Promise<VerifyPickupResult> {
  if (!personnel.is_approved || personnel.status !== 'active' || !personnel.pickup_point_id) {
    return {
      valid: false,
      outcome: 'Invalid Order Code',
      reason: 'Personnel account is not active, approved, or assigned to a pickup point.',
      httpStatus: 403
    };
  }

  const rawCode = String(input.pickupCode || '').trim();
  const rawOrderRef = String(input.orderReference || '').trim();

  if (!rawCode) {
    return {
      valid: false,
      outcome: 'Invalid Order Code',
      reason: 'Please enter the customer pickup verification code.',
      httpStatus: 400
    };
  }

  // Check recent brute-force failure threshold per personnel (12 failed invalid codes in last 10 mins)
  try {
    const tenMinsAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data: recentFailures } = await supabase
      .from('pickup_verification_attempts')
      .select('id')
      .eq('delivery_personnel_id', personnel.id)
      .eq('outcome', 'Invalid Order Code')
      .gte('created_at', tenMinsAgo);

    if (Array.isArray(recentFailures) && recentFailures.length >= 12) {
      return {
        valid: false,
        outcome: 'Invalid Order Code',
        reason: 'Too many consecutive failed code checks. Verification is temporarily paused for security.',
        httpStatus: 429
      };
    }
  } catch {
    // Ignore if audit query unavailable
  }

  const normalizedCode = normalizePickupCodeInput(rawCode);
  let order: any = null;

  // Step 1: Locate Order
  if (rawOrderRef) {
    if (UUID_REGEX.test(rawOrderRef)) {
      const { data } = await supabase
        .from('orders')
        .select('*')
        .eq('id', rawOrderRef)
        .maybeSingle();
      order = data;
    } else {
      const { data } = await supabase
        .from('orders')
        .select('*')
        .ilike('order_number', rawOrderRef)
        .maybeSingle();
      order = data;
    }

    if (!order) {
      const res: VerifyPickupResult = {
        valid: false,
        outcome: 'Order Not Found',
        reason: `No order found matching reference "${rawOrderRef}".`,
        httpStatus: 404
      };
      if (!auditMeta.skipAuditLog) {
        await logVerificationAttempt(supabase, {
          personnel,
          submittedOrderRef: rawOrderRef,
          submittedCode: rawCode,
          outcome: res.outcome,
          reason: res.reason,
          ...auditMeta
        });
      }
      return res;
    }
  } else {
    // Lookup directly by HMAC code hash
    const lookupHash = computeLookupCodeHash(normalizedCode);
    const { data: byHash } = await supabase
      .from('orders')
      .select('*')
      .eq('pickup_code_hash', lookupHash)
      .maybeSingle();

    order = byHash;

    // If user typed an ODA-XXXXXXXX order reference into the pickup code field alone, signal Order Not Found cleanly
    if (!order && normalizedCode.startsWith('ODA')) {
      const formattedRef = `ODA-${normalizedCode.slice(3)}`;
      const { data: byRef } = await supabase
        .from('orders')
        .select('*')
        .ilike('order_number', formattedRef)
        .maybeSingle();
      if (!byRef) {
        const res: VerifyPickupResult = {
          valid: false,
          outcome: 'Order Not Found',
          reason: 'No order matching that reference was found.',
          httpStatus: 404
        };
        if (!auditMeta.skipAuditLog) {
          await logVerificationAttempt(supabase, {
            personnel,
            submittedOrderRef: rawCode,
            submittedCode: rawCode,
            outcome: res.outcome,
            reason: res.reason,
            ...auditMeta
          });
        }
        return res;
      }
      // They entered order number without pickup code
      const res: VerifyPickupResult = {
        valid: false,
        outcome: 'Invalid Order Code',
        reason: 'Please enter the Parcel Pickup Verification Code (e.g. PKP-XXXX-XXXX) from the confirmation email, not just the order number.',
        httpStatus: 400
      };
      if (!auditMeta.skipAuditLog) {
        await logVerificationAttempt(supabase, {
          personnel,
          submittedOrderRef: formattedRef,
          submittedCode: rawCode,
          orderId: byRef.id,
          outcome: res.outcome,
          reason: res.reason,
          ...auditMeta
        });
      }
      return res;
    }

    if (!order) {
      const res: VerifyPickupResult = {
        valid: false,
        outcome: 'Invalid Order Code',
        reason: 'The verification code does not match any active or recorded ODA Market order.',
        httpStatus: 400
      };
      if (!auditMeta.skipAuditLog) {
        await logVerificationAttempt(supabase, {
          personnel,
          submittedCode: rawCode,
          outcome: res.outcome,
          reason: res.reason,
          ...auditMeta
        });
      }
      return res;
    }
  }

  const meta = extractOrderPickupMeta(order);

  // Step 2: Check code authenticity & match (even before exposing anything about the order!)
  if (rawOrderRef) {
    // When order was located by order reference, verify code hash matches this order's hash
    const isCodeAuthentic = meta.hash
      ? verifyPickupCodeTimingSafe(rawCode, meta.salt, meta.hash)
      : false;

    if (!isCodeAuthentic) {
      const res: VerifyPickupResult = {
        valid: false,
        outcome: 'Invalid Order Code',
        reason: 'The pickup verification code provided does not match this order.',
        httpStatus: 400
      };
      if (!auditMeta.skipAuditLog) {
        await logVerificationAttempt(supabase, {
          personnel,
          submittedOrderRef: rawOrderRef,
          submittedCode: rawCode,
          orderId: order.id,
          outcome: res.outcome,
          reason: res.reason,
          ...auditMeta
        });
      }
      return res;
    }
  } else {
    // Double-check timing-safe verification on code-matched order
    const isCodeAuthentic = verifyPickupCodeTimingSafe(rawCode, meta.salt, meta.hash);
    if (!isCodeAuthentic) {
      const res: VerifyPickupResult = {
        valid: false,
        outcome: 'Invalid Order Code',
        reason: 'Invalid pickup verification code.',
        httpStatus: 400
      };
      if (!auditMeta.skipAuditLog) {
        await logVerificationAttempt(supabase, {
          personnel,
          submittedCode: rawCode,
          orderId: order.id,
          outcome: res.outcome,
          reason: res.reason,
          ...auditMeta
        });
      }
      return res;
    }
  }

  // Step 3: Check Cancelled status
  if (isOrderCancelled(order)) {
    const res: VerifyPickupResult = {
      valid: false,
      outcome: 'Order Cancelled',
      reason: 'This order has been cancelled and cannot be released for collection.',
      httpStatus: 409
    };
    if (!auditMeta.skipAuditLog) {
      await logVerificationAttempt(supabase, {
        personnel,
        submittedOrderRef: rawOrderRef || order.order_number,
        submittedCode: rawCode,
        orderId: order.id,
        outcome: res.outcome,
        reason: res.reason,
        ...auditMeta
      });
    }
    return res;
  }

  // Step 4: Check Already Collected / Invalidated Code
  if (isOrderAlreadyCollected(order) || Boolean(meta.invalidatedAt)) {
    const res: VerifyPickupResult = {
      valid: false,
      outcome: 'Already Collected',
      reason: 'This parcel has already been collected and its verification code has been permanently invalidated.',
      httpStatus: 409,
      collectedAt: meta.collectedAt || meta.usedAt || null
    };
    if (!auditMeta.skipAuditLog) {
      await logVerificationAttempt(supabase, {
        personnel,
        submittedOrderRef: rawOrderRef || order.order_number,
        submittedCode: rawCode,
        orderId: order.id,
        outcome: res.outcome,
        reason: res.reason,
        ...auditMeta
      });
    }
    return res;
  }

  // Step 5: Check Correct Pickup Point Assignment
  if (!meta.pickupPointId || meta.pickupPointId !== personnel.pickup_point_id) {
    const res: VerifyPickupResult = {
      valid: false,
      outcome: 'Wrong Pickup Location',
      reason: meta.pickupPointId
        ? 'This parcel is assigned to a different ODA Market pickup location and cannot be released here.'
        : 'This order is not assigned to your pickup point.',
      httpStatus: 403
    };
    if (!auditMeta.skipAuditLog) {
      await logVerificationAttempt(supabase, {
        personnel,
        submittedOrderRef: rawOrderRef || order.order_number,
        submittedCode: rawCode,
        orderId: order.id,
        outcome: res.outcome,
        reason: res.reason,
        ...auditMeta
      });
    }
    return res;
  }

  // Step 6: Check Payment Requirements Satisfied
  const paymentLower = String(order.payment_status || '').toLowerCase().trim();
  if (paymentLower !== 'success') {
    const res: VerifyPickupResult = {
      valid: false,
      outcome: 'Payment Pending',
      reason: `Payment for this order is currently "${order.payment_status || 'pending'}". Parcels cannot be released until payment is confirmed.`,
      httpStatus: 402
    };
    if (!auditMeta.skipAuditLog) {
      await logVerificationAttempt(supabase, {
        personnel,
        submittedOrderRef: rawOrderRef || order.order_number,
        submittedCode: rawCode,
        orderId: order.id,
        outcome: res.outcome,
        reason: res.reason,
        ...auditMeta
      });
    }
    return res;
  }

  // Step 7: Check Parcel Ready for Collection
  if (!isOrderReadyForCollection(order)) {
    const res: VerifyPickupResult = {
      valid: false,
      outcome: 'Parcel Not Yet Ready',
      reason: 'This order is paid and confirmed, but has not yet been marked as Ready for Collection.',
      httpStatus: 409
    };
    if (!auditMeta.skipAuditLog) {
      await logVerificationAttempt(supabase, {
        personnel,
        submittedOrderRef: rawOrderRef || order.order_number,
        submittedCode: rawCode,
        orderId: order.id,
        outcome: res.outcome,
        reason: res.reason,
        ...auditMeta
      });
    }
    return res;
  }

  // Step 8: Check Associated Buyer Identity
  const buyer = await resolveBuyerContactSummary(supabase, order);
  if (!buyer.exists) {
    const res: VerifyPickupResult = {
      valid: false,
      outcome: 'Invalid Order Code',
      reason: 'Unable to verify associated buyer record for this order.',
      httpStatus: 400
    };
    if (!auditMeta.skipAuditLog) {
      await logVerificationAttempt(supabase, {
        personnel,
        submittedOrderRef: rawOrderRef || order.order_number,
        submittedCode: rawCode,
        orderId: order.id,
        outcome: res.outcome,
        reason: res.reason,
        ...auditMeta
      });
    }
    return res;
  }

  // Step 9: Load limited parcel items (product names/quantities only, no payment tokens)
  const { data: orderItems } = await supabase
    .from('order_items')
    .select('product_name, quantity, product_image')
    .eq('order_id', order.id);

  const items = (orderItems || []).map((i: any) => ({
    name: String(i.product_name || 'Parcel Item'),
    quantity: Number(i.quantity) || 1,
    image: i.product_image || null
  }));
  const itemCount = items.reduce((sum: number, i: any) => sum + i.quantity, 0);

  const pickupPointName = personnel.pickup_point?.name || 'Assigned Pickup Hub';
  const pickupPointAddress = personnel.pickup_point
    ? [personnel.pickup_point.address, personnel.pickup_point.city].filter(Boolean).join(', ')
    : '';

  const parcel: VerifiedParcelPreview = {
    orderId: order.id,
    orderNumber: order.order_number || `ODA-${String(order.id).slice(0, 8).toUpperCase()}`,
    customerName: buyer.customerName,
    maskedPhone: maskPhoneNumber(buyer.phone),
    items,
    itemCount,
    pickupPointId: personnel.pickup_point_id,
    pickupPointName,
    pickupPointAddress,
    orderDate: order.created_at || new Date().toISOString(),
    collectionEligibility: 'Eligible for Collection',
    parcelStatus: 'Ready for Collection'
  };

  if (!auditMeta.skipAuditLog) {
    await logVerificationAttempt(supabase, {
      personnel,
      submittedOrderRef: parcel.orderNumber,
      submittedCode: rawCode,
      orderId: order.id,
      outcome: 'Valid Order – Ready for Collection',
      reason: 'Order & pickup code verified; awaiting receiver identity confirmation.',
      ...auditMeta
    });
  }

  return {
    valid: true,
    outcome: 'Valid Order – Ready for Collection',
    reason: 'Order and pickup code verified. Verify receiver name and masked phone before releasing parcel.',
    httpStatus: 200,
    parcel
  };
}

/**
 * Atomic Parcel Handover Service.
 * Prevents duplicate/concurrent collection, invalidates pickup code permanently,
 * writes immutable parcel_collection_audits row, and sends buyer/admin notifications.
 */
export async function confirmParcelHandoverService(
  supabase: SupabaseClient,
  personnel: PersonnelContext,
  input: {
    orderId: string;
    pickupCode: string;
    receiverIdentityConfirmed: boolean;
    handoverNotes?: string;
  },
  auditMeta: { ipAddress?: string; userAgent?: string } = {}
): Promise<CollectParcelResult> {
  if (!input.receiverIdentityConfirmed) {
    return {
      success: false,
      outcome: 'Invalid Order Code',
      message: 'Please confirm that the receiver identity matches the registered buyer details before completing handover.',
      httpStatus: 400
    };
  }

  if (!input.orderId || !UUID_REGEX.test(String(input.orderId).trim())) {
    return {
      success: false,
      outcome: 'Order Not Found',
      message: 'Valid order ID is required.',
      httpStatus: 400
    };
  }

  const orderId = String(input.orderId).trim();

  // Re-run all 9 server checks right before collection
  const verifyResult = await verifyOrderPickupCodeService(
    supabase,
    personnel,
    { pickupCode: input.pickupCode, orderReference: orderId },
    { ...auditMeta, skipAuditLog: true }
  );

  if (!verifyResult.valid || !verifyResult.parcel) {
    await logVerificationAttempt(supabase, {
      personnel,
      submittedOrderRef: orderId,
      submittedCode: input.pickupCode,
      orderId,
      outcome: verifyResult.outcome,
      reason: `Handover rejected: ${verifyResult.reason}`,
      ...auditMeta
    });
    return {
      success: false,
      outcome: verifyResult.outcome,
      message: verifyResult.reason,
      httpStatus: verifyResult.httpStatus || 409
    };
  }

  // Load current notes so we merge sub_status cleanly without losing historical metadata
  const { data: currentOrder } = await supabase
    .from('orders')
    .select('id, user_id, order_number, notes')
    .eq('id', orderId)
    .maybeSingle();

  if (!currentOrder) {
    return {
      success: false,
      outcome: 'Order Not Found',
      message: 'Order no longer exists.',
      httpStatus: 404
    };
  }

  const nowIso = new Date().toISOString();
  const parsedNotes = safeParseOrderNotes(currentOrder.notes);
  const nextNotes = {
    ...parsedNotes,
    sub_status: 'delivered',
    _pickup_meta: {
      ...(parsedNotes._pickup_meta || {}),
      collection_status: 'collected',
      used_at: nowIso,
      invalidated_at: nowIso,
      collected_at: nowIso,
      collected_by_personnel_id: personnel.id,
      ciphertext: null
    }
  };

  // Atomic conditional update: succeeds ONLY if collected_at & pickup_code_used_at are still NULL
  const { data: claimedOrder, error: updateErr } = await supabase
    .from('orders')
    .update({
      status: 'delivered',
      pickup_collection_status: 'collected',
      pickup_code_used_at: nowIso,
      pickup_code_invalidated_at: nowIso,
      pickup_code_ciphertext: null,
      collected_at: nowIso,
      collected_by_personnel_id: personnel.id,
      collection_pickup_point_id: personnel.pickup_point_id,
      notes: JSON.stringify(nextNotes),
      updated_at: nowIso
    })
    .eq('id', orderId)
    .is('collected_at', null)
    .is('pickup_code_used_at', null)
    .eq('pickup_point_id', personnel.pickup_point_id!)
    .eq('payment_status', 'success')
    .neq('status', 'cancelled')
    .select('id, order_number, user_id')
    .maybeSingle();

  if (updateErr) {
    logServerError('error', updateErr, { operation: 'order_update', orderId, userId: personnel.user_id });
    return {
      success: false,
      outcome: 'Already Collected',
      message: 'Could not finalize parcel handover due to a database state conflict.',
      httpStatus: 409
    };
  }

  if (!claimedOrder) {
    await logVerificationAttempt(supabase, {
      personnel,
      submittedOrderRef: verifyResult.parcel.orderNumber,
      submittedCode: input.pickupCode,
      orderId,
      outcome: 'Already Collected',
      reason: 'Concurrent or duplicate handover attempt blocked atomically.',
      ...auditMeta
    });
    return {
      success: false,
      outcome: 'Already Collected',
      message: 'This parcel was already collected or updated by another request.',
      httpStatus: 409
    };
  }

  // Insert immutable audit log entry (UNIQUE on order_id also prevents race conditions at DB level)
  const { data: auditRow, error: auditErr } = await supabase
    .from('parcel_collection_audits')
    .insert({
      order_id: orderId,
      order_reference: verifyResult.parcel.orderNumber,
      delivery_personnel_id: personnel.id,
      attendant_name: personnel.full_name,
      pickup_point_id: personnel.pickup_point_id!,
      pickup_point_name: verifyResult.parcel.pickupPointName,
      verification_method: 'email_pickup_code',
      receiver_name: verifyResult.parcel.customerName,
      masked_phone: verifyResult.parcel.maskedPhone,
      receiver_identity_confirmed: true,
      notes: input.handoverNotes ? String(input.handoverNotes).trim().slice(0, 500) : null,
      collected_at: nowIso
    })
    .select('*')
    .single();

  if (auditErr) {
    if (String(auditErr.code || '') === '23505') {
      return {
        success: false,
        outcome: 'Already Collected',
        message: 'This parcel has already been recorded as collected.',
        httpStatus: 409
      };
    }
    logServerError('warn', auditErr, { operation: 'order_update', orderId });
  }

  await logVerificationAttempt(supabase, {
    personnel,
    submittedOrderRef: verifyResult.parcel.orderNumber,
    submittedCode: input.pickupCode,
    orderId,
    outcome: 'Parcel Collected',
    reason: `Handed over to ${verifyResult.parcel.customerName} (${verifyResult.parcel.maskedPhone}) at ${verifyResult.parcel.pickupPointName}.`,
    ...auditMeta
  });

  // Notify buyer and admins in-app (non-fatal)
  try {
    const notifTasks: PromiseLike<any>[] = [];
    if (claimedOrder.user_id) {
      notifTasks.push(
        supabase.from('notifications').insert({
          user_id: claimedOrder.user_id,
          order_id: orderId,
          title: 'Parcel Collected',
          message: `Your order ${verifyResult.parcel.orderNumber} was collected at ${verifyResult.parcel.pickupPointName}. Thank you for shopping with ODA Market.`,
          type: `order_status:delivered:${orderId}`,
          is_read: false
        })
      );
    }

    const { data: nonCustomer } = await supabase
      .from('profiles')
      .select('id, role')
      .neq('role', 'customer')
      .limit(200);
    const adminIds = (nonCustomer || [])
      .filter((p: any) => ADMIN_ALLOWED_ROLES.includes(String(p.role || '').toLowerCase()))
      .map((p: any) => p.id);
    if (adminIds.length > 0) {
      notifTasks.push(
        supabase.from('notifications').insert(
          adminIds.map((adminId) => ({
            user_id: adminId,
            order_id: orderId,
            title: 'Parcel Handed Over',
            message: `Order ${verifyResult.parcel!.orderNumber} collected at ${verifyResult.parcel!.pickupPointName} (Verified by ${personnel.full_name}).`,
            type: `admin_parcel_collected:${orderId}`,
            is_read: false
          }))
        )
      );
    }

    if (notifTasks.length > 0) {
      await Promise.allSettled(notifTasks);
    }
  } catch {
    // Non-fatal
  }

  // Send delivered confirmation email via existing emailService
  void sendOrderStatusEmailForOrder(orderId, 'order_delivered').catch(() => {});

  // Push realtime update to this pickup hub and admin monitors
  await broadcastDeliveryHubUpdate(supabase, [personnel.pickup_point_id], {
    type: 'parcel_collected',
    orderId,
    pickupPointId: personnel.pickup_point_id,
    personnelId: personnel.id
  });

  return {
    success: true,
    outcome: 'Parcel Collected',
    message: `Parcel ${verifyResult.parcel.orderNumber} handed over and pickup code permanently invalidated.`,
    httpStatus: 200,
    auditRecord: auditRow || {
      order_id: orderId,
      order_reference: verifyResult.parcel.orderNumber,
      attendant_name: personnel.full_name,
      pickup_point_name: verifyResult.parcel.pickupPointName,
      receiver_name: verifyResult.parcel.customerName,
      masked_phone: verifyResult.parcel.maskedPhone,
      collected_at: nowIso
    }
  };
}

function projectSafeOrderForPersonnel(order: any, items: any[], buyer: { customerName: string; phone: string }, hubName: string) {
  const ready = isOrderReadyForCollection(order);
  const collected = isOrderAlreadyCollected(order);
  const cancelled = isOrderCancelled(order);
  const paid = String(order.payment_status || '').toLowerCase() === 'success';
  const meta = extractOrderPickupMeta(order);

  let collectionStatus = 'Awaiting Readiness';
  if (cancelled) collectionStatus = 'Cancelled';
  else if (collected) collectionStatus = 'Collected';
  else if (!paid) collectionStatus = 'Payment Pending';
  else if (ready) collectionStatus = 'Ready for Collection';

  return {
    id: order.id,
    orderNumber: order.order_number || `ODA-${String(order.id).slice(0, 8).toUpperCase()}`,
    customerName: buyer.customerName,
    maskedPhone: maskPhoneNumber(buyer.phone),
    pickupPointName: hubName,
    orderDate: order.created_at,
    collectedAt: meta.collectedAt || meta.usedAt || null,
    paymentSatisfied: paid,
    isReady: ready,
    isCollected: collected,
    isCancelled: cancelled,
    collectionStatus,
    items: (items || []).map((i: any) => ({
      name: String(i.product_name || 'Parcel Item'),
      quantity: Number(i.quantity) || 1,
      image: i.product_image || null
    }))
  };
}

// ============================================================================
// PUBLIC ROUTES (Checkout Pickup Point List)
// ============================================================================

router.get('/pickup-points/public', async (_req, res) => {
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) return res.status(200).json({ success: true, pickupPoints: [] });

    const { data, error } = await supabase
      .from('pickup_points')
      .select('id, name, code, city, address, operating_hours')
      .eq('is_active', true)
      .order('city', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      if (isMissingRelationOrColumnError(error)) {
        return res.status(200).json({ success: true, pickupPoints: [] });
      }
      throw error;
    }

    return res.status(200).json({ success: true, pickupPoints: data || [] });
  } catch {
    return res.status(200).json({ success: true, pickupPoints: [] });
  }
});

// ============================================================================
// DELIVERY PERSONNEL AUTHENTICATED ROUTES
// ============================================================================

async function loadOverviewForHub(supabase: SupabaseClient, hubId: string) {
  const [
    { data: orders, error: ordersErr },
    { data: recentAudits }
  ] = await Promise.all([
    supabase
      .from('orders')
      .select('id, status, payment_status, pickup_collection_status, collected_at, pickup_code_used_at, notes')
      .eq('pickup_point_id', hubId)
      .order('created_at', { ascending: false })
      .limit(400),
    supabase
      .from('parcel_collection_audits')
      .select('id, order_id, order_reference, attendant_name, pickup_point_name, receiver_name, masked_phone, verification_method, collected_at')
      .eq('pickup_point_id', hubId)
      .order('collected_at', { ascending: false })
      .limit(8)
  ]);

  if (ordersErr) throw ordersErr;

  let totalAssigned = 0;
  let pendingCollections = 0;
  let collectedParcels = 0;
  let awaitingPickup = 0;

  for (const o of orders || []) {
    if (isOrderCancelled(o)) continue;
    totalAssigned += 1;
    if (isOrderAlreadyCollected(o)) {
      collectedParcels += 1;
    } else if (String(o.payment_status || '').toLowerCase() === 'success' && isOrderReadyForCollection(o)) {
      pendingCollections += 1;
    } else {
      awaitingPickup += 1;
    }
  }

  return {
    stats: {
      totalAssigned,
      pendingCollections,
      collectedParcels,
      awaitingPickup
    },
    recentActivities: recentAudits || []
  };
}

function serializePersonnelProfile(p: PersonnelContext) {
  return {
    id: p.id,
    userId: p.user_id,
    fullName: p.full_name,
    email: p.email,
    phone: p.phone,
    employeeCode: p.employee_code,
    status: p.status,
    isApproved: p.is_approved,
    pickupPointId: p.pickup_point_id,
    pickupPoint: p.pickup_point || null
  };
}

// Single consolidated bootstrap endpoint: eliminates /me -> /overview sequential waterfall
router.get('/bootstrap', async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: false });
    if (!ctx) return;

    const personnelPayload = serializePersonnelProfile(ctx.personnel);
    let overview: {
      pickupPoint: PersonnelContext['pickup_point'];
      stats: { totalAssigned: number; pendingCollections: number; collectedParcels: number; awaitingPickup: number };
      recentActivities: any[];
    } | null = null;
    let overviewError: string | null = null;

    if (!ctx.personnel.pickup_point_id || !ctx.personnel.pickup_point) {
      overviewError = 'No pickup point is assigned to your account. Please ask an administrator to assign your pickup location.';
    } else if (!ctx.personnel.pickup_point.is_active) {
      overviewError = 'Your assigned pickup point is currently inactive.';
    } else {
      const data = await loadOverviewForHub(ctx.supabase, ctx.personnel.pickup_point_id);
      overview = {
        pickupPoint: ctx.personnel.pickup_point,
        ...data
      };
    }

    return res.status(200).json({
      success: true,
      personnel: personnelPayload,
      overview,
      overviewError
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

router.get('/me', async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: false });
    if (!ctx) return;

    return res.status(200).json({
      success: true,
      personnel: serializePersonnelProfile(ctx.personnel)
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'session', httpStatus: 500 });
  }
});

router.patch('/profile', async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: false });
    if (!ctx) return;

    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';

    if (!fullName || fullName.length < 2) {
      return res.status(400).json({ success: false, error: 'Please provide your full name.' });
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error } = await ctx.supabase
      .from('delivery_personnel')
      .update({
        full_name: fullName.slice(0, 120),
        phone: phone ? phone.slice(0, 30) : null,
        updated_at: nowIso
      })
      .eq('id', ctx.personnel.id)
      .select('*')
      .single();

    if (error) throw error;

    // Sync first/last name & phone_number on profiles cleanly
    const parts = fullName.split(/\s+/);
    void ctx.supabase
      .from('profiles')
      .update({
        first_name: parts[0] || fullName,
        last_name: parts.slice(1).join(' ') || '',
        phone_number: phone || null
      })
      .eq('id', ctx.personnel.user_id)
      .then(() => {});

    return res.status(200).json({
      success: true,
      personnel: {
        ...updated,
        pickupPoint: ctx.personnel.pickup_point || null
      }
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'profile_update', httpStatus: 500 });
  }
});

router.get('/overview', async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const data = await loadOverviewForHub(ctx.supabase, ctx.personnel.pickup_point_id!);

    return res.status(200).json({
      success: true,
      pickupPoint: ctx.personnel.pickup_point,
      ...data
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

router.get('/orders', async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const hubId = ctx.personnel.pickup_point_id!;
    const filter = String(req.query.filter || 'all').toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();

    const { data: orders, error } = await ctx.supabase
      .from('orders')
      .select('id, order_number, user_id, status, payment_status, pickup_point_id, pickup_collection_status, collected_at, pickup_code_used_at, pickup_code_invalidated_at, notes, created_at')
      .eq('pickup_point_id', hubId)
      .order('created_at', { ascending: false })
      .limit(250);

    if (error) throw error;

    const filteredOrders = (orders || []).filter((o: any) => {
      const collected = isOrderAlreadyCollected(o);
      const cancelled = isOrderCancelled(o);
      const paid = String(o.payment_status || '').toLowerCase() === 'success';
      const ready = isOrderReadyForCollection(o);

      if (filter === 'pending') return !collected && !cancelled && paid && ready;
      if (filter === 'collected') return collected;
      if (filter === 'awaiting') return !collected && !cancelled && (!paid || !ready);
      return true;
    });

    const orderIds = filteredOrders.map((o: any) => o.id);
    const [{ data: allItems }, buyerMap] = await Promise.all([
      orderIds.length > 0 ? supabaseBatchOrderItems(ctx.supabase, orderIds) : Promise.resolve({ data: [] as any[] }),
      resolveBuyerContactsBatch(ctx.supabase, filteredOrders)
    ]);

    const itemsByOrder = new Map<string, any[]>();
    for (const item of allItems) {
      const list = itemsByOrder.get(item.order_id) || [];
      list.push(item);
      itemsByOrder.set(item.order_id, list);
    }

    const hubName = ctx.personnel.pickup_point?.name || 'Assigned Pickup Hub';
    const projected = filteredOrders.map((o: any) => {
      const buyer = buyerMap.get(o.id) || { exists: false, customerName: 'Registered Customer', phone: '' };
      return projectSafeOrderForPersonnel(o, itemsByOrder.get(o.id) || [], buyer, hubName);
    });

    const searchResult = search
      ? projected.filter(
          (row) =>
            row.orderNumber.toLowerCase().includes(search) ||
            row.customerName.toLowerCase().includes(search)
        )
      : projected;

    return res.status(200).json({
      success: true,
      orders: searchResult
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

async function supabaseBatchOrderItems(supabase: SupabaseClient, orderIds: string[]) {
  const { data } = await supabase
    .from('order_items')
    .select('order_id, product_name, quantity, product_image')
    .in('order_id', orderIds.slice(0, 250));
  return { data: data || [] };
}

router.get('/history', async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const hubId = ctx.personnel.pickup_point_id!;
    const [
      { data: audits, error },
      { data: attempts }
    ] = await Promise.all([
      ctx.supabase
        .from('parcel_collection_audits')
        .select('id, order_id, order_reference, delivery_personnel_id, attendant_name, pickup_point_id, pickup_point_name, verification_method, receiver_name, masked_phone, notes, collected_at')
        .eq('pickup_point_id', hubId)
        .order('collected_at', { ascending: false })
        .limit(150),
      ctx.supabase
        .from('pickup_verification_attempts')
        .select('id, submitted_order_ref, submitted_code_masked, outcome, reason, created_at')
        .eq('pickup_point_id', hubId)
        .order('created_at', { ascending: false })
        .limit(80)
    ]);

    if (error) throw error;

    return res.status(200).json({
      success: true,
      collections: audits || [],
      verificationAttempts: attempts || []
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

router.post('/verify', verifyLimiter, async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const pickupCode = String(req.body?.pickupCode || '').trim();
    const orderReference = String(req.body?.orderReference || '').trim();

    const result = await verifyOrderPickupCodeService(
      ctx.supabase,
      ctx.personnel,
      { pickupCode, orderReference },
      {
        ipAddress: req.ip || null || undefined,
        userAgent: req.headers['user-agent'] || undefined
      }
    );

    return res.status(result.valid ? 200 : (result.httpStatus || 400)).json({
      success: result.valid,
      valid: result.valid,
      outcome: result.outcome,
      reason: result.reason,
      parcel: result.parcel || null,
      collectedAt: result.collectedAt || null
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

router.post('/collect', verifyLimiter, async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const { orderId, pickupCode, receiverIdentityConfirmed, handoverNotes } = req.body || {};

    const result = await confirmParcelHandoverService(
      ctx.supabase,
      ctx.personnel,
      {
        orderId: String(orderId || ''),
        pickupCode: String(pickupCode || ''),
        receiverIdentityConfirmed: Boolean(receiverIdentityConfirmed),
        handoverNotes: typeof handoverNotes === 'string' ? handoverNotes : undefined
      },
      {
        ipAddress: req.ip || undefined,
        userAgent: req.headers['user-agent'] || undefined
      }
    );

    return res.status(result.httpStatus).json({
      success: result.success,
      outcome: result.outcome,
      message: result.message,
      auditRecord: result.auditRecord || null
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_update', httpStatus: 500 });
  }
});

// ============================================================================
// ADMIN MANAGEMENT ROUTES
// ============================================================================

let cachedSchemaStatus: {
  migrated: boolean;
  missingTables: string[];
  missingOrderColumns: boolean;
  migrationFile: string;
  checkedAt: number;
} | null = null;

async function checkDeliverySchemaStatus(supabase: SupabaseClient) {
  const now = Date.now();
  // Cache positive schema verification for 60s to avoid repetitive metadata queries
  if (cachedSchemaStatus && cachedSchemaStatus.migrated && now - cachedSchemaStatus.checkedAt < 60_000) {
    return cachedSchemaStatus;
  }

  const tables = [
    'pickup_points',
    'delivery_personnel',
    'parcel_collection_audits',
    'pickup_verification_attempts'
  ] as const;

  const [tableResults, colResult] = await Promise.all([
    Promise.all(tables.map((t) => supabase.from(t).select('id').limit(1))),
    supabase
      .from('orders')
      .select('pickup_point_id, pickup_code_hash, pickup_collection_status')
      .limit(1)
  ]);

  const missingTables: string[] = [];
  tableResults.forEach((res, idx) => {
    if (res.error && isMissingRelationOrColumnError(res.error)) {
      missingTables.push(tables[idx]);
    }
  });
  const missingOrderColumns = Boolean(colResult.error && isMissingRelationOrColumnError(colResult.error));

  const status = {
    migrated: missingTables.length === 0 && !missingOrderColumns,
    missingTables,
    missingOrderColumns,
    migrationFile: 'supabase/migrations/20261224000001_delivery_pickup_panel.sql',
    checkedAt: now
  };
  if (status.migrated) {
    cachedSchemaStatus = status;
  }
  return status;
}

router.get('/admin/schema-status', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const status = await checkDeliverySchemaStatus(admin.supabase);
    return res.status(200).json({
      success: true,
      migrated: status.migrated,
      missingTables: status.missingTables,
      missingOrderColumns: status.missingOrderColumns,
      migrationFile: status.migrationFile
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/admin/pickup-points', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const { data, error } = await admin.supabase
      .from('pickup_points')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      if (isMissingRelationOrColumnError(error)) {
        return res.status(200).json({ success: true, pickupPoints: [], migrationRequired: true });
      }
      throw error;
    }

    return res.status(200).json({ success: true, pickupPoints: data || [] });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/admin/pickup-points', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const name = String(req.body?.name || '').trim();
    const rawCode = String(req.body?.code || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    const city = String(req.body?.city || 'Nairobi').trim();
    const address = String(req.body?.address || '').trim();
    const phone = req.body?.phone ? String(req.body.phone).trim() : null;
    const operatingHours = String(req.body?.operatingHours || 'Mon-Sat 8:00 AM - 6:00 PM').trim();

    if (!name || !address) {
      return res.status(400).json({ success: false, error: 'Pickup point name and address are required.' });
    }

    const code = rawCode || `HUB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const { data, error } = await admin.supabase
      .from('pickup_points')
      .insert({
        name,
        code,
        city,
        address,
        phone,
        operating_hours: operatingHours,
        is_active: true
      })
      .select('*')
      .single();

    if (error) {
      if (String(error.code || '') === '23505') {
        return res.status(409).json({ success: false, error: 'A pickup point with that code already exists.' });
      }
      throw error;
    }

    await broadcastDeliveryHubUpdate(admin.supabase, [data?.id], {
      type: 'pickup_point_created',
      pickupPointId: data?.id
    });

    return res.status(201).json({ success: true, pickupPoint: data });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.patch('/admin/pickup-points/:id', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const id = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid pickup point ID.' });
    }

    const updates: Record<string, any> = { updated_at: new Date().toISOString() };
    if (typeof req.body?.name === 'string' && req.body.name.trim()) updates.name = req.body.name.trim();
    if (typeof req.body?.city === 'string' && req.body.city.trim()) updates.city = req.body.city.trim();
    if (typeof req.body?.address === 'string' && req.body.address.trim()) updates.address = req.body.address.trim();
    if (typeof req.body?.phone === 'string') updates.phone = req.body.phone.trim() || null;
    if (typeof req.body?.operatingHours === 'string') updates.operating_hours = req.body.operatingHours.trim();
    if (typeof req.body?.isActive === 'boolean') updates.is_active = req.body.isActive;

    const { data, error } = await admin.supabase
      .from('pickup_points')
      .update(updates)
      .eq('id', id)
      .select('*')
      .single();

    if (error) throw error;

    await broadcastDeliveryHubUpdate(admin.supabase, [id], {
      type: 'pickup_point_updated',
      pickupPointId: id
    });

    return res.status(200).json({ success: true, pickupPoint: data });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/admin/personnel', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const [
      { data: personnelRows, error },
      { data: hubs },
      { data: auditCounts }
    ] = await Promise.all([
      admin.supabase
        .from('delivery_personnel')
        .select('*')
        .order('created_at', { ascending: false }),
      admin.supabase.from('pickup_points').select('id, name, code, city'),
      admin.supabase
        .from('parcel_collection_audits')
        .select('delivery_personnel_id')
    ]);

    if (error) {
      if (isMissingRelationOrColumnError(error)) {
        return res.status(200).json({ success: true, personnel: [], migrationRequired: true });
      }
      throw error;
    }

    const hubMap = new Map((hubs || []).map((h: any) => [h.id, h]));
    const countMap = new Map<string, number>();
    for (const row of auditCounts || []) {
      countMap.set(row.delivery_personnel_id, (countMap.get(row.delivery_personnel_id) || 0) + 1);
    }

    const enriched = (personnelRows || []).map((p: any) => ({
      ...p,
      pickupPoint: p.pickup_point_id ? hubMap.get(p.pickup_point_id) || null : null,
      collectedCount: countMap.get(p.id) || 0
    }));

    return res.status(200).json({ success: true, personnel: enriched });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

const PROTECTED_ADMIN_ROLES = ['admin', 'super_admin'];

async function findAuthUserByEmail(supabase: SupabaseClient, normalizedEmail: string): Promise<any | null> {
  const target = normalizedEmail.trim().toLowerCase();
  if (!target || !supabase?.auth?.admin?.listUsers) return null;

  for (let page = 1; page <= 10; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error || !data?.users?.length) break;
    const match = data.users.find(
      (u: any) => String(u?.email || '').trim().toLowerCase() === target
    );
    if (match) return match;
    if (data.users.length < 1000) break;
  }
  return null;
}

export interface AssignDeliveryPersonnelParams {
  adminUserId: string;
  userId?: string | null;
  fullName?: string;
  email: string;
  phone?: string | null;
  password?: string;
  pickupPointId?: string | null;
  autoApprove?: boolean;
}

export interface AssignDeliveryPersonnelResult {
  success: boolean;
  httpStatus: number;
  assignedExistingUser?: boolean;
  updatedExistingPersonnel?: boolean;
  personnel?: any;
  message?: string;
  error?: string;
}

export async function assignOrCreateDeliveryPersonnelService(
  supabase: SupabaseClient,
  params: AssignDeliveryPersonnelParams
): Promise<AssignDeliveryPersonnelResult> {
  const rawEmail = String(params.email || '').trim().toLowerCase();
  const fullNameInput = String(params.fullName || '').trim();
  const passwordInput = String(params.password || '').trim();
  const phoneInput = params.phone ? String(params.phone).trim() : null;
  const pickupPointId = params.pickupPointId && UUID_REGEX.test(String(params.pickupPointId))
    ? String(params.pickupPointId).trim()
    : null;
  const autoApprove = params.autoApprove !== false;
  const explicitUserId = params.userId && UUID_REGEX.test(String(params.userId))
    ? String(params.userId).trim()
    : null;

  if (!rawEmail || !rawEmail.includes('@')) {
    return { success: false, httpStatus: 400, error: 'A valid email address is required.' };
  }
  if (passwordInput && passwordInput.length < 8) {
    return { success: false, httpStatus: 400, error: 'Password must be at least 8 characters when provided.' };
  }

  // 1. Check if user already exists in profiles or delivery_personnel
  const [profileLookup, dpLookup] = await Promise.all([
    explicitUserId
      ? supabase.from('profiles').select('id, email, role, first_name, last_name, phone_number').eq('id', explicitUserId).maybeSingle()
      : supabase.from('profiles').select('id, email, role, first_name, last_name, phone_number').ilike('email', rawEmail).maybeSingle(),
    explicitUserId
      ? supabase.from('delivery_personnel').select('*').eq('user_id', explicitUserId).maybeSingle()
      : supabase.from('delivery_personnel').select('*').ilike('email', rawEmail).maybeSingle()
  ]);

  let existingProfile: any = profileLookup?.data || null;
  let existingDp: any = dpLookup?.data || null;
  let existingAuthUser: any = null;

  const candidateUserId = explicitUserId || existingProfile?.id || existingDp?.user_id || null;
  if (candidateUserId && supabase.auth?.admin?.getUserById) {
    const { data: authById } = await supabase.auth.admin.getUserById(candidateUserId).catch(() => ({ data: null }));
    if (authById?.user) existingAuthUser = authById.user;
  }

  if (!existingAuthUser) {
    existingAuthUser = await findAuthUserByEmail(supabase, rawEmail);
  }

  // If Auth user matched an email whose delivery_personnel or profile exists under user_id, load those too
  if (existingAuthUser?.id && !existingDp) {
    const { data: dpById } = await supabase
      .from('delivery_personnel')
      .select('*')
      .eq('user_id', existingAuthUser.id)
      .maybeSingle();
    if (dpById) existingDp = dpById;
  }
  if (existingAuthUser?.id && !existingProfile) {
    const { data: profById } = await supabase
      .from('profiles')
      .select('id, email, role, first_name, last_name, phone_number')
      .eq('id', existingAuthUser.id)
      .maybeSingle();
    if (profById) existingProfile = profById;
  }

  const assignExistingUser = async (
    targetUserId: string,
    authUser: any | null,
    profileRow: any | null,
    currentDp: any | null
  ): Promise<AssignDeliveryPersonnelResult> => {
    const currentRole = String(profileRow?.role || authUser?.app_metadata?.role || '').toLowerCase();
    if (PROTECTED_ADMIN_ROLES.includes(currentRole)) {
      return {
        success: false,
        httpStatus: 400,
        error: 'Administrator accounts cannot be reassigned as delivery personnel. Please use a customer or staff email.'
      };
    }

    const resolvedEmail = String(authUser?.email || profileRow?.email || rawEmail).trim().toLowerCase();
    const profileFullName =
      profileRow?.full_name ||
      `${profileRow?.first_name || ''} ${profileRow?.last_name || ''}`.trim();
    const resolvedFullName =
      fullNameInput ||
      currentDp?.full_name ||
      profileFullName ||
      String(authUser?.user_metadata?.full_name || '').trim() ||
      resolvedEmail.split('@')[0];

    const resolvedPhone =
      phoneInput ||
      currentDp?.phone ||
      profileRow?.phone ||
      profileRow?.phone_number ||
      authUser?.phone ||
      authUser?.user_metadata?.phone ||
      null;

    const nameParts = resolvedFullName.split(/\s+/);
    const firstName = nameParts[0] || resolvedFullName;
    const lastName = nameParts.slice(1).join(' ') || '';

    if (supabase.auth?.admin?.updateUserById) {
      const authUpdatePayload: Record<string, any> = {
        email_confirm: true,
        app_metadata: {
          ...(authUser?.app_metadata || {}),
          role: 'delivery_personnel',
          ...(autoApprove ? { is_deleted: false } : {})
        },
        user_metadata: {
          ...(authUser?.user_metadata || {}),
          full_name: resolvedFullName,
          first_name: firstName,
          last_name: lastName,
          ...(resolvedPhone ? { phone: resolvedPhone } : {}),
          ...(autoApprove ? { is_deleted: false } : {}),
          role: 'delivery_personnel'
        }
      };
      if (passwordInput) {
        authUpdatePayload.password = passwordInput;
      }
      if (autoApprove) {
        authUpdatePayload.ban_duration = 'none';
      }
      const { error: authUpdErr } = await supabase.auth.admin.updateUserById(targetUserId, authUpdatePayload);
      if (authUpdErr) {
        return {
          success: false,
          httpStatus: 400,
          error: authUpdErr.message || 'Could not update existing user account permissions.'
        };
      }
    }

    // Sync profile role cleanly (keeps customer fallback only if DB user_role enum rejects 'delivery_personnel')
    const { error: profErr } = await supabase
      .from('profiles')
      .upsert({
        id: targetUserId,
        email: resolvedEmail,
        first_name: firstName,
        last_name: lastName,
        phone_number: resolvedPhone,
        role: 'delivery_personnel',
        verified: true
      }, { onConflict: 'id' });

    if (profErr) {
      await supabase
        .from('profiles')
        .upsert({
          id: targetUserId,
          email: resolvedEmail,
          first_name: firstName,
          last_name: lastName,
          phone_number: resolvedPhone,
          role: profileRow?.role || 'customer',
          verified: true
        }, { onConflict: 'id' });
    }

    const nowIso = new Date().toISOString();

    if (currentDp) {
      const updates: Record<string, any> = {
        full_name: resolvedFullName,
        email: resolvedEmail,
        phone: resolvedPhone,
        updated_at: nowIso
      };
      if (pickupPointId !== null) {
        updates.pickup_point_id = pickupPointId;
      }
      if (autoApprove) {
        updates.status = 'active';
        updates.is_approved = true;
        updates.approved_by = params.adminUserId;
        updates.approved_at = currentDp.approved_at || nowIso;
        updates.suspension_reason = null;
      }

      const { data: updatedDp, error: dpUpdErr } = await supabase
        .from('delivery_personnel')
        .update(updates)
        .eq('id', currentDp.id)
        .select('*')
        .single();

      if (dpUpdErr) throw dpUpdErr;

      return {
        success: true,
        httpStatus: 200,
        assignedExistingUser: true,
        updatedExistingPersonnel: true,
        personnel: updatedDp,
        message: `Existing delivery personnel ${resolvedFullName} updated and assigned (${updatedDp.employee_code}).`
      };
    }

    const employeeCode = `DLV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const { data: personnelRecord, error: dpErr } = await supabase
      .from('delivery_personnel')
      .insert({
        user_id: targetUserId,
        full_name: resolvedFullName,
        email: resolvedEmail,
        phone: resolvedPhone,
        employee_code: employeeCode,
        pickup_point_id: pickupPointId,
        status: autoApprove ? 'active' : 'pending_approval',
        is_approved: autoApprove,
        created_by: params.adminUserId,
        approved_by: autoApprove ? params.adminUserId : null,
        approved_at: autoApprove ? nowIso : null
      })
      .select('*')
      .single();

    if (dpErr) throw dpErr;

    return {
      success: true,
      httpStatus: 201,
      assignedExistingUser: true,
      updatedExistingPersonnel: false,
      personnel: personnelRecord,
      message: `Existing user ${resolvedFullName} assigned as delivery personnel (${employeeCode}).`
    };
  };

  // Path A: Existing Auth / Profile / Delivery Personnel user found
  if (existingAuthUser || existingProfile || existingDp) {
    const resolvedUserId = existingAuthUser?.id || existingProfile?.id || existingDp?.user_id;
    return assignExistingUser(resolvedUserId, existingAuthUser, existingProfile, existingDp);
  }

  // Path B: Brand-new user account creation
  if (!fullNameInput) {
    return {
      success: false,
      httpStatus: 400,
      error: 'No existing account found for that email. Enter Full Name and an initial password (min 8 chars) to create a new account.'
    };
  }
  if (!passwordInput || passwordInput.length < 8) {
    return {
      success: false,
      httpStatus: 400,
      error: 'No existing account found for that email. An initial password of at least 8 characters is required to create a new account.'
    };
  }

  const nameParts = fullNameInput.split(/\s+/);
  const firstName = nameParts[0] || fullNameInput;
  const lastName = nameParts.slice(1).join(' ') || '';

  const { data: createdAuth, error: createErr } = await supabase.auth.admin.createUser({
    email: rawEmail,
    password: passwordInput,
    email_confirm: true,
    phone: phoneInput || undefined,
    phone_confirm: Boolean(phoneInput),
    app_metadata: {
      role: 'delivery_personnel'
    },
    user_metadata: {
      full_name: fullNameInput,
      first_name: firstName,
      last_name: lastName,
      phone: phoneInput || undefined,
      role: 'delivery_personnel'
    }
  });

  if (createErr) {
    const errMsg = String(createErr.message || '').toLowerCase();
    // Race-condition safety: if user actually exists in Auth, assign them instead of failing
    if (errMsg.includes('already') || errMsg.includes('exist') || errMsg.includes('registered')) {
      const fallbackUser = await findAuthUserByEmail(supabase, rawEmail);
      if (fallbackUser?.id) {
        return assignExistingUser(fallbackUser.id, fallbackUser, null, null);
      }
    }
    return {
      success: false,
      httpStatus: 400,
      error: createErr.message || 'Could not create delivery personnel auth account.'
    };
  }

  if (!createdAuth?.user) {
    return {
      success: false,
      httpStatus: 400,
      error: 'Could not create delivery personnel auth account.'
    };
  }

  const newUserId = createdAuth.user.id;
  const { error: profErr } = await supabase
    .from('profiles')
    .upsert({
      id: newUserId,
      email: rawEmail,
      first_name: firstName,
      last_name: lastName,
      phone_number: phoneInput,
      role: 'delivery_personnel',
      verified: true
    }, { onConflict: 'id' });

  if (profErr) {
    await supabase
      .from('profiles')
      .upsert({
        id: newUserId,
        email: rawEmail,
        first_name: firstName,
        last_name: lastName,
        phone_number: phoneInput,
        role: 'customer',
        verified: true
      }, { onConflict: 'id' });
  }

  const employeeCode = `DLV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const nowIso = new Date().toISOString();

  const { data: personnelRecord, error: dpErr } = await supabase
    .from('delivery_personnel')
    .insert({
      user_id: newUserId,
      full_name: fullNameInput,
      email: rawEmail,
      phone: phoneInput,
      employee_code: employeeCode,
      pickup_point_id: pickupPointId,
      status: autoApprove ? 'active' : 'pending_approval',
      is_approved: autoApprove,
      created_by: params.adminUserId,
      approved_by: autoApprove ? params.adminUserId : null,
      approved_at: autoApprove ? nowIso : null
    })
    .select('*')
    .single();

  if (dpErr) throw dpErr;

  return {
    success: true,
    httpStatus: 201,
    assignedExistingUser: false,
    updatedExistingPersonnel: false,
    personnel: personnelRecord,
    message: `Delivery personnel account created (${employeeCode}).`
  };
}

router.get('/admin/users/search', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const rawQ = String(req.query?.q || '').trim().slice(0, 80);
    const safeQ = rawQ.replace(/[%_,()]/g, '').trim();

    let query = admin.supabase
      .from('profiles')
      .select('id, email, first_name, last_name, phone_number, role, created_at')
      .order('created_at', { ascending: false })
      .limit(12);

    if (safeQ) {
      const terms = safeQ.split(/\s+/).filter(Boolean).slice(0, 3);
      const orClauses = terms.flatMap((term) => [
        `email.ilike.%${term}%`,
        `first_name.ilike.%${term}%`,
        `last_name.ilike.%${term}%`,
        `phone_number.ilike.%${term}%`
      ]);
      query = query.or(orClauses.join(','));
    }

    const { data: profiles, error } = await query;
    if (error) throw error;

    const candidates = (profiles || []).filter(
      (p: any) => !PROTECTED_ADMIN_ROLES.includes(String(p.role || '').toLowerCase()) && Boolean(p.email)
    );

    const candidateIds = candidates.map((p: any) => p.id);
    const existingDpMap = new Map<string, any>();

    if (candidateIds.length > 0) {
      const { data: dpRows } = await admin.supabase
        .from('delivery_personnel')
        .select('id, user_id, employee_code, status, pickup_point_id')
        .in('user_id', candidateIds);

      for (const dp of dpRows || []) {
        existingDpMap.set(dp.user_id, dp);
      }
    }

    const users = candidates.map((p: any) => {
      const dp = existingDpMap.get(p.id) || null;
      return {
        id: p.id,
        email: p.email,
        fullName:
          `${p.first_name || ''} ${p.last_name || ''}`.trim() ||
          String(p.email || '').split('@')[0],
        phone: p.phone_number || '',
        role: p.role || 'customer',
        alreadyPersonnel: Boolean(dp),
        existingStatus: dp?.status || null,
        existingEmployeeCode: dp?.employee_code || null,
        existingPickupPointId: dp?.pickup_point_id || null
      };
    });

    return res.status(200).json({ success: true, users });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/admin/personnel', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const result = await assignOrCreateDeliveryPersonnelService(admin.supabase, {
      adminUserId: admin.adminUser.id,
      userId: req.body?.userId ? String(req.body.userId).trim() : null,
      fullName: req.body?.fullName ? String(req.body.fullName) : '',
      email: String(req.body?.email || ''),
      phone: req.body?.phone ? String(req.body.phone) : null,
      password: req.body?.password ? String(req.body.password) : '',
      pickupPointId: req.body?.pickupPointId ? String(req.body.pickupPointId) : null,
      autoApprove: req.body?.autoApprove !== false
    });

    if (!result.success) {
      return res.status(result.httpStatus).json({ success: false, error: result.error });
    }

    await broadcastDeliveryHubUpdate(admin.supabase, [result.personnel?.pickup_point_id], {
      type: 'personnel_assigned',
      pickupPointId: result.personnel?.pickup_point_id || null,
      personnelId: result.personnel?.id,
      userId: result.personnel?.user_id
    });

    return res.status(result.httpStatus).json({
      success: true,
      assignedExistingUser: result.assignedExistingUser,
      updatedExistingPersonnel: result.updatedExistingPersonnel,
      personnel: result.personnel,
      message: result.message
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.patch('/admin/personnel/:id', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const id = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid personnel ID.' });
    }

    const { data: existing, error: fetchErr } = await admin.supabase
      .from('delivery_personnel')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return res.status(404).json({ success: false, error: 'Delivery personnel record not found.' });
    }

    const nowIso = new Date().toISOString();
    const updates: Record<string, any> = { updated_at: nowIso };

    if (req.body?.pickupPointId !== undefined) {
      updates.pickup_point_id =
        req.body.pickupPointId && UUID_REGEX.test(String(req.body.pickupPointId))
          ? String(req.body.pickupPointId).trim()
          : null;
    }

    if (typeof req.body?.status === 'string') {
      const nextStatus = req.body.status.trim();
      if (!['pending_approval', 'active', 'inactive', 'suspended'].includes(nextStatus)) {
        return res.status(400).json({ success: false, error: 'Invalid personnel status.' });
      }
      updates.status = nextStatus;
      if (nextStatus === 'active') {
        updates.is_approved = true;
        updates.approved_by = admin.adminUser.id;
        updates.approved_at = existing.approved_at || nowIso;
        updates.suspension_reason = null;
      } else if (nextStatus === 'suspended' || nextStatus === 'inactive') {
        updates.suspension_reason = req.body?.suspensionReason
          ? String(req.body.suspensionReason).trim().slice(0, 300)
          : `Account marked ${nextStatus} by administrator`;
      }
    }

    if (typeof req.body?.isApproved === 'boolean') {
      updates.is_approved = req.body.isApproved;
      if (req.body.isApproved && !updates.status) {
        updates.status = 'active';
        updates.approved_by = admin.adminUser.id;
        updates.approved_at = existing.approved_at || nowIso;
      }
    }

    const { data: updated, error: updErr } = await admin.supabase
      .from('delivery_personnel')
      .update(updates)
      .eq('id', id)
      .select('*')
      .single();

    if (updErr) throw updErr;

    // Enforce suspension/activation on Supabase Auth user metadata too
    if (updated.status === 'suspended' || updated.status === 'inactive') {
      await admin.supabase.auth.admin.updateUserById(existing.user_id, {
        ban_duration: '876000h'
      }).catch(() => {});
    } else if (updated.status === 'active' && updated.is_approved) {
      await admin.supabase.auth.admin.updateUserById(existing.user_id, {
        ban_duration: 'none'
      }).catch(() => {});
    }

    await broadcastDeliveryHubUpdate(
      admin.supabase,
      [existing.pickup_point_id, updated.pickup_point_id],
      {
        type: 'personnel_updated',
        pickupPointId: updated.pickup_point_id || null,
        personnelId: updated.id,
        userId: existing.user_id
      }
    );

    return res.status(200).json({ success: true, personnel: updated });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

function buildAdminParcelSummary(
  orders: any[],
  hubs: any[],
  audits: any[],
  attempts: any[],
  buyerMap: Map<string, { exists: boolean; customerName: string; phone: string }>
) {
  const hubMap = new Map((hubs || []).map((h: any) => [h.id, h]));

  const parcelOrders = (orders || []).map((o: any) => {
    const buyer = buyerMap.get(o.id) || { exists: false, customerName: 'Registered Customer', phone: '' };
    const notes = safeParseOrderNotes(o.notes);
    const hubId = o.pickup_point_id || notes?.pickupPointId || null;
    const hub = hubId ? hubMap.get(hubId) || null : null;
    const meta = extractOrderPickupMeta(o);
    const rawPayStatus = String(o.payment_status || '').toLowerCase().trim();
    const isPaid = rawPayStatus === 'success' || rawPayStatus === 'paid';

    return {
      id: o.id,
      orderNumber: o.order_number || `ODA-${String(o.id).slice(0, 8).toUpperCase()}`,
      customerName: buyer.customerName,
      maskedPhone: maskPhoneNumber(buyer.phone),
      total: Number(o.total || 0),
      paymentStatus: isPaid ? 'success' : rawPayStatus || 'pending',
      orderStatus: o.status,
      deliveryMethod: notes?.deliveryMethod || 'standard',
      pickupPointId: hubId,
      pickupPointName: hub?.name || null,
      hasPickupCode: Boolean(meta.hash),
      isReady: isOrderReadyForCollection(o),
      isCollected: isOrderAlreadyCollected(o),
      isCancelled: isOrderCancelled(o),
      collectedAt: meta.collectedAt || meta.usedAt || null,
      createdAt: o.created_at
    };
  });

  const assignedParcels = parcelOrders.filter((o) => Boolean(o.pickupPointId) && !o.isCancelled && o.paymentStatus === 'success');
  const pendingCollections = assignedParcels.filter((o) => o.isReady && !o.isCollected);
  const collectedParcels = assignedParcels.filter((o) => o.isCollected);
  const failedAttempts = (attempts || []).filter((a: any) => a.outcome !== 'Valid Order – Ready for Collection' && a.outcome !== 'Parcel Collected');

  return {
    stats: {
      assignedCount: assignedParcels.length,
      pendingCollectionsCount: pendingCollections.length,
      collectedCount: collectedParcels.length,
      failedAttemptsCount: failedAttempts.length
    },
    orders: parcelOrders,
    audits: audits || [],
    attempts: attempts || []
  };
}

// Single consolidated Admin Delivery Personnel dashboard bootstrap endpoint (replaces 4 sequential/fanout calls + 250 N+1 queries)
router.get('/admin/bootstrap', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const [
      schemaStatus,
      { data: personnelRows, error: persErr },
      { data: hubs, error: hubsErr },
      { data: audits, error: auditsErr },
      { data: attempts, error: attemptsErr },
      { data: orders, error: ordersErr }
    ] = await Promise.all([
      checkDeliverySchemaStatus(admin.supabase),
      admin.supabase
        .from('delivery_personnel')
        .select('*')
        .order('created_at', { ascending: false }),
      admin.supabase
        .from('pickup_points')
        .select('*')
        .order('created_at', { ascending: false }),
      admin.supabase
        .from('parcel_collection_audits')
        .select('*')
        .order('collected_at', { ascending: false })
        .limit(150),
      admin.supabase
        .from('pickup_verification_attempts')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(150),
      admin.supabase
        .from('orders')
        .select('id, order_number, user_id, status, payment_status, total, pickup_point_id, pickup_collection_status, collected_at, pickup_code_issued_at, notes, created_at')
        .in('payment_status', ['success', 'paid'])
        .order('created_at', { ascending: false })
        .limit(250)
    ]);

    const hasMigrationIssue =
      !schemaStatus.migrated ||
      isMissingRelationOrColumnError(persErr) ||
      isMissingRelationOrColumnError(hubsErr) ||
      isMissingRelationOrColumnError(auditsErr) ||
      isMissingRelationOrColumnError(attemptsErr) ||
      isMissingRelationOrColumnError(ordersErr);

    if (hasMigrationIssue) {
      return res.status(200).json({
        success: true,
        migrationRequired: true,
        schemaStatus: {
          migrated: schemaStatus.migrated,
          migrationFile: schemaStatus.migrationFile
        },
        personnel: [],
        pickupPoints: [],
        stats: {
          assignedCount: 0,
          pendingCollectionsCount: 0,
          collectedCount: 0,
          failedAttemptsCount: 0
        },
        orders: [],
        audits: [],
        attempts: []
      });
    }

    if (persErr) throw persErr;
    if (hubsErr) throw hubsErr;
    if (auditsErr) throw auditsErr;
    if (attemptsErr) throw attemptsErr;
    if (ordersErr) throw ordersErr;

    const buyerMap = await resolveBuyerContactsBatch(admin.supabase, orders || []);
    const summary = buildAdminParcelSummary(orders || [], hubs || [], audits || [], attempts || [], buyerMap);

    const hubMap = new Map((hubs || []).map((h: any) => [h.id, h]));
    const countMap = new Map<string, number>();
    for (const a of audits || []) {
      countMap.set(a.delivery_personnel_id, (countMap.get(a.delivery_personnel_id) || 0) + 1);
    }

    const enrichedPersonnel = (personnelRows || []).map((p: any) => ({
      ...p,
      pickupPoint: p.pickup_point_id ? hubMap.get(p.pickup_point_id) || null : null,
      collectedCount: countMap.get(p.id) || 0
    }));

    return res.status(200).json({
      success: true,
      schemaStatus: {
        migrated: schemaStatus.migrated,
        migrationFile: schemaStatus.migrationFile
      },
      personnel: enrichedPersonnel,
      pickupPoints: hubs || [],
      ...summary
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.get('/admin/collections', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const [
      { data: hubs, error: hubsErr },
      { data: audits, error: auditsErr },
      { data: attempts, error: attemptsErr },
      { data: orders, error: ordersErr }
    ] = await Promise.all([
      admin.supabase.from('pickup_points').select('id, name, code, city'),
      admin.supabase
        .from('parcel_collection_audits')
        .select('*')
        .order('collected_at', { ascending: false })
        .limit(150),
      admin.supabase
        .from('pickup_verification_attempts')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(150),
      admin.supabase
        .from('orders')
        .select('id, order_number, user_id, status, payment_status, total, pickup_point_id, pickup_collection_status, collected_at, pickup_code_issued_at, notes, created_at')
        .in('payment_status', ['success', 'paid'])
        .order('created_at', { ascending: false })
        .limit(250)
    ]);

    if (
      isMissingRelationOrColumnError(hubsErr) ||
      isMissingRelationOrColumnError(auditsErr) ||
      isMissingRelationOrColumnError(attemptsErr) ||
      isMissingRelationOrColumnError(ordersErr)
    ) {
      return res.status(200).json({
        success: true,
        migrationRequired: true,
        stats: {
          assignedCount: 0,
          pendingCollectionsCount: 0,
          collectedCount: 0,
          failedAttemptsCount: 0
        },
        orders: [],
        audits: [],
        attempts: []
      });
    }

    if (hubsErr) throw hubsErr;
    if (auditsErr) throw auditsErr;
    if (attemptsErr) throw attemptsErr;
    if (ordersErr) throw ordersErr;

    const buyerMap = await resolveBuyerContactsBatch(admin.supabase, orders || []);
    const summary = buildAdminParcelSummary(orders || [], hubs || [], audits || [], attempts || [], buyerMap);

    return res.status(200).json({
      success: true,
      ...summary
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/admin/assign-order', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const orderId = String(req.body?.orderId || '').trim();
    const pickupPointId = String(req.body?.pickupPointId || '').trim();
    const markReady = Boolean(req.body?.readyForCollection);
    const notifyBuyer = req.body?.notifyBuyer !== false;

    if (!UUID_REGEX.test(orderId) || !UUID_REGEX.test(pickupPointId)) {
      return res.status(400).json({ success: false, error: 'Valid orderId and pickupPointId are required.' });
    }

    const [{ data: order }, { data: hub }] = await Promise.all([
      admin.supabase.from('orders').select('*').eq('id', orderId).maybeSingle(),
      admin.supabase.from('pickup_points').select('*').eq('id', pickupPointId).maybeSingle()
    ]);

    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found.' });
    }
    if (!hub || !hub.is_active) {
      return res.status(400).json({ success: false, error: 'Selected pickup point is invalid or inactive.' });
    }
    if (isOrderAlreadyCollected(order)) {
      return res.status(409).json({ success: false, error: 'Cannot reassign an order that has already been collected.' });
    }
    if (isOrderCancelled(order)) {
      return res.status(409).json({ success: false, error: 'Cannot assign a cancelled order to a pickup point.' });
    }

    const isPaid = String(order.payment_status || '').toLowerCase() === 'success';
    if (markReady && !isPaid) {
      return res.status(400).json({ success: false, error: 'Order cannot be marked Ready for Collection before payment is confirmed.' });
    }

    const parsedNotes = safeParseOrderNotes(order.notes);
    const nextNotes = {
      ...parsedNotes,
      deliveryMethod: parsedNotes.deliveryMethod === 'pickup' ? 'pickup' : parsedNotes.deliveryMethod || 'pickup',
      pickupPointId,
      sub_status: markReady ? 'ready_for_pickup' : parsedNotes.sub_status,
      _pickup_meta: {
        ...(parsedNotes._pickup_meta || {}),
        pickup_point_id: pickupPointId,
        collection_status: markReady ? 'ready_for_collection' : 'not_ready'
      }
    };

    const nextDbStatus =
      markReady && String(order.status || '').toLowerCase() === 'pending'
        ? 'processing'
        : order.status;

    const { data: updatedOrder, error: updErr } = await admin.supabase
      .from('orders')
      .update({
        pickup_point_id: pickupPointId,
        pickup_collection_status: markReady ? 'ready_for_collection' : 'not_ready',
        status: nextDbStatus,
        notes: JSON.stringify(nextNotes),
        updated_at: new Date().toISOString()
      })
      .eq('id', orderId)
      .select('*')
      .single();

    if (updErr) throw updErr;

    // Generate pickup code if paid and not yet issued
    let issuedCode: string | null = null;
    if (isPaid) {
      const codeRes = await ensureOrderPickupVerificationCode(admin.supabase, updatedOrder);
      issuedCode = codeRes.pickupCode;
    }

    // Notify buyer when marked ready for pickup
    if (markReady && notifyBuyer && order.user_id) {
      void admin.supabase
        .from('notifications')
        .insert({
          user_id: order.user_id,
          order_id: orderId,
          title: 'Ready for Pickup',
          message: `Your order ${order.order_number || orderId} is ready for collection at ${hub.name}. Check your confirmation email for your Pickup Verification Code.`,
          type: `order_status:ready_for_pickup:${orderId}`,
          is_read: false
        })
        .then(() => {});
      void sendOrderStatusEmailForOrder(orderId, 'order_ready').catch(() => {});
    }

    await broadcastDeliveryHubUpdate(admin.supabase, [order.pickup_point_id, pickupPointId], {
      type: markReady ? 'order_ready_for_collection' : 'order_assigned_to_hub',
      orderId,
      pickupPointId
    });

    return res.status(200).json({
      success: true,
      order: updatedOrder,
      pickupPoint: hub,
      pickupCodeGenerated: Boolean(issuedCode),
      message: markReady
        ? `Order assigned to ${hub.name} and marked Ready for Collection.`
        : `Order assigned to ${hub.name}.`
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

export default router;
