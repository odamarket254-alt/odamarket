import { Request, Response } from 'express';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  processAuthoritativePaymentVerification,
  logPaymentEvent,
  normalizeUuid
} from './paymentVerificationService.js';
import { FetchLike, insertPaymentAuditLog } from './payheroService.js';

export interface ParsedPayHeroCallback {
  externalReference: string;
  payheroReference: string;
  checkoutRequestId: string;
  statusText: string;
  resultCode: string;
  resultDescription: string;
  mpesaReceiptNumber: string;
  amount: number | null;
  phoneNumber: string;
  transactionDate: string | null;
}

export function extractPayHeroCallbackFields(rawBody: any): ParsedPayHeroCallback {
  const root = rawBody && typeof rawBody === 'object' ? rawBody : {};
  const payload =
    root.response && typeof root.response === 'object'
      ? root.response
      : root.data && typeof root.data === 'object'
      ? root.data
      : root;

  const externalReference = String(
    payload.ExternalReference ||
      payload.external_reference ||
      root.ExternalReference ||
      root.external_reference ||
      ''
  ).trim();

  const payheroReference = String(
    payload.Reference ||
      payload.reference ||
      root.Reference ||
      root.reference ||
      ''
  ).trim();

  const checkoutRequestId = String(
    payload.CheckoutRequestID ||
      payload.checkout_request_id ||
      root.CheckoutRequestID ||
      root.checkout_request_id ||
      ''
  ).trim();

  const statusText = String(
    payload.Status || payload.status || root.Status || ''
  ).trim();

  const rawCode =
    payload.ResultCode !== undefined && payload.ResultCode !== null
      ? payload.ResultCode
      : payload.result_code;
  const resultCode = rawCode !== undefined && rawCode !== null ? String(rawCode).trim() : '';

  const resultDescription = String(
    payload.ResultDesc || payload.result_desc || payload.Message || payload.message || ''
  ).trim();

  const mpesaReceiptNumber = String(
    payload.MpesaReceiptNumber ||
      payload.mpesa_receipt_number ||
      payload.provider_reference ||
      payload.third_party_reference ||
      ''
  ).trim();

  const amountRaw = payload.Amount ?? payload.amount ?? root.Amount ?? root.amount ?? null;
  const amountNum =
    amountRaw !== null && amountRaw !== undefined && amountRaw !== ''
      ? Number(amountRaw)
      : null;

  const phoneNumber = String(
    payload.PhoneNumber || payload.Phone || payload.phone_number || ''
  ).trim();

  const transactionDate =
    payload.TransactionDate || payload.transaction_date || null;

  return {
    externalReference,
    payheroReference,
    checkoutRequestId,
    statusText,
    resultCode,
    resultDescription,
    mpesaReceiptNumber,
    amount: amountNum !== null && Number.isFinite(amountNum) ? amountNum : null,
    phoneNumber,
    transactionDate: transactionDate ? String(transactionDate) : null
  };
}

/**
 * Core processor for PayHero callback notifications.
 * Security rule: Treats incoming callback payloads strictly as untrusted notifications
 * and always verifies transaction outcome independently via PayHero GET /api/v2/transaction-status.
 */
