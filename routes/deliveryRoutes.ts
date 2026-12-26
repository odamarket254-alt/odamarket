import express from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  computeAuthorizationTokenHash,
  computeLookupCodeHash,
  computeSensitiveIdentityHash,
  createThirdPartyAuthorizationToken,
  decryptSensitiveIdentityValue,
  encryptSensitiveIdentityValue,
  ensureOrderPickupVerificationCode,
  extractOrderPickupMeta,
  maskIdentificationNumber,
  maskPhoneNumber,
  maskPickupCodeForAudit,
  normalizePickupCodeInput,
  safeParseOrderNotes,
  verifyPickupCodeTimingSafe
} from './pickupCodeService.js';
import {
  sendOrderStatusEmailForOrder,
  sendThirdPartyCollectionAuthorizationEmail,
  isValidCustomerEmail
} from '../emailService.js';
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

export type RepresentativeIdType =
  | 'national_id'
  | 'passport'
  | 'driving_license'
  | 'alien_id'
  | 'military_id'
  | 'student_id'
  | 'other';

export interface ActiveThirdPartyAuthorizationSummary {
  id: string;
  orderId: string;
  orderReference: string;
  representativeFullName: string;
  representativePhoneMasked: string;
  representativeIdType: RepresentativeIdType;
  representativeIdMasked: string | null;
  relationshipToBuyer: string | null;
  authorizationStatus: 'pending' | 'approved' | 'declined' | 'expired' | 'consumed' | 'cancelled';
  requestedAt: string;
  respondedAt: string | null;
  expiresAt: string;
  consumedAt: string | null;
  attendantName: string;
}

export interface VerifyPickupResult {
  valid: boolean;
  outcome: VerificationOutcome;
  reason: string;
  httpStatus?: number;
  parcel?: VerifiedParcelPreview;
  collectedAt?: string | null;
  activeAuthorization?: ActiveThirdPartyAuthorizationSummary | null;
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

const VALID_REP_ID_TYPES: RepresentativeIdType[] = [
  'national_id',
  'passport',
  'driving_license',
  'alien_id',
  'military_id',
  'student_id',
  'other'
];

async function resolveBuyerEmailServerOnly(
  supabase: SupabaseClient,
  order: any
): Promise<string | null> {
  const notes = safeParseOrderNotes(order?.notes);
  const noteEmail = String(
    notes?.contactDetails?.userEmail ||
    notes?.contactDetails?.email ||
    order?.customer_email ||
    ''
  ).trim().toLowerCase();
  if (isValidCustomerEmail(noteEmail)) {
    return noteEmail;
  }

  if (order?.user_id) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('email')
      .eq('id', order.user_id)
      .maybeSingle();
    if (profile?.email && isValidCustomerEmail(profile.email)) {
      return String(profile.email).trim().toLowerCase();
    }

    try {
      const { data: authRes } = await supabase.auth.admin.getUserById(order.user_id);
      const authEmail = authRes?.user?.email;
      if (authEmail && isValidCustomerEmail(authEmail)) {
        return String(authEmail).trim().toLowerCase();
      }
    } catch {
      // Ignore auth lookup errors
    }
  }
  return null;
}

async function logThirdPartyIdentityAccess(
  supabase: SupabaseClient,
  params: {
    actorUserId?: string | null;
    actorRole: string;
    actorName: string;
    action:
      | 'authorization_requested'
      | 'buyer_approved'
      | 'buyer_declined'
      | 'handover_recorded'
      | 'admin_viewed_records'
      | 'admin_revealed_id'
      | 'retention_redacted';
    recordId?: string | null;
    orderId?: string | null;
    orderReference?: string | null;
    details?: Record<string, any> | null;
    ipAddress?: string | null;
  }
): Promise<void> {
  try {
    await supabase.from('third_party_identity_access_logs').insert({
      actor_user_id: params.actorUserId || null,
      actor_role: String(params.actorRole || 'system').slice(0, 60),
      actor_name: String(params.actorName || 'System').slice(0, 120),
      action: params.action,
      record_id: params.recordId || null,
      order_id: params.orderId || null,
      order_reference: params.orderReference ? String(params.orderReference).slice(0, 64) : null,
      details: params.details || null,
      ip_address: params.ipAddress || null
    });
  } catch {
    // Non-fatal if migration hasn't been applied yet
  }
}

function projectAuthorizationForAttendant(row: any): ActiveThirdPartyAuthorizationSummary | null {
  if (!row) return null;
  let status = row.authorization_status;
  if (status === 'pending' && row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    status = 'expired';
  }
  return {
    id: row.id,
    orderId: row.order_id,
    orderReference: row.order_reference,
    representativeFullName: row.representative_full_name,
    representativePhoneMasked: maskPhoneNumber(row.representative_phone),
    representativeIdType: row.representative_id_type,
    representativeIdMasked: row.representative_id_masked || null,
    relationshipToBuyer: row.relationship_to_buyer || null,
    authorizationStatus: status,
    requestedAt: row.requested_at,
    respondedAt: row.responded_at || null,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at || null,
    attendantName: row.requested_by_attendant_name
  };
}

async function fetchLatestOrderAuthorization(
  supabase: SupabaseClient,
  orderId: string
): Promise<ActiveThirdPartyAuthorizationSummary | null> {
  try {
    const { data, error } = await supabase
      .from('third_party_collection_authorizations')
      .select('id, order_id, order_reference, representative_full_name, representative_phone, representative_id_type, representative_id_masked, relationship_to_buyer, authorization_status, requested_at, responded_at, expires_at, consumed_at, requested_by_attendant_name')
      .eq('order_id', orderId)
      .neq('authorization_status', 'cancelled')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      if (isMissingRelationOrColumnError(error)) return null;
      return null;
    }
    return projectAuthorizationForAttendant(data);
  } catch {
    return null;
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

  const activeAuthorization = await fetchLatestOrderAuthorization(supabase, order.id);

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
    reason: 'Order and pickup code verified. Select collection type and verify receiver identity before releasing parcel.',
    httpStatus: 200,
    parcel,
    activeAuthorization
  };
}

/**
 * Initiates a third-party collection authorization request and emails the original buyer.
 * Never exposes the buyer's email address or personal account details back to the attendant/representative.
 */
