import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { sendOrderSMS } from '../src/lib/sms.js';
import {
  sendOrderConfirmationEmailForOrder,
  sendPaymentFailedEmailForOrder,
  sendAdminNewOrderEmailForOrder
} from '../emailService.js';
import { createAdminInAppNotification } from './notificationRoutes.js';
import { broadcastDeliveryHubUpdate } from './deliveryRoutes.js';
import {
  queryPayHeroTransactionStatus,
  insertPaymentAuditLog,
  isMissingPaymentTableError,
  FetchLike
} from './payheroService.js';
import {
  redactSensitiveData,
  PAYHERO_CUSTOMER_MESSAGES,
  CUSTOMER_MESSAGES
} from '../src/lib/errorMapper.js';
import { commitOrderPromotionsOnPaidPayment } from './promotionsService.js';
import { recordAdminAuditLog } from './adminAuditService.js';

// Structured logging helper that sanitizes sensitive data
export function logPaymentEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  details: Record<string, any>
) {
  const sanitized = redactSensitiveData(details) as Record<string, any>;
  const timestamp = new Date().toISOString();
  const logObj = { timestamp, level, event, ...sanitized };
  if (level === 'error') {
    console.error(`[PAYMENT LOG] ${JSON.stringify(logObj)}`);
  } else if (level === 'warn') {
    console.warn(`[PAYMENT LOG] ${JSON.stringify(logObj)}`);
  } else {
    console.log(`[PAYMENT LOG] ${JSON.stringify(logObj)}`);
  }
}

// In-flight mutex per order ID / reference to prevent race conditions between concurrent verify & callback calls
const inFlightVerificationLocks = new Map<string, Promise<VerificationResult>>();

/**
 * Triggers the automatic administrator paid-order email notification asynchronously
 * strictly after payment has been verified in Supabase. Failures are logged and
 * never fail payment verification or alter the confirmed order.
 */
export function triggerAdminPaidOrderNotificationNonBlocking(
  orderId: string,
  supabaseClient: SupabaseClient,
  userId?: string,
  dispatchFn: typeof sendAdminNewOrderEmailForOrder = sendAdminNewOrderEmailForOrder
): Promise<void> {
  return dispatchFn(orderId, { supabaseClient })
    .then((result) => {
      logPaymentEvent('info', 'ADMIN_PAID_ORDER_EMAIL_RESULT', {
        orderId,
        userId,
        emailResult: result.success ? (result.alreadySent ? 'already_sent' : 'success') : result.skipped ? 'skipped' : 'failed',
        ...(result.error ? { error: result.error } : {})
      });
    })
    .catch((err: any) => {
      logPaymentEvent('warn', 'ADMIN_PAID_ORDER_EMAIL_ERROR', {
        orderId,
        userId,
        error: err?.message || 'Unexpected admin notification error'
      });
    });
}

export interface VerificationResult {
  success: boolean;
  status: 'paid' | 'pending' | 'processing' | 'failed' | 'cancelled' | 'abandoned';
  orderId: string;
  order?: any;
  profile?: any;
  items?: any[];
  mpesaReceiptNumber?: string;
  payheroReference?: string;
  externalReference?: string;
  message: string;
  customerMessage: string;
  errorCode?: string;
  isDuplicateOrAlreadyProcessed?: boolean;
  retryable?: boolean;
}