export async function processPayHeroCallbackPayload(
  rawBody: any,
  deps: {
    supabaseClient?: SupabaseClient;
    fetchImpl?: FetchLike;
  } = {}
): Promise<{
  statusCode: number;
  body: Record<string, any>;
}> {
  const parsed = extractPayHeroCallbackFields(rawBody);

  logPaymentEvent('info', 'PAYHERO_CALLBACK_RECEIVED', {
    externalReference: parsed.externalReference,
    payheroReference: parsed.payheroReference,
    checkoutRequestId: parsed.checkoutRequestId,
    callbackStatus: parsed.statusText,
    resultCode: parsed.resultCode
  });

  if (!parsed.externalReference && !parsed.payheroReference && !parsed.checkoutRequestId) {
    logPaymentEvent('warn', 'PAYHERO_CALLBACK_MISSING_IDENTIFIERS', {});
    return {
      statusCode: 400,
      body: { received: false, error: 'Missing transaction reference identifiers' }
    };
  }

  let supabase = deps.supabaseClient || null;
  if (!supabase) {
    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '')
      .trim()
      .replace(/^["']|["']$/g, '');
    const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '')
      .trim()
      .replace(/^["']|["']$/g, '');
    if (supabaseUrl && supabaseServiceKey) {
      supabase = createClient(supabaseUrl, supabaseServiceKey);
    }
  }

  if (!supabase) {
    logPaymentEvent('error', 'PAYHERO_CALLBACK_DB_MISSING', {});
    return {
      statusCode: 500,
      body: { received: false, error: 'Payment service temporarily unavailable.' }
    };
  }

  // Resolve orderId using payment_transactions first, then orders, then embedded reference
  let orderId = '';

  try {
    if (parsed.externalReference) {
      const { data: txByExt, error } = await supabase
        .from('payment_transactions')
        .select('order_id')
        .eq('external_reference', parsed.externalReference)
        .maybeSingle();
      if (!error && txByExt?.order_id) {
        orderId = txByExt.order_id;
      }
    }
    if (!orderId && parsed.payheroReference) {
      const { data: txByHero, error } = await supabase
        .from('payment_transactions')
        .select('order_id')
        .eq('payhero_reference', parsed.payheroReference)
        .maybeSingle();
      if (!error && txByHero?.order_id) {
        orderId = txByHero.order_id;
      }
    }
    if (!orderId && parsed.checkoutRequestId) {
      const { data: txByReq, error } = await supabase
        .from('payment_transactions')
        .select('order_id')
        .eq('checkout_request_id', parsed.checkoutRequestId)
        .maybeSingle();
      if (!error && txByReq?.order_id) {
        orderId = txByReq.order_id;
      }
    }
  } catch {
    // Fallback below
  }

  if (!orderId && parsed.externalReference) {
    const { data: ordByRef } = await supabase
      .from('orders')
      .select('id')
      .eq('payment_reference', parsed.externalReference)
      .maybeSingle();
    if (ordByRef?.id) orderId = ordByRef.id;
  }

  if (!orderId && parsed.payheroReference) {
    const { data: ordByHero, error } = await supabase
      .from('orders')
      .select('id')
      .eq('payhero_reference', parsed.payheroReference)
      .maybeSingle();
    if (!error && ordByHero?.id) orderId = ordByHero.id;
  }

  if (!orderId && parsed.externalReference.startsWith('ord_')) {
    const parts = parsed.externalReference.split('_');
    if (parts.length >= 2) {
      const candidate = parts[1];
      const normCandidate = normalizeUuid(candidate);
      const { data: ordMatch } = await supabase
        .from('orders')
        .select('id')
        .or(`id.eq.${normCandidate},order_number.eq.${candidate}`)
        .maybeSingle();
      if (ordMatch?.id) {
        orderId = ordMatch.id;
      }
    }
  }

  if (!orderId) {
    logPaymentEvent('warn', 'PAYHERO_CALLBACK_NO_ORDER_ASSOCIATED', {
      externalReference: parsed.externalReference,
      payheroReference: parsed.payheroReference
    });
    await insertPaymentAuditLog(supabase, {
      paymentReference: parsed.externalReference || null,
      payheroReference: parsed.payheroReference || null,
      mpesaReceiptNumber: parsed.mpesaReceiptNumber || null,
      eventType: 'payhero_callback_unmatched',
      status: parsed.statusText || 'unmatched',
      amountKes: parsed.amount,
      source: 'webhook',
      rawPayload: rawBody
    });
    // Return 200 so gateway doesn't endlessly retry unmatched stray notifications
    return {
      statusCode: 200,
      body: { received: true, matched: false, message: 'Callback acknowledged (no matching order)' }
    };
  }

  // Always verify independently against PayHero /api/v2/transaction-status
  const result = await processAuthoritativePaymentVerification({
    orderId,
    reference: parsed.externalReference,
    payheroReference: parsed.payheroReference,
    checkoutRequestId: parsed.checkoutRequestId,
    callbackPayload: rawBody,
    callbackAmount: parsed.amount,
    callbackMpesaReceipt: parsed.mpesaReceiptNumber,
    source: 'webhook',
    fetchImpl: deps.fetchImpl,
    supabaseClient: supabase
  });

  logPaymentEvent('info', 'PAYHERO_CALLBACK_PROCESSED', {
    orderId,
    externalReference: parsed.externalReference,
    payheroReference: parsed.payheroReference,
    verifiedStatus: result.status,
    success: result.success,
    isDuplicate: Boolean(result.isDuplicateOrAlreadyProcessed)
  });

  return {
    statusCode: 200,
    body: {
      received: true,
      matched: true,
      orderId,
      status: result.status,
      success: result.success,
      duplicate: Boolean(result.isDuplicateOrAlreadyProcessed)
    }
  };
}

export async function handlePayHeroCallback(req: Request, res: Response) {
  try {
    let body = req.body;
    if (Buffer.isBuffer(body)) {
      body = JSON.parse(body.toString('utf8') || '{}');
    } else if (typeof body === 'string') {
      body = JSON.parse(body || '{}');
    }

    const out = await processPayHeroCallbackPayload(body);
    return res.status(out.statusCode).json(out.body);
  } catch (err: any) {
    logPaymentEvent('error', 'PAYHERO_CALLBACK_EXCEPTION', { error: err?.message });
    return res.status(500).json({ received: false, error: 'Callback processing error' });
  }
}