export async function requestThirdPartyAuthorizationService(
  supabase: SupabaseClient,
  personnel: PersonnelContext,
  input: {
    orderId: string;
    pickupCode: string;
    representativeFullName: string;
    representativePhone: string;
    representativeIdType: string;
    representativeIdNumber?: string;
    relationshipToBuyer?: string;
    appBaseUrl?: string;
  },
  auditMeta: { ipAddress?: string; userAgent?: string } = {},
  deps: { sendEmailFn?: typeof sendThirdPartyCollectionAuthorizationEmail } = {}
): Promise<{
  success: boolean;
  httpStatus: number;
  error?: string;
  authorization?: ActiveThirdPartyAuthorizationSummary | null;
  emailDispatched?: boolean;
  _testApprovalToken?: string;
}> {
  const repName = String(input.representativeFullName || '').trim();
  const repPhone = String(input.representativePhone || '').trim();
  const repIdType = String(input.representativeIdType || '').trim().toLowerCase() as RepresentativeIdType;
  const repIdNumber = String(input.representativeIdNumber || '').trim();
  const relationship = String(input.relationshipToBuyer || '').trim();

  if (!repName || repName.length < 2) {
    return { success: false, httpStatus: 400, error: "Please enter the representative's full legal name." };
  }
  const phoneDigits = repPhone.replace(/\D/g, '');
  if (!repPhone || phoneDigits.length < 7) {
    return { success: false, httpStatus: 400, error: "Please enter an active phone number for the representative." };
  }
  if (!VALID_REP_ID_TYPES.includes(repIdType)) {
    return { success: false, httpStatus: 400, error: 'Please select a valid identification document type.' };
  }
  if (!input.orderId || !UUID_REGEX.test(String(input.orderId).trim())) {
    return { success: false, httpStatus: 400, error: 'Valid order ID is required.' };
  }

  const orderId = String(input.orderId).trim();

  // Re-verify all 9 parcel pickup conditions before initiating buyer authorization
  const verifyRes = await verifyOrderPickupCodeService(
    supabase,
    personnel,
    { pickupCode: input.pickupCode, orderReference: orderId },
    { ...auditMeta, skipAuditLog: true }
  );

  if (!verifyRes.valid || !verifyRes.parcel) {
    return {
      success: false,
      httpStatus: verifyRes.httpStatus || 409,
      error: verifyRes.reason
    };
  }

  const { data: order } = await supabase
    .from('orders')
    .select('id, user_id, order_number, notes, pickup_point_id')
    .eq('id', orderId)
    .maybeSingle();

  if (!order) {
    return { success: false, httpStatus: 404, error: 'Order not found.' };
  }

  const buyerEmail = await resolveBuyerEmailServerOnly(supabase, order);
  if (!buyerEmail) {
    return {
      success: false,
      httpStatus: 400,
      error: 'The original buyer does not have a valid registered email address to authorize third-party collection.'
    };
  }

  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const { rawToken, tokenHash } = createThirdPartyAuthorizationToken();

  const idMasked = repIdNumber ? maskIdentificationNumber(repIdNumber) : null;
  const idCiphertext = repIdNumber ? encryptSensitiveIdentityValue(repIdNumber) : null;
  const idHash = repIdNumber ? computeSensitiveIdentityHash(repIdNumber) : null;

  // Supersede any existing pending authorization requests on this order
  await supabase
    .from('third_party_collection_authorizations')
    .update({ authorization_status: 'cancelled', updated_at: nowIso })
    .eq('order_id', orderId)
    .eq('authorization_status', 'pending');

  const { data: createdAuth, error: insertErr } = await supabase
    .from('third_party_collection_authorizations')
    .insert({
      order_id: orderId,
      order_reference: verifyRes.parcel.orderNumber,
      buyer_user_id: order.user_id || null,
      pickup_point_id: personnel.pickup_point_id!,
      requested_by_personnel_id: personnel.id,
      requested_by_attendant_name: personnel.full_name,
      representative_full_name: repName.slice(0, 120),
      representative_phone: repPhone.slice(0, 40),
      representative_id_type: repIdType,
      representative_id_ciphertext: idCiphertext,
      representative_id_hash: idHash,
      representative_id_masked: idMasked,
      relationship_to_buyer: relationship ? relationship.slice(0, 80) : null,
      approval_token_hash: tokenHash,
      authorization_status: 'pending',
      requested_at: nowIso,
      expires_at: expiresAtIso
    })
    .select('*')
    .single();

  if (insertErr) {
    if (isMissingRelationOrColumnError(insertErr)) {
      return {
        success: false,
        httpStatus: 500,
        error: 'Third-party collection tables are not yet migrated. Please ask an administrator to apply the latest Supabase migration.'
      };
    }
    throw insertErr;
  }

  const emailFn = deps.sendEmailFn || sendThirdPartyCollectionAuthorizationEmail;
  const emailRes = await emailFn({
    buyerEmail,
    buyerName: verifyRes.parcel.customerName,
    orderNumber: verifyRes.parcel.orderNumber,
    pickupPointName: verifyRes.parcel.pickupPointName,
    representativeName: repName.slice(0, 120),
    representativePhoneMasked: maskPhoneNumber(repPhone),
    representativeIdType: repIdType,
    relationshipToBuyer: relationship ? relationship.slice(0, 80) : null,
    attendantName: personnel.full_name,
    authorizationToken: rawToken,
    expiresAtIso,
    authorizationId: createdAuth.id,
    appBaseUrl: input.appBaseUrl
  });

  if (!emailRes.success) {
    // Cancel pending request if authorization email could not be sent
    await supabase
      .from('third_party_collection_authorizations')
      .update({ authorization_status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', createdAuth.id);

    return {
      success: false,
      httpStatus: 502,
      error: emailRes.error || 'Could not deliver the authorization email to the original buyer.'
    };
  }

  await supabase
    .from('third_party_collection_authorizations')
    .update({
      email_sent_at: emailRes.sentAt || nowIso,
      email_resend_id: emailRes.resendId || null,
      updated_at: new Date().toISOString()
    })
    .eq('id', createdAuth.id);

  // Also record in-app notification for the buyer (never exposes buyer email)
  if (order.user_id) {
    void supabase
      .from('notifications')
      .insert({
        user_id: order.user_id,
        order_id: orderId,
        title: 'Third-Party Collection Approval Needed',
        message: `${repName} requested to collect Order ${verifyRes.parcel.orderNumber} at ${verifyRes.parcel.pickupPointName}. Check your email to approve or decline.`,
        type: `third_party_auth_request:${createdAuth.id}`,
        is_read: false
      })
      .then(() => {});
  }

  await logThirdPartyIdentityAccess(supabase, {
    actorUserId: personnel.user_id,
    actorRole: 'delivery_personnel',
    actorName: personnel.full_name,
    action: 'authorization_requested',
    recordId: createdAuth.id,
    orderId,
    orderReference: verifyRes.parcel.orderNumber,
    details: {
      pickupPointId: personnel.pickup_point_id,
      representativeName: repName,
      representativeIdType: repIdType,
      hasIdNumber: Boolean(repIdNumber)
    },
    ipAddress: auditMeta.ipAddress || null
  });

  await broadcastDeliveryHubUpdate(supabase, [personnel.pickup_point_id], {
    type: 'third_party_auth_requested',
    orderId,
    pickupPointId: personnel.pickup_point_id,
    personnelId: personnel.id
  });

  return {
    success: true,
    httpStatus: 201,
    authorization: projectAuthorizationForAttendant(createdAuth),
    emailDispatched: true,
    ...(deps.sendEmailFn ? { _testApprovalToken: rawToken } : {})
  };
}

/**
 * Processes explicit original buyer approval or decline from their confirmation email link.
 */
export async function respondThirdPartyAuthorizationService(
  supabase: SupabaseClient,
  input: { token: string; decision: 'approve' | 'decline' },
  auditMeta: { ipAddress?: string; userAgent?: string } = {}
): Promise<{
  success: boolean;
  httpStatus: number;
  error?: string;
  authorization?: ActiveThirdPartyAuthorizationSummary | null;
}> {
  const cleanToken = String(input.token || '').trim();
  const decision = input.decision;
  if (!cleanToken || cleanToken.length < 20) {
    return { success: false, httpStatus: 400, error: 'Invalid or incomplete authorization token.' };
  }
  if (decision !== 'approve' && decision !== 'decline') {
    return { success: false, httpStatus: 400, error: 'Decision must be either "approve" or "decline".' };
  }

  const tokenHash = computeAuthorizationTokenHash(cleanToken);
  const { data: authRow, error } = await supabase
    .from('third_party_collection_authorizations')
    .select('*')
    .eq('approval_token_hash', tokenHash)
    .maybeSingle();

  if (error || !authRow) {
    return { success: false, httpStatus: 404, error: 'Authorization request was not found or is invalid.' };
  }

  const nowIso = new Date().toISOString();
  if (authRow.authorization_status === 'consumed' || authRow.consumed_at) {
    return {
      success: false,
      httpStatus: 409,
      error: 'This parcel authorization has already been used for collection.',
      authorization: projectAuthorizationForAttendant(authRow)
    };
  }
  if (authRow.authorization_status === 'cancelled') {
    return {
      success: false,
      httpStatus: 409,
      error: 'This authorization request was superseded by a newer request.',
      authorization: projectAuthorizationForAttendant(authRow)
    };
  }
  if (authRow.authorization_status === 'expired' || new Date(authRow.expires_at).getTime() <= Date.now()) {
    await supabase
      .from('third_party_collection_authorizations')
      .update({ authorization_status: 'expired', updated_at: nowIso })
      .eq('id', authRow.id)
      .eq('authorization_status', 'pending');
    return {
      success: false,
      httpStatus: 410,
      error: 'This authorization link has expired. Please ask the pickup attendant to send a fresh request.',
      authorization: projectAuthorizationForAttendant({ ...authRow, authorization_status: 'expired' })
    };
  }

  // Ensure order is still valid for collection
  const { data: order } = await supabase
    .from('orders')
    .select('id, status, collected_at, pickup_code_used_at, notes')
    .eq('id', authRow.order_id)
    .maybeSingle();

  if (!order || isOrderCancelled(order) || isOrderAlreadyCollected(order)) {
    return {
      success: false,
      httpStatus: 409,
      error: 'This order is already collected or cancelled and can no longer be authorized.',
      authorization: projectAuthorizationForAttendant(authRow)
    };
  }

  // Allow idempotent re-confirm of identical choice OR atomic transition from pending
  if (authRow.authorization_status === 'approved' || authRow.authorization_status === 'declined') {
    return {
      success: true,
      httpStatus: 200,
      authorization: projectAuthorizationForAttendant(authRow)
    };
  }

  const nextStatus = decision === 'approve' ? 'approved' : 'declined';
  const { data: updated, error: updErr } = await supabase
    .from('third_party_collection_authorizations')
    .update({
      authorization_status: nextStatus,
      responded_at: nowIso,
      response_ip: auditMeta.ipAddress || null,
      response_user_agent: auditMeta.userAgent ? String(auditMeta.userAgent).slice(0, 255) : null,
      updated_at: nowIso
    })
    .eq('id', authRow.id)
    .eq('authorization_status', 'pending')
    .select('*')
    .maybeSingle();

  if (updErr) throw updErr;
  const finalRow = updated || authRow;

  await logThirdPartyIdentityAccess(supabase, {
    actorUserId: authRow.buyer_user_id || null,
    actorRole: 'buyer',
    actorName: 'Original Buyer',
    action: decision === 'approve' ? 'buyer_approved' : 'buyer_declined',
    recordId: authRow.id,
    orderId: authRow.order_id,
    orderReference: authRow.order_reference,
    details: {
      representativeName: authRow.representative_full_name,
      pickupPointId: authRow.pickup_point_id
    },
    ipAddress: auditMeta.ipAddress || null
  });

  await broadcastDeliveryHubUpdate(supabase, [authRow.pickup_point_id], {
    type: decision === 'approve' ? 'third_party_auth_approved' : 'third_party_auth_declined',
    orderId: authRow.order_id,
    pickupPointId: authRow.pickup_point_id
  });

  return {
    success: true,
    httpStatus: 200,
    authorization: projectAuthorizationForAttendant(finalRow)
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
    collectionType?: 'original_buyer' | 'authorized_representative';
    authorizationId?: string;
  },
  auditMeta: { ipAddress?: string; userAgent?: string } = {}
): Promise<CollectParcelResult> {
  const collectionType = input.collectionType === 'authorized_representative' ? 'authorized_representative' : 'original_buyer';

  if (!input.receiverIdentityConfirmed) {
    return {
      success: false,
      outcome: 'Invalid Order Code',
      message:
        collectionType === 'authorized_representative'
          ? 'Please confirm that the representative identity matches the buyer-approved authorization before releasing the parcel.'
          : 'Please confirm that the receiver identity matches the registered buyer details before completing handover.',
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

  // Enforce explicit buyer authorization when collecting via a third-party representative
  let approvedAuth: any = null;
  if (collectionType === 'authorized_representative') {
    const authId = String(input.authorizationId || '').trim();
    if (!UUID_REGEX.test(authId)) {
      return {
        success: false,
        outcome: 'Invalid Order Code',
        message: 'A valid buyer-approved third-party authorization is required before releasing the parcel to a representative.',
        httpStatus: 403
      };
    }

    const { data: authRow, error: authFetchErr } = await supabase
      .from('third_party_collection_authorizations')
      .select('*')
      .eq('id', authId)
      .eq('order_id', orderId)
      .eq('pickup_point_id', personnel.pickup_point_id!)
      .maybeSingle();

    if (authFetchErr && isMissingRelationOrColumnError(authFetchErr)) {
      return {
        success: false,
        outcome: 'Invalid Order Code',
        message: 'Third-party collection database migration is required before third-party handover.',
        httpStatus: 500
      };
    }

    if (!authRow) {
      return {
        success: false,
        outcome: 'Invalid Order Code',
        message: 'No matching third-party collection authorization was found for this order.',
        httpStatus: 403
      };
    }

    if (authRow.authorization_status === 'declined') {
      return {
        success: false,
        outcome: 'Invalid Order Code',
        message: 'The original buyer declined this third-party collection request. Handover is strictly blocked.',
        httpStatus: 403
      };
    }

    if (authRow.authorization_status === 'consumed' || authRow.consumed_at) {
      return {
        success: false,
        outcome: 'Already Collected',
        message: 'This third-party authorization has already been consumed.',
        httpStatus: 409
      };
    }

    if (authRow.authorization_status !== 'approved') {
      return {
        success: false,
        outcome: 'Invalid Order Code',
        message: 'Parcel cannot be released until the original buyer explicitly approves the authorization email.',
        httpStatus: 403
      };
    }

    if (authRow.expires_at && new Date(authRow.expires_at).getTime() <= Date.now()) {
      await supabase
        .from('third_party_collection_authorizations')
        .update({ authorization_status: 'expired', updated_at: new Date().toISOString() })
        .eq('id', authRow.id);
      return {
        success: false,
        outcome: 'Invalid Order Code',
        message: 'The buyer authorization has expired. Please request a fresh buyer email approval.',
        httpStatus: 403
      };
    }

    approvedAuth = authRow;
  }

  // Load current notes so we merge sub_status cleanly without changing original buyer ownership (user_id)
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
      collection_type: collectionType,
      used_at: nowIso,
      invalidated_at: nowIso,
      collected_at: nowIso,
      collected_by_personnel_id: personnel.id,
      actual_collector_name:
        collectionType === 'authorized_representative' && approvedAuth
          ? approvedAuth.representative_full_name
          : verifyResult.parcel.customerName,
      ciphertext: null
    }
  };

  // Atomic conditional update: succeeds ONLY if collected_at & pickup_code_used_at are still NULL
  // Order ownership (user_id) strictly remains the original buyer!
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

  const actualCollectorName =
    collectionType === 'authorized_representative' && approvedAuth
      ? approvedAuth.representative_full_name
      : verifyResult.parcel.customerName;
  const actualCollectorMaskedPhone =
    collectionType === 'authorized_representative' && approvedAuth
      ? maskPhoneNumber(approvedAuth.representative_phone)
      : verifyResult.parcel.maskedPhone;

  // Consume approved third-party authorization & create dedicated third-party collection record
  if (collectionType === 'authorized_representative' && approvedAuth) {
    await supabase
      .from('third_party_collection_authorizations')
      .update({
        authorization_status: 'consumed',
        consumed_at: nowIso,
        updated_at: nowIso
      })
      .eq('id', approvedAuth.id)
      .eq('authorization_status', 'approved');

    const retentionExpiresIso = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    const { data: tpRecord } = await supabase
      .from('third_party_collection_records')
      .insert({
        order_id: orderId,
        order_reference: verifyResult.parcel.orderNumber,
        authorization_id: approvedAuth.id,
        pickup_point_id: personnel.pickup_point_id!,
        pickup_point_name: verifyResult.parcel.pickupPointName,
        delivery_personnel_id: personnel.id,
        attendant_name: personnel.full_name,
        original_buyer_user_id: claimedOrder.user_id || null,
        original_buyer_name: verifyResult.parcel.customerName,
        original_buyer_masked_phone: verifyResult.parcel.maskedPhone,
        representative_full_name: approvedAuth.representative_full_name,
        representative_phone: approvedAuth.representative_phone,
        representative_id_type: approvedAuth.representative_id_type,
        representative_id_masked: approvedAuth.representative_id_masked || null,
        representative_id_ciphertext: approvedAuth.representative_id_ciphertext || null,
        representative_id_hash: approvedAuth.representative_id_hash || null,
        relationship_to_buyer: approvedAuth.relationship_to_buyer || null,
        authorization_status: 'approved',
        authorized_at: approvedAuth.responded_at || nowIso,
        collected_at: nowIso,
        notes: input.handoverNotes ? String(input.handoverNotes).trim().slice(0, 500) : null,
        retention_expires_at: retentionExpiresIso
      })
      .select('id')
      .maybeSingle();

    await logThirdPartyIdentityAccess(supabase, {
      actorUserId: personnel.user_id,
      actorRole: 'delivery_personnel',
      actorName: personnel.full_name,
      action: 'handover_recorded',
      recordId: tpRecord?.id || approvedAuth.id,
      orderId,
      orderReference: verifyResult.parcel.orderNumber,
      details: {
        originalBuyerName: verifyResult.parcel.customerName,
        representativeName: approvedAuth.representative_full_name,
        authorizationId: approvedAuth.id,
        pickupPointName: verifyResult.parcel.pickupPointName
      },
      ipAddress: auditMeta.ipAddress || null
    });
  }

  // Insert immutable audit log entry (UNIQUE on order_id also prevents race conditions at DB level)
  const baseAuditInsert: Record<string, any> = {
    order_id: orderId,
    order_reference: verifyResult.parcel.orderNumber,
    delivery_personnel_id: personnel.id,
    attendant_name: personnel.full_name,
    pickup_point_id: personnel.pickup_point_id!,
    pickup_point_name: verifyResult.parcel.pickupPointName,
    verification_method:
      collectionType === 'authorized_representative' ? 'email_pickup_code_representative' : 'email_pickup_code',
    receiver_name: actualCollectorName,
    masked_phone: actualCollectorMaskedPhone,
    receiver_identity_confirmed: true,
    notes: input.handoverNotes ? String(input.handoverNotes).trim().slice(0, 500) : null,
    collected_at: nowIso,
    collection_type: collectionType,
    authorization_id: approvedAuth?.id || null,
    original_buyer_name: verifyResult.parcel.customerName,
    actual_collector_name: actualCollectorName,
    actual_collector_phone: actualCollectorMaskedPhone
  };

  let { data: auditRow, error: auditErr } = await supabase
    .from('parcel_collection_audits')
    .insert(baseAuditInsert)
    .select('*')
    .single();

  if (auditErr && isMissingRelationOrColumnError(auditErr)) {
    // Graceful fallback if optional third-party columns on parcel_collection_audits aren't migrated yet
    const {
      collection_type: _ct,
      authorization_id: _aid,
      original_buyer_name: _obn,
      actual_collector_name: _acn,
      actual_collector_phone: _acp,
      ...legacyAuditInsert
    } = baseAuditInsert;
    const retryRes = await supabase
      .from('parcel_collection_audits')
      .insert(legacyAuditInsert)
      .select('*')
      .single();
    auditRow = retryRes.data;
    auditErr = retryRes.error;
  }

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
    reason:
      collectionType === 'authorized_representative'
        ? `Handed over to authorized representative ${actualCollectorName} (${actualCollectorMaskedPhone}) on behalf of ${verifyResult.parcel.customerName} at ${verifyResult.parcel.pickupPointName}.`
        : `Handed over to ${verifyResult.parcel.customerName} (${verifyResult.parcel.maskedPhone}) at ${verifyResult.parcel.pickupPointName}.`,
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
          message:
            collectionType === 'authorized_representative'
              ? `Your order ${verifyResult.parcel.orderNumber} was collected by your authorized representative (${actualCollectorName}) at ${verifyResult.parcel.pickupPointName}.`
              : `Your order ${verifyResult.parcel.orderNumber} was collected at ${verifyResult.parcel.pickupPointName}. Thank you for shopping with ODA Market.`,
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
            title: collectionType === 'authorized_representative' ? 'Third-Party Parcel Handed Over' : 'Parcel Handed Over',
            message:
              collectionType === 'authorized_representative'
                ? `Order ${verifyResult.parcel!.orderNumber} collected by representative ${actualCollectorName} (Buyer: ${verifyResult.parcel!.customerName}) at ${verifyResult.parcel!.pickupPointName} · Attendant: ${personnel.full_name}.`
                : `Order ${verifyResult.parcel!.orderNumber} collected at ${verifyResult.parcel!.pickupPointName} (Verified by ${personnel.full_name}).`,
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
    type: collectionType === 'authorized_representative' ? 'third_party_parcel_collected' : 'parcel_collected',
    orderId,
    pickupPointId: personnel.pickup_point_id,
    personnelId: personnel.id
  });

  return {
    success: true,
    outcome: 'Parcel Collected',
    message:
      collectionType === 'authorized_representative'
        ? `Parcel ${verifyResult.parcel.orderNumber} handed over to authorized representative ${actualCollectorName} and pickup code permanently invalidated.`
        : `Parcel ${verifyResult.parcel.orderNumber} handed over and pickup code permanently invalidated.`,
    httpStatus: 200,
    auditRecord: auditRow || {
      order_id: orderId,
      order_reference: verifyResult.parcel.orderNumber,
      attendant_name: personnel.full_name,
      pickup_point_name: verifyResult.parcel.pickupPointName,
      receiver_name: actualCollectorName,
      masked_phone: actualCollectorMaskedPhone,
      collection_type: collectionType,
      original_buyer_name: verifyResult.parcel.customerName,
      actual_collector_name: actualCollectorName,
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

  const rawPickupMeta = safeParseOrderNotes(order.notes)?._pickup_meta || {};

  return {
    id: order.id,
    orderNumber: order.order_number || `ODA-${String(order.id).slice(0, 8).toUpperCase()}`,
    customerName: buyer.customerName,
    maskedPhone: maskPhoneNumber(buyer.phone),
    pickupPointName: hubName,
    orderDate: order.created_at,
    collectedAt: meta.collectedAt || meta.usedAt || null,
    collectionType: rawPickupMeta.collection_type === 'authorized_representative' ? 'authorized_representative' : 'original_buyer',
    actualCollectorName: typeof rawPickupMeta.actual_collector_name === 'string' ? rawPickupMeta.actual_collector_name : null,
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

// Public Token-Scoped Buyer Email Authorization Routes (Never expose buyer email or unmasked ID numbers)
router.get('/public/third-party-authorization', verifyLimiter, async (req, res) => {
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) return res.status(500).json({ success: false, error: 'Database service unavailable.' });

    const rawToken = String(req.query?.token || '').trim();
    if (!rawToken || rawToken.length < 20) {
      return res.status(400).json({ success: false, error: 'Invalid or incomplete authorization link.' });
    }

    const tokenHash = computeAuthorizationTokenHash(rawToken);
    const { data: authRow, error } = await supabase
      .from('third_party_collection_authorizations')
      .select('id, order_id, order_reference, pickup_point_id, requested_by_attendant_name, representative_full_name, representative_phone, representative_id_type, relationship_to_buyer, authorization_status, requested_at, expires_at, responded_at, consumed_at')
      .eq('approval_token_hash', tokenHash)
      .maybeSingle();

    if (error || !authRow) {
      return res.status(404).json({ success: false, error: 'Authorization request not found or has expired.' });
    }

    const { data: hub } = await supabase
      .from('pickup_points')
      .select('name, address, city')
      .eq('id', authRow.pickup_point_id)
      .maybeSingle();

    let status = authRow.authorization_status;
    if (status === 'pending' && new Date(authRow.expires_at).getTime() <= Date.now()) {
      status = 'expired';
    }

    return res.status(200).json({
      success: true,
      authorization: {
        id: authRow.id,
        orderReference: authRow.order_reference,
        pickupPointName: hub?.name || 'ODA Market Pickup Point',
        pickupPointLocation: hub ? [hub.address, hub.city].filter(Boolean).join(', ') : '',
        representativeFullName: authRow.representative_full_name,
        representativePhoneMasked: maskPhoneNumber(authRow.representative_phone),
        representativeIdType: authRow.representative_id_type,
        relationshipToBuyer: authRow.relationship_to_buyer || null,
        attendantName: authRow.requested_by_attendant_name,
        authorizationStatus: status,
        requestedAt: authRow.requested_at,
        expiresAt: authRow.expires_at,
        respondedAt: authRow.responded_at || null,
        consumedAt: authRow.consumed_at || null
      }
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

router.post('/public/third-party-authorization/respond', verifyLimiter, async (req, res) => {
  try {
    const supabase = getSupabaseAdmin();
    if (!supabase) return res.status(500).json({ success: false, error: 'Database service unavailable.' });

    const token = String(req.body?.token || '').trim();
    const decision = String(req.body?.decision || '').trim().toLowerCase() as 'approve' | 'decline';

    const result = await respondThirdPartyAuthorizationService(
      supabase,
      { token, decision },
      {
        ipAddress: req.ip || undefined,
        userAgent: req.headers['user-agent'] || undefined
      }
    );

    if (!result.success) {
      return res.status(result.httpStatus).json({
        success: false,
        error: result.error,
        authorization: result.authorization || null
      });
    }

    return res.status(200).json({
      success: true,
      authorization: result.authorization
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_update', httpStatus: 500 });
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
      .select('*')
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
        .select('*')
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
      collectedAt: result.collectedAt || null,
      activeAuthorization: result.activeAuthorization || null
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

router.post('/third-party/request-authorization', verifyLimiter, async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const requestOrigin = host ? `${proto}://${host}` : undefined;

    const result = await requestThirdPartyAuthorizationService(
      ctx.supabase,
      ctx.personnel,
      {
        orderId: String(req.body?.orderId || ''),
        pickupCode: String(req.body?.pickupCode || ''),
        representativeFullName: String(req.body?.representativeFullName || ''),
        representativePhone: String(req.body?.representativePhone || ''),
        representativeIdType: String(req.body?.representativeIdType || ''),
        representativeIdNumber: typeof req.body?.representativeIdNumber === 'string' ? req.body.representativeIdNumber : undefined,
        relationshipToBuyer: typeof req.body?.relationshipToBuyer === 'string' ? req.body.relationshipToBuyer : undefined,
        appBaseUrl: requestOrigin
      },
      {
        ipAddress: req.ip || undefined,
        userAgent: req.headers['user-agent'] || undefined
      }
    );

    if (!result.success) {
      return res.status(result.httpStatus).json({ success: false, error: result.error });
    }

    return res.status(result.httpStatus).json({
      success: true,
      authorization: result.authorization,
      message: 'Collection authorization email sent to the original buyer. Waiting for buyer approval.'
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_update', httpStatus: 500 });
  }
});

router.get('/third-party/authorization-status', async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const orderId = String(req.query?.orderId || '').trim();
    if (!UUID_REGEX.test(orderId)) {
      return res.status(400).json({ success: false, error: 'Valid orderId is required.' });
    }

    const { data, error } = await ctx.supabase
      .from('third_party_collection_authorizations')
      .select('id, order_id, order_reference, pickup_point_id, representative_full_name, representative_phone, representative_id_type, representative_id_masked, relationship_to_buyer, authorization_status, requested_at, responded_at, expires_at, consumed_at, requested_by_attendant_name')
      .eq('order_id', orderId)
      .eq('pickup_point_id', ctx.personnel.pickup_point_id!)
      .neq('authorization_status', 'cancelled')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      if (isMissingRelationOrColumnError(error)) {
        return res.status(200).json({ success: true, authorization: null });
      }
      throw error;
    }

    return res.status(200).json({
      success: true,
      authorization: projectAuthorizationForAttendant(data)
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'order_load', httpStatus: 500 });
  }
});

router.post('/collect', verifyLimiter, async (req, res) => {
  try {
    const ctx = await requireDeliveryPersonnelContext(req, res, { requireAssignedPickupPoint: true });
    if (!ctx) return;

    const {
      orderId,
      pickupCode,
      receiverIdentityConfirmed,
      handoverNotes,
      collectionType,
      authorizationId
    } = req.body || {};

    const result = await confirmParcelHandoverService(
      ctx.supabase,
      ctx.personnel,
      {
        orderId: String(orderId || ''),
        pickupCode: String(pickupCode || ''),
        receiverIdentityConfirmed: Boolean(receiverIdentityConfirmed),
        handoverNotes: typeof handoverNotes === 'string' ? handoverNotes : undefined,
        collectionType: collectionType === 'authorized_representative' ? 'authorized_representative' : 'original_buyer',
        authorizationId: typeof authorizationId === 'string' ? authorizationId : undefined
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
      { data: orders, error: ordersErr },
      thirdPartyRecordsRes,
      thirdPartyAuthsRes,
      thirdPartyLogsRes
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
        .limit(250),
      admin.supabase
        .from('third_party_collection_records')
        .select('id, order_id, order_reference, authorization_id, pickup_point_id, pickup_point_name, delivery_personnel_id, attendant_name, original_buyer_user_id, original_buyer_name, original_buyer_masked_phone, representative_full_name, representative_phone, representative_id_type, representative_id_masked, relationship_to_buyer, authorization_status, authorized_at, collected_at, notes, retention_expires_at, sensitive_data_redacted_at, created_at, representative_id_ciphertext')
        .order('collected_at', { ascending: false })
        .limit(200),
      admin.supabase
        .from('third_party_collection_authorizations')
        .select('id, order_id, order_reference, pickup_point_id, requested_by_attendant_name, representative_full_name, representative_phone, representative_id_type, representative_id_masked, relationship_to_buyer, authorization_status, requested_at, responded_at, expires_at, consumed_at')
        .order('created_at', { ascending: false })
        .limit(150),
      admin.supabase
        .from('third_party_identity_access_logs')
        .select('id, actor_role, actor_name, action, record_id, order_id, order_reference, details, created_at')
        .order('created_at', { ascending: false })
        .limit(80)
    ]);

    const hasMigrationIssue =
      !schemaStatus.migrated ||
      isMissingRelationOrColumnError(persErr) ||
      isMissingRelationOrColumnError(hubsErr) ||
      isMissingRelationOrColumnError(auditsErr) ||
      isMissingRelationOrColumnError(attemptsErr) ||
      isMissingRelationOrColumnError(ordersErr);

    const thirdPartyMigrated =
      !isMissingRelationOrColumnError(thirdPartyRecordsRes.error) &&
      !isMissingRelationOrColumnError(thirdPartyAuthsRes.error);

    if (hasMigrationIssue) {
      return res.status(200).json({
        success: true,
        migrationRequired: true,
        schemaStatus: {
          migrated: schemaStatus.migrated,
          migrationFile: schemaStatus.migrationFile,
          thirdPartyMigrated
        },
        personnel: [],
        pickupPoints: [],
        stats: {
          assignedCount: 0,
          pendingCollectionsCount: 0,
          collectedCount: 0,
          failedAttemptsCount: 0,
          thirdPartyCount: 0
        },
        orders: [],
        audits: [],
        attempts: [],
        thirdPartyRecords: [],
        thirdPartyAuthorizations: [],
        thirdPartyAccessLogs: []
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

    const safeThirdPartyRecords = (thirdPartyRecordsRes.data || []).map((r: any) => ({
      id: r.id,
      order_id: r.order_id,
      order_reference: r.order_reference,
      authorization_id: r.authorization_id,
      pickup_point_id: r.pickup_point_id,
      pickup_point_name: r.pickup_point_name,
      delivery_personnel_id: r.delivery_personnel_id,
      attendant_name: r.attendant_name,
      original_buyer_user_id: r.original_buyer_user_id,
      original_buyer_name: r.original_buyer_name,
      original_buyer_masked_phone: r.original_buyer_masked_phone,
      representative_full_name: r.representative_full_name,
      representative_phone: r.representative_phone,
      representative_id_type: r.representative_id_type,
      representative_id_masked: r.representative_id_masked,
      has_encrypted_id: Boolean(r.representative_id_ciphertext),
      relationship_to_buyer: r.relationship_to_buyer,
      authorization_status: r.authorization_status,
      authorized_at: r.authorized_at,
      collected_at: r.collected_at,
      notes: r.notes,
      retention_expires_at: r.retention_expires_at,
      sensitive_data_redacted_at: r.sensitive_data_redacted_at
    }));

    const safeThirdPartyAuths = (thirdPartyAuthsRes.data || []).map((a: any) => {
      const hub = a.pickup_point_id ? hubMap.get(a.pickup_point_id) : null;
      return {
        ...a,
        pickup_point_name: hub?.name || 'Pickup Hub'
      };
    });

    return res.status(200).json({
      success: true,
      schemaStatus: {
        migrated: schemaStatus.migrated,
        migrationFile: schemaStatus.migrationFile,
        thirdPartyMigrated
      },
      personnel: enrichedPersonnel,
      pickupPoints: hubs || [],
      ...summary,
      stats: {
        ...summary.stats,
        thirdPartyCount: safeThirdPartyRecords.length
      },
      thirdPartyRecords: safeThirdPartyRecords,
      thirdPartyAuthorizations: safeThirdPartyAuths,
      thirdPartyAccessLogs: thirdPartyLogsRes.data || []
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

// Dedicated Admin Third-Party Collection Records search, audited ID reveal, and retention policy endpoints
router.get('/admin/third-party-collections', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const q = String(req.query?.q || '').trim().toLowerCase();

    const [recordsRes, authsRes, logsRes] = await Promise.all([
      admin.supabase
        .from('third_party_collection_records')
        .select('id, order_id, order_reference, authorization_id, pickup_point_id, pickup_point_name, delivery_personnel_id, attendant_name, original_buyer_user_id, original_buyer_name, original_buyer_masked_phone, representative_full_name, representative_phone, representative_id_type, representative_id_masked, relationship_to_buyer, authorization_status, authorized_at, collected_at, notes, retention_expires_at, sensitive_data_redacted_at, representative_id_ciphertext')
        .order('collected_at', { ascending: false })
        .limit(250),
      admin.supabase
        .from('third_party_collection_authorizations')
        .select('id, order_id, order_reference, pickup_point_id, requested_by_attendant_name, representative_full_name, representative_phone, representative_id_type, representative_id_masked, relationship_to_buyer, authorization_status, requested_at, responded_at, expires_at, consumed_at')
        .order('created_at', { ascending: false })
        .limit(200),
      admin.supabase
        .from('third_party_identity_access_logs')
        .select('id, actor_role, actor_name, action, record_id, order_id, order_reference, details, created_at')
        .order('created_at', { ascending: false })
        .limit(100)
    ]);

    if (isMissingRelationOrColumnError(recordsRes.error)) {
      return res.status(200).json({
        success: true,
        thirdPartyMigrated: false,
        records: [],
        authorizations: [],
        accessLogs: []
      });
    }

    if (recordsRes.error) throw recordsRes.error;

    const allRecords = (recordsRes.data || []).map((r: any) => ({
      id: r.id,
      order_id: r.order_id,
      order_reference: r.order_reference,
      authorization_id: r.authorization_id,
      pickup_point_id: r.pickup_point_id,
      pickup_point_name: r.pickup_point_name,
      delivery_personnel_id: r.delivery_personnel_id,
      attendant_name: r.attendant_name,
      original_buyer_user_id: r.original_buyer_user_id,
      original_buyer_name: r.original_buyer_name,
      original_buyer_masked_phone: r.original_buyer_masked_phone,
      representative_full_name: r.representative_full_name,
      representative_phone: r.representative_phone,
      representative_id_type: r.representative_id_type,
      representative_id_masked: r.representative_id_masked,
      has_encrypted_id: Boolean(r.representative_id_ciphertext),
      relationship_to_buyer: r.relationship_to_buyer,
      authorization_status: r.authorization_status,
      authorized_at: r.authorized_at,
      collected_at: r.collected_at,
      notes: r.notes,
      retention_expires_at: r.retention_expires_at,
      sensitive_data_redacted_at: r.sensitive_data_redacted_at
    }));

    const filteredRecords = q
      ? allRecords.filter(
          (r: any) =>
            String(r.order_reference || '').toLowerCase().includes(q) ||
            String(r.representative_full_name || '').toLowerCase().includes(q) ||
            String(r.representative_phone || '').toLowerCase().includes(q) ||
            String(r.original_buyer_name || '').toLowerCase().includes(q) ||
            String(r.attendant_name || '').toLowerCase().includes(q)
        )
      : allRecords;

    const filteredAuths = q
      ? (authsRes.data || []).filter(
          (a: any) =>
            String(a.order_reference || '').toLowerCase().includes(q) ||
            String(a.representative_full_name || '').toLowerCase().includes(q) ||
            String(a.representative_phone || '').toLowerCase().includes(q)
        )
      : authsRes.data || [];

    if (q) {
      await logThirdPartyIdentityAccess(admin.supabase, {
        actorUserId: admin.adminUser.id,
        actorRole: admin.adminUser.role,
        actorName: admin.adminUser.name,
        action: 'admin_viewed_records',
        details: { query: q.slice(0, 64), resultCount: filteredRecords.length },
        ipAddress: req.ip || null
      });
    }

    return res.status(200).json({
      success: true,
      thirdPartyMigrated: true,
      records: filteredRecords,
      authorizations: filteredAuths,
      accessLogs: logsRes.data || []
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/admin/third-party-collections/:id/reveal-id', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const id = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(id)) {
      return res.status(400).json({ success: false, error: 'Invalid record ID.' });
    }

    const { data: rec, error } = await admin.supabase
      .from('third_party_collection_records')
      .select('id, order_id, order_reference, representative_id_type, representative_id_masked, representative_id_ciphertext, sensitive_data_redacted_at')
      .eq('id', id)
      .maybeSingle();

    if (error || !rec) {
      return res.status(404).json({ success: false, error: 'Third-party collection record not found.' });
    }

    if (rec.sensitive_data_redacted_at || !rec.representative_id_ciphertext) {
      return res.status(200).json({
        success: true,
        redacted: true,
        idType: rec.representative_id_type,
        idNumber: rec.representative_id_masked || 'Not recorded / Redacted per retention policy'
      });
    }

    const decrypted = decryptSensitiveIdentityValue(rec.representative_id_ciphertext);
    if (!decrypted) {
      return res.status(500).json({ success: false, error: 'Unable to decrypt identity number.' });
    }

    await logThirdPartyIdentityAccess(admin.supabase, {
      actorUserId: admin.adminUser.id,
      actorRole: admin.adminUser.role,
      actorName: admin.adminUser.name,
      action: 'admin_revealed_id',
      recordId: rec.id,
      orderId: rec.order_id,
      orderReference: rec.order_reference,
      details: { idType: rec.representative_id_type, masked: rec.representative_id_masked },
      ipAddress: req.ip || null
    });

    return res.status(200).json({
      success: true,
      redacted: false,
      idType: rec.representative_id_type,
      idNumber: decrypted
    });
  } catch (err: any) {
    return sendSafeApiError(res, err, { operation: 'admin', httpStatus: 500 });
  }
});

router.post('/admin/third-party-collections/enforce-retention', async (req, res) => {
  try {
    const admin = await requireAdminContext(req, res);
    if (!admin) return;

    const nowIso = new Date().toISOString();
    const { data: expiredRecords } = await admin.supabase
      .from('third_party_collection_records')
      .select('id')
      .lte('retention_expires_at', nowIso)
      .is('sensitive_data_redacted_at', null)
      .not('representative_id_ciphertext', 'is', null);

    let redactedCount = 0;
    if (Array.isArray(expiredRecords) && expiredRecords.length > 0) {
      const ids = expiredRecords.map((r: any) => r.id);
      await admin.supabase
        .from('third_party_collection_records')
        .update({ representative_id_ciphertext: null, sensitive_data_redacted_at: nowIso })
        .in('id', ids);
      redactedCount += ids.length;
    }

    const { data: expiredAuths } = await admin.supabase
      .from('third_party_collection_authorizations')
      .select('id')
      .lte('retention_purge_after', nowIso)
      .is('id_redacted_at', null)
      .not('representative_id_ciphertext', 'is', null);

    if (Array.isArray(expiredAuths) && expiredAuths.length > 0) {
      const authIds = expiredAuths.map((a: any) => a.id);
      await admin.supabase
        .from('third_party_collection_authorizations')
        .update({ representative_id_ciphertext: null, id_redacted_at: nowIso, updated_at: nowIso })
        .in('id', authIds);
      redactedCount += authIds.length;
    }

    // Expire any stale pending authorization links past expires_at
    await admin.supabase
      .from('third_party_collection_authorizations')
      .update({ authorization_status: 'expired', updated_at: nowIso })
      .eq('authorization_status', 'pending')
      .lte('expires_at', nowIso);

    await logThirdPartyIdentityAccess(admin.supabase, {
      actorUserId: admin.adminUser.id,
      actorRole: admin.adminUser.role,
      actorName: admin.adminUser.name,
      action: 'retention_redacted',
      details: { redactedCount },
      ipAddress: req.ip || null
    });

    return res.status(200).json({
      success: true,
      redactedCount,
      message:
        redactedCount > 0
          ? `Redacted encrypted identity numbers on ${redactedCount} expired record(s) under the 90-day retention policy.`
          : 'Retention check complete: no expired sensitive identity records needed redaction.'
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