function getSupabase(override?: SupabaseClient): SupabaseClient | null {
  if (override) return override;
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '')
    .trim()
    .replace(/^["']|["']$/g, '');
  if (!supabaseUrl || !supabaseServiceKey) {
    return null;
  }
  return createClient(supabaseUrl, supabaseServiceKey);
}

export function normalizeUuid(id: string | null | undefined): string {
  const trimmed = String(id || '').trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (/^[0-9a-f]{32}$/i.test(trimmed)) {
    return `${trimmed.slice(0, 8)}-${trimmed.slice(8, 12)}-${trimmed.slice(12, 16)}-${trimmed.slice(16, 20)}-${trimmed.slice(20, 32)}`.toLowerCase();
  }
  return trimmed;
}

export function normalizeAlphanumeric(str: string | null | undefined): string {
  return String(str || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
}

function safeParseNotes(rawNotes: any): Record<string, any> {
  if (!rawNotes) return {};
  if (typeof rawNotes === 'object') return { ...rawNotes };
  if (typeof rawNotes === 'string' && rawNotes.trim()) {
    try {
      return JSON.parse(rawNotes);
    } catch {
      return {};
    }
  }
  return {};
}

async function safeUpdateOrderColumns(
  supabase: SupabaseClient,
  orderId: string,
  primaryFields: Record<string, any>,
  fallbackFields: Record<string, any>,
  options: { onlyIfNotSuccess?: boolean; requireSelect?: boolean } = {}
): Promise<{ data: any; error: any }> {
  const runUpdate = async (fields: Record<string, any>) => {
    let q: any = supabase.from('orders').update(fields).eq('id', orderId);
    if (options.onlyIfNotSuccess) {
      q = q.neq('payment_status', 'success');
    }
    if (options.requireSelect) {
      return q.select().maybeSingle();
    }
    return q;
  };

  let res = await runUpdate(primaryFields);
  if (res.error && isMissingPaymentTableError(res.error)) {
    res = await runUpdate(fallbackFields);
  }
  return res;
}

async function safeUpdatePaymentTransaction(
  supabase: SupabaseClient,
  filter: { id?: string; externalReference?: string; payheroReference?: string },
  fields: Record<string, any>,
  onlyIfNotSuccessful = false
): Promise<void> {
  try {
    let q: any = supabase
      .from('payment_transactions')
      .update({ ...fields, updated_at: new Date().toISOString() });

    if (filter.id) {
      q = q.eq('id', filter.id);
    } else if (filter.payheroReference) {
      q = q.eq('payhero_reference', filter.payheroReference);
    } else if (filter.externalReference) {
      q = q.eq('external_reference', filter.externalReference);
    } else {
      return;
    }

    if (onlyIfNotSuccessful) {
      q = q.neq('payment_status', 'successful');
    }

    const { error } = await q;
    if (error && !isMissingPaymentTableError(error)) {
      logPaymentEvent('warn', 'PAYMENT_TX_UPDATE_WARN', { filter, error: error.message });
    }
  } catch {
    // Non-fatal if migration hasn't created payment_transactions yet
  }
}

/**
 * Authoritatively verifies a PayHero transaction using GET /api/v2/transaction-status
 * and updates payment_transactions, orders, stock, and notifications idempotently.
 */
export async function processAuthoritativePaymentVerification({
  orderId,
  reference,
  payheroReference,
  checkoutRequestId,
  callbackPayload,
  callbackAmount,
  callbackMpesaReceipt,
  source,
  authenticatedUserId,
  isAdmin = false,
  fetchImpl = fetch,
  supabaseClient
}: {
  orderId?: string;
  reference?: string;
  payheroReference?: string;
  checkoutRequestId?: string;
  callbackPayload?: any;
  callbackAmount?: number | null;
  callbackMpesaReceipt?: string;
  source: 'inline_checkout' | 'webhook' | 'admin_manual';
  authenticatedUserId?: string;
  isAdmin?: boolean;
  fetchImpl?: FetchLike;
  supabaseClient?: SupabaseClient;
}): Promise<VerificationResult> {
  let cleanOrderId = normalizeUuid(orderId || '');
  const cleanRef = String(reference || '').trim();
  const cleanHeroRef = String(payheroReference || '').trim();
  const cleanCheckoutReqId = String(checkoutRequestId || '').trim();

  const lockKey = cleanOrderId || cleanHeroRef || cleanRef || cleanCheckoutReqId;
  const existingLock = lockKey ? inFlightVerificationLocks.get(lockKey) : null;
  if (existingLock) {
    logPaymentEvent('info', 'PAYMENT_CONCURRENT_LOCK_REUSED', {
      orderId: cleanOrderId,
      reference: cleanRef,
      payheroReference: cleanHeroRef,
      source
    });
    return existingLock;
  }

  const executionPromise = (async (): Promise<VerificationResult> => {
    const supabase = getSupabase(supabaseClient);
    if (!supabase) {
      logPaymentEvent('error', 'SUPABASE_CONFIG_MISSING', { orderId: cleanOrderId });
      return {
        success: false,
        status: 'pending',
        orderId: cleanOrderId,
        errorCode: 'SERVER_CONFIG_ERROR',
        customerMessage: CUSTOMER_MESSAGES.paymentPending,
        message: 'Database configuration missing on server',
        retryable: true
      };
    }

    // 1. Resolve matching payment_transactions record (if migrated)
    let matchedTx: any = null;
    try {
      if (cleanHeroRef) {
        const { data, error } = await supabase
          .from('payment_transactions')
          .select('*')
          .eq('payhero_reference', cleanHeroRef)
          .maybeSingle();
        if (!error && data) matchedTx = data;
      }
      if (!matchedTx && cleanRef) {
        const { data, error } = await supabase
          .from('payment_transactions')
          .select('*')
          .eq('external_reference', cleanRef)
          .maybeSingle();
        if (!error && data) matchedTx = data;
      }
      if (!matchedTx && cleanCheckoutReqId) {
        const { data, error } = await supabase
          .from('payment_transactions')
          .select('*')
          .eq('checkout_request_id', cleanCheckoutReqId)
          .maybeSingle();
        if (!error && data) matchedTx = data;
      }
      if (!matchedTx && cleanOrderId) {
        const { data, error } = await supabase
          .from('payment_transactions')
          .select('*')
          .eq('order_id', cleanOrderId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (!error && data) matchedTx = data;
      }
    } catch {
      // Fallback gracefully if payment_transactions table doesn't exist yet
    }

    if (matchedTx && cleanOrderId && matchedTx.order_id !== cleanOrderId) {
      logPaymentEvent('error', 'PAYMENT_REFERENCE_ORDER_MISMATCH', {
        orderId: cleanOrderId,
        txOrderId: matchedTx.order_id,
        reference: cleanRef,
        payheroReference: cleanHeroRef
      });
      return {
        success: false,
        status: 'failed',
        orderId: cleanOrderId,
        errorCode: 'PAYHERO_REFERENCE_MISMATCH',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
        message: 'Payment reference is not associated with this order'
      };
    }

    if (!cleanOrderId && matchedTx?.order_id) {
      cleanOrderId = matchedTx.order_id;
    }

    // 2. Fetch order by ID, order_number, payment_reference, or payhero_reference
    let order: any = null;
    if (cleanOrderId) {
      const { data: orderById } = await supabase
        .from('orders')
        .select('*')
        .eq('id', cleanOrderId)
        .maybeSingle();
      order = orderById;

      if (!order) {
        const { data: orderByNum } = await supabase
          .from('orders')
          .select('*')
          .eq('order_number', cleanOrderId)
          .maybeSingle();
        if (orderByNum) {
          order = orderByNum;
          cleanOrderId = orderByNum.id;
        }
      }
    }

    if (!order && cleanRef) {
      const { data: orderByRef } = await supabase
        .from('orders')
        .select('*')
        .eq('payment_reference', cleanRef)
        .maybeSingle();
      if (orderByRef) {
        order = orderByRef;
        cleanOrderId = orderByRef.id;
      }
    }

    if (!order && cleanHeroRef) {
      const { data: orderByHeroRef, error: heroColErr } = await supabase
        .from('orders')
        .select('*')
        .eq('payhero_reference', cleanHeroRef)
        .maybeSingle();
      if (!heroColErr && orderByHeroRef) {
        order = orderByHeroRef;
        cleanOrderId = orderByHeroRef.id;
      }
    }

    if (!order) {
      logPaymentEvent('warn', 'ORDER_NOT_FOUND', {
        orderId: cleanOrderId,
        reference: cleanRef,
        payheroReference: cleanHeroRef
      });
      return {
        success: false,
        status: 'failed',
        orderId: cleanOrderId,
        errorCode: 'ORDER_NOT_FOUND',
        customerMessage: CUSTOMER_MESSAGES.orderNotFound,
        message: 'Order not found'
      };
    }

    // 3. Enforce Order Ownership on Buyer Checkout Calls
    if (source === 'inline_checkout' && !isAdmin && authenticatedUserId) {
      const orderOwner = order.user_id || order.customer_id || order.buyer_id;
      if (orderOwner && orderOwner !== authenticatedUserId) {
        logPaymentEvent('error', 'UNAUTHORIZED_ORDER_ACCESS_ATTEMPT', {
          orderId: cleanOrderId,
          authenticatedUserId,
          orderOwner
        });
        return {
          success: false,
          status: 'failed',
          orderId: cleanOrderId,
          errorCode: 'UNAUTHORIZED_ORDER',
          customerMessage: CUSTOMER_MESSAGES.unauthorized,
          message: 'Unauthorized: order belongs to another user'
        };
      }
    }

    const parsedNotes = safeParseNotes(order.notes);

    // 4. Idempotency: If order is already paid, return verified result without re-charging/re-deducting
    if (order.payment_status === 'success') {
      logPaymentEvent('info', 'ORDER_ALREADY_VERIFIED_AS_PAID', {
        orderId: cleanOrderId,
        externalReference: order.payment_reference,
        payheroReference: order.payhero_reference || parsedNotes.payhero_reference,
        mpesaReceiptNumber: order.mpesa_receipt_number || parsedNotes.mpesa_receipt_number,
        source
      });

      try {
        await sendOrderConfirmationEmailForOrder(cleanOrderId);
      } catch (e: any) {
        logPaymentEvent('warn', 'IDEMPOTENT_EMAIL_DISPATCH_WARN', {
          orderId: cleanOrderId,
          error: e?.message
        });
      }

      if (parsedNotes?.email_events?.admin_new_order?.status !== 'sent') {
        void triggerAdminPaidOrderNotificationNonBlocking(cleanOrderId, supabase, order.user_id);
      }

      const { data: items } = await supabase
        .from('order_items')
        .select('*')
        .eq('order_id', cleanOrderId);
      const { data: profile } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', order.user_id)
        .maybeSingle();

      return {
        success: true,
        status: 'paid',
        orderId: cleanOrderId,
        order,
        profile,
        items: items || [],
        mpesaReceiptNumber: order.mpesa_receipt_number || parsedNotes.mpesa_receipt_number || undefined,
        payheroReference: order.payhero_reference || parsedNotes.payhero_reference || undefined,
        externalReference: order.payment_reference || undefined,
        errorCode: 'PAYMENT_CONFIRMED',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.successful,
        message: 'Order is already authoritatively verified as paid',
        isDuplicateOrAlreadyProcessed: true
      };
    }

    // 5. Resolve ExternalReference & PayHero Reference and verify association with THIS order
    const sanitizeHeroRef = (v: any) => {
      const s = String(v || '').trim();
      return s && !s.startsWith('ord_') ? s : '';
    };
    const effectiveExternalRef =
      cleanRef || matchedTx?.external_reference || order.payment_reference || parsedNotes.payment_reference || '';
    const effectivePayheroRef =
      sanitizeHeroRef(cleanHeroRef) ||
      sanitizeHeroRef(matchedTx?.payhero_reference) ||
      sanitizeHeroRef(order.payhero_reference) ||
      sanitizeHeroRef(parsedNotes.payhero_reference) ||
      '';

    const referenceToQuery = effectivePayheroRef || effectiveExternalRef;

    if (!referenceToQuery) {
      logPaymentEvent('warn', 'MISSING_PAYMENT_REFERENCE', { orderId: cleanOrderId, source });
      return {
        success: false,
        status: 'pending',
        orderId: cleanOrderId,
        errorCode: 'MISSING_PAYMENT_REFERENCE',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.pending,
        message: 'No M-Pesa payment attempt has been initiated for this order yet.',
        retryable: false
      };
    }

    // Ensure embedded order ID inside external reference (ord_<orderId>_...) matches this order
    if (effectiveExternalRef.startsWith('ord_')) {
      const parts = effectiveExternalRef.split('_');
      if (parts.length >= 2) {
        const candidateNorm = normalizeAlphanumeric(parts[1]);
        const orderNorm = normalizeAlphanumeric(cleanOrderId);
        const orderNumNorm = normalizeAlphanumeric(order.order_number);
        const matchesOrderUuid =
          candidateNorm &&
          (candidateNorm === orderNorm ||
            (candidateNorm.length >= 12 && orderNorm.startsWith(candidateNorm)));
        const matchesOrderNum = Boolean(orderNumNorm && candidateNorm === orderNumNorm);
        if (candidateNorm && !matchesOrderUuid && !matchesOrderNum) {
          logPaymentEvent('error', 'PAYMENT_REFERENCE_ORDER_MISMATCH', {
            orderId: cleanOrderId,
            effectiveExternalRef,
            candidate: parts[1]
          });
          return {
            success: false,
            status: 'failed',
            orderId: cleanOrderId,
            errorCode: 'PAYHERO_REFERENCE_MISMATCH',
            customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
            message: 'Payment reference is not associated with this order'
          };
        }
      }
    }

    // Prevent reusing a reference already claimed by another paid order
    if (effectiveExternalRef) {
      const { data: existingPaidRefOrder } = await supabase
        .from('orders')
        .select('id, payment_status')
        .eq('payment_reference', effectiveExternalRef)
        .eq('payment_status', 'success')
        .neq('id', cleanOrderId)
        .maybeSingle();

      if (existingPaidRefOrder) {
        logPaymentEvent('error', 'DUPLICATE_PAYMENT_REFERENCE_ATTEMPT', {
          orderId: cleanOrderId,
          reference: effectiveExternalRef,
          existingOrderId: existingPaidRefOrder.id
        });
        return {
          success: false,
          status: 'failed',
          orderId: cleanOrderId,
          errorCode: 'DUPLICATE_REFERENCE',
          customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
          message: 'This payment reference was already used for another completed order'
        };
      }
    }

    if (effectivePayheroRef) {
      try {
        const { data: otherPaidHeroTx, error: heroTxErr } = await supabase
          .from('payment_transactions')
          .select('id, order_id')
          .eq('payhero_reference', effectivePayheroRef)
          .eq('payment_status', 'successful')
          .neq('order_id', cleanOrderId)
          .maybeSingle();
        if (!heroTxErr && otherPaidHeroTx) {
          logPaymentEvent('error', 'DUPLICATE_PAYHERO_REFERENCE_ATTEMPT', {
            orderId: cleanOrderId,
            payheroReference: effectivePayheroRef,
            existingOrderId: otherPaidHeroTx.order_id
          });
          return {
            success: false,
            status: 'failed',
            orderId: cleanOrderId,
            errorCode: 'DUPLICATE_REFERENCE',
            customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
            message: 'This PayHero transaction was already applied to another order'
          };
        }
      } catch {
        // Ignore if table not yet created
      }
    }

    // 6. Ensure a PayHero gateway reference exists before calling PayHero transaction-status.
    // Querying /api/v2/transaction-status with an un-initiated internal "ord_..." reference always returns 404
    // and would falsely mark a pending order as failed.
    if (!effectivePayheroRef) {
      logPaymentEvent('info', 'PAYHERO_REFERENCE_NOT_YET_ISSUED', {
        orderId: cleanOrderId,
        externalReference: effectiveExternalRef || undefined,
        orderPaymentStatus: order.payment_status,
        txStatus: matchedTx?.payment_status || undefined,
        source
      });
      const currentStatus =
        order.payment_status === 'cancelled' || matchedTx?.payment_status === 'cancelled'
          ? 'cancelled'
          : order.payment_status === 'failed' || matchedTx?.payment_status === 'failed'
          ? 'failed'
          : 'pending';
      return {
        success: false,
        status: currentStatus,
        orderId: cleanOrderId,
        externalReference: effectiveExternalRef || undefined,
        errorCode:
          currentStatus === 'failed'
            ? 'PAYHERO_FAILED'
            : currentStatus === 'cancelled'
            ? 'PAYHERO_CANCELLED'
            : 'PAYHERO_PENDING',
        customerMessage:
          currentStatus === 'failed'
            ? PAYHERO_CUSTOMER_MESSAGES.failed
            : currentStatus === 'cancelled'
            ? PAYHERO_CUSTOMER_MESSAGES.cancelled
            : PAYHERO_CUSTOMER_MESSAGES.pending,
        message:
          matchedTx?.result_description ||
          (currentStatus === 'failed'
            ? 'Previous M-Pesa STK Push could not be initiated. Please retry payment.'
            : 'No M-Pesa STK Push transaction reference has been issued for this order yet. Click Pay Now to send the prompt.'),
        retryable: false
      };
    }

    // Authoritatively verify against PayHero: GET /api/v2/transaction-status?reference=...
    const statusResult = await queryPayHeroTransactionStatus(effectivePayheroRef, fetchImpl);

    if (callbackPayload && matchedTx?.id) {
      await safeUpdatePaymentTransaction(supabase, { id: matchedTx.id }, {
        raw_callback_payload: callbackPayload
      });
    }

    if (!statusResult.reachable && statusResult.retryable) {
      logPaymentEvent('warn', 'PAYHERO_STATUS_UNREACHABLE', {
        orderId: cleanOrderId,
        referenceToQuery,
        message: statusResult.message,
        source
      });
      return {
        success: false,
        status: 'processing',
        orderId: cleanOrderId,
        payheroReference: effectivePayheroRef || undefined,
        externalReference: effectiveExternalRef || undefined,
        errorCode: 'VERIFICATION_DELAYED',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.verificationDelayed,
        message: statusResult.message,
        retryable: true
      };
    }

    // 7. Cross-verify returned ExternalReference & CheckoutRequestID against this order if PayHero returned them
    if (
      statusResult.externalReference &&
      effectiveExternalRef &&
      normalizeAlphanumeric(statusResult.externalReference) !== normalizeAlphanumeric(effectiveExternalRef)
    ) {
      // Also check if statusResult.externalReference is in order's historical references
      const pastRefs: string[] = Array.isArray(parsedNotes?.payment_references)
        ? parsedNotes.payment_references
        : [];
      const matchesHistoricalRef = pastRefs.some(
        (r) => normalizeAlphanumeric(r) === normalizeAlphanumeric(statusResult.externalReference)
      );
      if (!matchesHistoricalRef) {
        logPaymentEvent('error', 'PAYHERO_EXTERNAL_REFERENCE_MISMATCH', {
          orderId: cleanOrderId,
          expectedExternalRef: effectiveExternalRef,
          actualExternalRef: statusResult.externalReference
        });
        return {
          success: false,
          status: 'failed',
          orderId: cleanOrderId,
          errorCode: 'PAYHERO_REFERENCE_MISMATCH',
          customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
          message: 'Payment reference mismatch between order and PayHero transaction status.'
        };
      }
    }

    const finalExternalRef = statusResult.externalReference || effectiveExternalRef;
    const finalPayheroRef = statusResult.payheroReference || effectivePayheroRef;
    const finalCheckoutReqId =
      statusResult.checkoutRequestId || matchedTx?.checkout_request_id || order.checkout_request_id || '';
    const finalMpesaReceipt = statusResult.mpesaReceiptNumber || callbackMpesaReceipt || '';

    await insertPaymentAuditLog(supabase, {
      orderId: cleanOrderId,
      paymentReference: finalExternalRef,
      payheroReference: finalPayheroRef,
      mpesaReceiptNumber: finalMpesaReceipt || null,
      eventType: `payhero_verify_${statusResult.outcome}`,
      status: statusResult.outcome,
      amountKes: statusResult.amount ?? Number(order.total),
      source,
      rawPayload: statusResult.rawResponse || callbackPayload || null
    });

    // 8. Handle QUEUED / PROCESSING state
    if (statusResult.outcome === 'processing' || statusResult.outcome === 'pending') {
      logPaymentEvent('info', 'PAYHERO_PAYMENT_IN_PROGRESS', {
        orderId: cleanOrderId,
        externalReference: finalExternalRef,
        payheroReference: finalPayheroRef,
        gatewayStatus: statusResult.gatewayStatus,
        source
      });

      if (matchedTx?.id) {
        await safeUpdatePaymentTransaction(supabase, { id: matchedTx.id }, {
          payment_status: 'processing',
          payhero_reference: finalPayheroRef || null,
          checkout_request_id: finalCheckoutReqId || null,
          raw_status_response: statusResult.rawResponse || null
        });
      }

      const updatedNotes = {
        ...parsedNotes,
        payment_provider: 'payhero',
        paymentMethod: 'M-Pesa (PayHero)',
        payment_reference: finalExternalRef || parsedNotes.payment_reference,
        payhero_reference: finalPayheroRef || parsedNotes.payhero_reference,
        checkout_request_id: finalCheckoutReqId || parsedNotes.checkout_request_id
      };

      await safeUpdateOrderColumns(
        supabase,
        cleanOrderId,
        {
          payment_status: 'processing',
          payment_provider: 'payhero',
          payment_reference: finalExternalRef || order.payment_reference,
          payhero_reference: finalPayheroRef || order.payhero_reference,
          checkout_request_id: finalCheckoutReqId || order.checkout_request_id,
          notes: JSON.stringify(updatedNotes),
          updated_at: new Date().toISOString()
        },
        {
          payment_status: 'processing',
          payment_reference: finalExternalRef || order.payment_reference,
          notes: JSON.stringify(updatedNotes),
          updated_at: new Date().toISOString()
        },
        { onlyIfNotSuccess: true }
      );

      return {
        success: false,
        status: 'processing',
        orderId: cleanOrderId,
        payheroReference: finalPayheroRef || undefined,
        externalReference: finalExternalRef || undefined,
        errorCode: 'PAYMENT_PROCESSING',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.processing,
        message: 'M-Pesa STK Push is awaiting your PIN confirmation on your phone.',
        retryable: true
      };
    }

    // 9. Handle CANCELLED state (e.g. ResultCode 1032 / cancelled by user)
    if (statusResult.outcome === 'cancelled') {
      logPaymentEvent('info', 'PAYHERO_PAYMENT_CANCELLED', {
        orderId: cleanOrderId,
        externalReference: finalExternalRef,
        payheroReference: finalPayheroRef,
        resultCode: statusResult.resultCode,
        resultDescription: statusResult.resultDescription,
        source
      });

      if (matchedTx?.id) {
        await safeUpdatePaymentTransaction(
          supabase,
          { id: matchedTx.id },
          {
            payment_status: 'cancelled',
            result_code: statusResult.resultCode || '1032',
            result_description: statusResult.resultDescription || 'Cancelled by customer',
            raw_status_response: statusResult.rawResponse || null
          },
          true
        );
      }

      const updatedNotes = {
        ...parsedNotes,
        payment_provider: 'payhero',
        last_payment_error: statusResult.resultDescription || 'Payment prompt cancelled by customer'
      };

      await safeUpdateOrderColumns(
        supabase,
        cleanOrderId,
        {
          payment_status: 'cancelled',
          payment_provider: 'payhero',
          payment_reference: finalExternalRef || order.payment_reference,
          payhero_reference: finalPayheroRef || order.payhero_reference,
          notes: JSON.stringify(updatedNotes),
          updated_at: new Date().toISOString()
        },
        {
          payment_status: 'cancelled',
          payment_reference: finalExternalRef || order.payment_reference,
          notes: JSON.stringify(updatedNotes),
          updated_at: new Date().toISOString()
        },
        { onlyIfNotSuccess: true }
      );

      return {
        success: false,
        status: 'cancelled',
        orderId: cleanOrderId,
        payheroReference: finalPayheroRef || undefined,
        externalReference: finalExternalRef || undefined,
        errorCode: 'PAYHERO_CANCELLED',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.cancelled,
        message: 'M-Pesa payment prompt was cancelled on your phone. You can safely retry payment whenever ready.',
        retryable: false
      };
    }

    // 10. Handle FAILED state
    if (statusResult.outcome !== 'successful') {
      logPaymentEvent('warn', 'PAYHERO_PAYMENT_FAILED', {
        orderId: cleanOrderId,
        externalReference: finalExternalRef,
        payheroReference: finalPayheroRef,
        gatewayStatus: statusResult.gatewayStatus,
        resultCode: statusResult.resultCode,
        resultDescription: statusResult.resultDescription,
        source
      });

      if (matchedTx?.id) {
        await safeUpdatePaymentTransaction(
          supabase,
          { id: matchedTx.id },
          {
            payment_status: 'failed',
            result_code: statusResult.resultCode || null,
            result_description: statusResult.resultDescription || statusResult.message,
            raw_status_response: statusResult.rawResponse || null
          },
          true
        );
      }

      const updatedNotes = {
        ...parsedNotes,
        payment_provider: 'payhero',
        last_payment_error: statusResult.resultDescription || statusResult.message
      };

      await safeUpdateOrderColumns(
        supabase,
        cleanOrderId,
        {
          payment_status: 'failed',
          payment_provider: 'payhero',
          payment_reference: finalExternalRef || order.payment_reference,
          payhero_reference: finalPayheroRef || order.payhero_reference,
          notes: JSON.stringify(updatedNotes),
          updated_at: new Date().toISOString()
        },
        {
          payment_status: 'failed',
          payment_reference: finalExternalRef || order.payment_reference,
          notes: JSON.stringify(updatedNotes),
          updated_at: new Date().toISOString()
        },
        { onlyIfNotSuccess: true }
      );

      try {
        await sendPaymentFailedEmailForOrder(cleanOrderId, finalExternalRef || finalPayheroRef);
      } catch (failEmailErr: any) {
        logPaymentEvent('warn', 'PAYMENT_FAILED_EMAIL_ERROR', {
          orderId: cleanOrderId,
          error: failEmailErr?.message
        });
      }

      return {
        success: false,
        status: 'failed',
        orderId: cleanOrderId,
        payheroReference: finalPayheroRef || undefined,
        externalReference: finalExternalRef || undefined,
        errorCode: 'PAYHERO_FAILED',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
        message: statusResult.resultDescription
          ? `Payment failed: ${statusResult.resultDescription}`
          : statusResult.message,
        retryable: false
      };
    }

    // 11. PayHero independently returned SUCCESS -> Validate Amount & Receipt Uniqueness
    const expectedOrderTotalKes = Math.round(Number(order.total || 0) * 100) / 100;
    const verifiedAmountKes =
      statusResult.amount !== null
        ? statusResult.amount
        : callbackAmount !== undefined && callbackAmount !== null && Number.isFinite(Number(callbackAmount))
        ? Number(callbackAmount)
        : null;

    if (
      verifiedAmountKes !== null &&
      Math.abs(Number(verifiedAmountKes) - expectedOrderTotalKes) > 0.01
    ) {
      logPaymentEvent('error', 'PAYHERO_AMOUNT_MISMATCH', {
        orderId: cleanOrderId,
        expectedAmountKes: expectedOrderTotalKes,
        actualAmountKes: verifiedAmountKes,
        externalReference: finalExternalRef,
        payheroReference: finalPayheroRef
      });

      if (matchedTx?.id) {
        await safeUpdatePaymentTransaction(
          supabase,
          { id: matchedTx.id },
          {
            payment_status: 'failed',
            result_description: `Amount mismatch: expected KES ${expectedOrderTotalKes}, got KES ${verifiedAmountKes}`,
            raw_status_response: statusResult.rawResponse || null
          },
          true
        );
      }

      await safeUpdateOrderColumns(
        supabase,
        cleanOrderId,
        {
          payment_status: 'failed',
          payment_reference: finalExternalRef || order.payment_reference,
          updated_at: new Date().toISOString()
        },
        {
          payment_status: 'failed',
          payment_reference: finalExternalRef || order.payment_reference,
          updated_at: new Date().toISOString()
        },
        { onlyIfNotSuccess: true }
      );

      return {
        success: false,
        status: 'failed',
        orderId: cleanOrderId,
        errorCode: 'AMOUNT_MISMATCH',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
        message: `Payment amount mismatch. Expected KSh ${expectedOrderTotalKes}, received KSh ${verifiedAmountKes}.`
      };
    }

    // Ensure M-Pesa receipt hasn't already been used for a different order
    if (finalMpesaReceipt) {
      try {
        const { data: existingReceiptTx, error: receiptErr } = await supabase
          .from('payment_transactions')
          .select('id, order_id')
          .eq('mpesa_receipt_number', finalMpesaReceipt)
          .neq('order_id', cleanOrderId)
          .maybeSingle();

        if (!receiptErr && existingReceiptTx) {
          logPaymentEvent('error', 'DUPLICATE_MPESA_RECEIPT_ATTEMPT', {
            orderId: cleanOrderId,
            mpesaReceiptNumber: finalMpesaReceipt,
            existingOrderId: existingReceiptTx.order_id
          });
          return {
            success: false,
            status: 'failed',
            orderId: cleanOrderId,
            errorCode: 'DUPLICATE_REFERENCE',
            customerMessage: PAYHERO_CUSTOMER_MESSAGES.failed,
            message: 'This M-Pesa receipt number has already been applied to another order.'
          };
        }
      } catch {
        // Ignore if table not yet migrated
      }
    }

    const paidTimestamp = statusResult.transactionDate || new Date().toISOString();

    // 12. Atomically transition payment_transactions to 'successful'
    if (matchedTx?.id) {
      await safeUpdatePaymentTransaction(
        supabase,
        { id: matchedTx.id },
        {
          payment_status: 'successful',
          payhero_reference: finalPayheroRef || matchedTx.payhero_reference || null,
          checkout_request_id: finalCheckoutReqId || matchedTx.checkout_request_id || null,
          mpesa_receipt_number: finalMpesaReceipt || null,
          transaction_date: paidTimestamp,
          result_code: statusResult.resultCode || '0',
          result_description: statusResult.resultDescription || 'Success',
          raw_status_response: statusResult.rawResponse || null
        },
        true
      );
    }

    // 13. Atomically transition order to payment_status = 'success', status = 'processing'
    const updatedNotes: Record<string, any> = {
      ...parsedNotes,
      payment_provider: 'payhero',
      paymentMethod: 'M-Pesa (PayHero)',
      payment_reference: finalExternalRef || parsedNotes.payment_reference,
      payhero_reference: finalPayheroRef || parsedNotes.payhero_reference,
      checkout_request_id: finalCheckoutReqId || parsedNotes.checkout_request_id,
      mpesa_receipt_number: finalMpesaReceipt || parsedNotes.mpesa_receipt_number,
      paid_at: paidTimestamp
    };

    const { data: updatedOrder, error: updateErr } = await safeUpdateOrderColumns(
      supabase,
      cleanOrderId,
      {
        status: 'processing',
        payment_status: 'success',
        payment_provider: 'payhero',
        payment_reference: finalExternalRef || order.payment_reference,
        payhero_reference: finalPayheroRef || order.payhero_reference,
        checkout_request_id: finalCheckoutReqId || order.checkout_request_id,
        mpesa_receipt_number: finalMpesaReceipt || order.mpesa_receipt_number,
        paid_at: paidTimestamp,
        notes: JSON.stringify(updatedNotes),
        updated_at: new Date().toISOString()
      },
      {
        status: 'processing',
        payment_status: 'success',
        payment_reference: finalExternalRef || order.payment_reference,
        notes: JSON.stringify(updatedNotes),
        updated_at: new Date().toISOString()
      },
      { onlyIfNotSuccess: true, requireSelect: true }
    );

    if (updateErr) {
      logPaymentEvent('error', 'ORDER_UPDATE_DATABASE_ERROR', {
        orderId: cleanOrderId,
        error: updateErr.message
      });
      return {
        success: false,
        status: 'processing',
        orderId: cleanOrderId,
        errorCode: 'ORDER_UPDATE_FAILED',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.verificationDelayed,
        message: 'Failed to record payment confirmation in database',
        retryable: true
      };
    }

    const { data: items } = await supabase
      .from('order_items')
      .select('*')
      .eq('order_id', cleanOrderId);
    const { data: profile } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', order.user_id)
      .maybeSingle();

    if (!updatedOrder) {
      logPaymentEvent('info', 'ORDER_ALREADY_UPDATED_CONCURRENTLY', {
        orderId: cleanOrderId,
        externalReference: finalExternalRef,
        payheroReference: finalPayheroRef
      });
      return {
        success: true,
        status: 'paid',
        orderId: cleanOrderId,
        order,
        profile,
        items: items || [],
        mpesaReceiptNumber: finalMpesaReceipt || undefined,
        payheroReference: finalPayheroRef || undefined,
        externalReference: finalExternalRef || undefined,
        errorCode: 'PAYMENT_CONFIRMED',
        customerMessage: PAYHERO_CUSTOMER_MESSAGES.successful,
        message: 'Payment verified and recorded',
        isDuplicateOrAlreadyProcessed: true
      };
    }

    logPaymentEvent('info', 'PAYMENT_VERIFIED_SUCCESSFULLY', {
      orderId: cleanOrderId,
      externalReference: finalExternalRef,
      payheroReference: finalPayheroRef,
      mpesaReceiptNumber: finalMpesaReceipt,
      amountKsh: order.total,
      source
    });

    // 14a. Immediate In-App Notification to Admins (Order Received from User)
    try {
      const notesForAdmin = safeParseNotes(updatedOrder.notes);
      const customerName =
        notesForAdmin.contactDetails?.fullName ||
        notesForAdmin.shippingDetails?.recipientName ||
        profile?.full_name ||
        [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim() ||
        'Customer';
      const displayOrder =
        updatedOrder.order_number || `#ODA-${cleanOrderId.slice(0, 8).toUpperCase()}`;
      const totalKsh = Math.round(Number(updatedOrder.total || 0)).toLocaleString();
      await createAdminInAppNotification(supabase, {
        orderId: cleanOrderId,
        title: 'New Order Received! 📦',
        message: `Order ${displayOrder} (KSh ${totalKsh}) received from ${customerName}.`,
        type: `admin_new_order:${cleanOrderId}`
      });
      logPaymentEvent('info', 'ADMIN_ORDER_NOTIFICATION_CREATED', { orderId: cleanOrderId });
    } catch (adminNotifErr: any) {
      logPaymentEvent('warn', 'ADMIN_IN_APP_NOTIFICATION_WARNING', {
        orderId: cleanOrderId,
        error: adminNotifErr.message
      });
    }

    // 14. Deduct Stock atomically once on confirmed payment
    if (items && items.length > 0) {
      for (const item of items) {
        try {
          const { data: product } = await supabase
            .from('products')
            .select('id, name, stock')
            .eq('id', item.product_id)
            .single();

          if (product) {
            const prevStock = Number(product.stock || 0);
            const newStock = Math.max(0, prevStock - (item.quantity || 1));
            await supabase
              .from('products')
              .update({ stock: newStock })
              .eq('id', item.product_id);

            logPaymentEvent('info', 'PRODUCT_STOCK_DEDUCTED', {
              productId: item.product_id,
              deducted: item.quantity,
              newStock
            });
          }
        } catch (stockErr: any) {
          logPaymentEvent('warn', 'STOCK_DEDUCTION_ERROR', {
            productId: item.product_id,
            error: stockErr.message
          });
        }
      }
    }

    // 14b. Commit Flash Sale promo stock & Coupon/Campaign conversion attribution + Finance audit log
    try {
      await commitOrderPromotionsOnPaidPayment(supabase, updatedOrder, items || []);
      void recordAdminAuditLog(supabase, {
        actor: {
          userId: order.user_id || null,
          email: profile?.email || null,
          name: [profile?.first_name, profile?.last_name].filter(Boolean).join(' ').trim() || 'Customer',
          role: profile?.role || 'customer'
        },
        action: 'payment.verified',
        module: 'finance',
        entityType: 'orders',
        entityId: cleanOrderId,
        entityLabel: updatedOrder.order_number || cleanOrderId,
        newValues: {
          payment_status: 'success',
          total: Number(updatedOrder.total || 0),
          mpesa_receipt_number: finalMpesaReceipt || null,
          payhero_reference: finalPayheroRef || null,
          source
        }
      });
    } catch {
      // Non-fatal so verified order completion never fails
    }

    // 15. Send Order Confirmation SMS
    try {
      const notesAfter = safeParseNotes(updatedOrder.notes);
      if (notesAfter.sms_status !== 'sent') {
        const customerName =
          notesAfter.contactDetails?.fullName ||
          notesAfter.shippingDetails?.recipientName ||
          profile?.full_name ||
          'Customer';
        const phone =
          notesAfter.contactDetails?.userPhone ||
          notesAfter.shippingDetails?.recipientPhone ||
          order.payment_phone ||
          profile?.phone;

        if (phone) {
          await sendOrderSMS(cleanOrderId, phone, customerName, updatedOrder.total);
          notesAfter.sms_status = 'sent';
          await supabase
            .from('orders')
            .update({ notes: JSON.stringify(notesAfter) })
            .eq('id', cleanOrderId);
          logPaymentEvent('info', 'SMS_NOTIFICATION_DISPATCHED', { orderId: cleanOrderId, phone });
        }
      }
    } catch (smsError: any) {
      logPaymentEvent('warn', 'ORDER_SMS_ERROR', {
        orderId: cleanOrderId,
        error: smsError.message
      });
    }

    // 16. Send Confirmation Email (buyer + seller notification inside emailService) & Paid-Only Admin Email Alert
    try {
      const emailResult = await sendOrderConfirmationEmailForOrder(cleanOrderId);
      logPaymentEvent('info', 'CONFIRMATION_EMAIL_DISPATCH_RESULT', {
        orderId: cleanOrderId,
        emailResult: emailResult.success ? 'success' : emailResult.skipped ? 'skipped' : 'failed'
      });
    } catch (emailErr: any) {
      logPaymentEvent('warn', 'CONFIRMATION_EMAIL_ERROR', {
        orderId: cleanOrderId,
        error: emailErr.message
      });
    }

    void triggerAdminPaidOrderNotificationNonBlocking(cleanOrderId, supabase, order.user_id);

    // Notify assigned pickup hub in realtime that payment is confirmed
    const paidPickupHubId = updatedOrder.pickup_point_id || updatedNotes?.pickupPointId || order.pickup_point_id || null;
    if (paidPickupHubId) {
      await broadcastDeliveryHubUpdate(supabase, [paidPickupHubId], {
        type: 'order_paid',
        orderId: cleanOrderId,
        pickupPointId: paidPickupHubId
      });
    }

    // 17. In-App Notification to Buyer
    try {
      const displayOrder =
        updatedOrder.order_number || `#ODA-${cleanOrderId.slice(0, 8).toUpperCase()}`;
      const receiptNotice = finalMpesaReceipt ? ` (M-Pesa Receipt: ${finalMpesaReceipt})` : '';
      await supabase.from('notifications').insert([
        {
          user_id: order.user_id,
          order_id: cleanOrderId,
          title: 'Order Confirmed! 🛒',
          message: `Payment verified${receiptNotice}. Your order ${displayOrder} is confirmed and is being prepared.`,
          type: `order_status:confirmed:${cleanOrderId}`,
          is_read: false
        }
      ]);
      logPaymentEvent('info', 'ORDER_CONFIRMED_IN_APP_NOTIFICATION_CREATED', {
        orderId: cleanOrderId,
        userId: order.user_id
      });
    } catch (notifErr: any) {
      logPaymentEvent('warn', 'IN_APP_NOTIFICATION_WARNING', {
        orderId: cleanOrderId,
        error: notifErr.message
      });
    }

    return {
      success: true,
      status: 'paid',
      orderId: cleanOrderId,
      order: updatedOrder,
      profile,
      items: items || [],
      mpesaReceiptNumber: finalMpesaReceipt || undefined,
      payheroReference: finalPayheroRef || undefined,
      externalReference: finalExternalRef || undefined,
      errorCode: 'PAYMENT_CONFIRMED',
      customerMessage: PAYHERO_CUSTOMER_MESSAGES.successful,
      message: 'M-Pesa payment verified and order confirmed successfully'
    };
  })();

  if (lockKey) {
    inFlightVerificationLocks.set(lockKey, executionPromise);
  }
  try {
    return await executionPromise;
  } finally {
    if (lockKey) {
      inFlightVerificationLocks.delete(lockKey);
    }
  }
}
