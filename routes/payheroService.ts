import { SupabaseClient } from '@supabase/supabase-js';
import { normalizeKenyanPhone } from '../src/lib/kenyanPhone.js';

export const PAYHERO_BASE_URL = 'https://backend.payhero.co.ke';

export type CanonicalPaymentStatus =
  | 'pending'
  | 'processing'
  | 'successful'
  | 'failed'
  | 'cancelled';

export interface PayHeroConfig {
  username: string;
  password: string;
  channelId: number;
  callbackUrl: string;
  basicAuthHeader: string;
}

export interface PayHeroInitiateInput {
  amount: number;
  phoneNumber: string;
  externalReference: string;
  customerName?: string;
  callbackUrl?: string;
}

export interface PayHeroInitiateResult {
  success: boolean;
  status: 'processing' | 'failed';
  httpStatus?: number;
  gatewayError?: string;
  payheroReference?: string;
  checkoutRequestId?: string;
  gatewayStatus?: string;
  errorCode?:
    | 'CONFIG_MISSING'
    | 'INVALID_CREDENTIALS'
    | 'INVALID_CHANNEL_ID'
    | 'INSUFFICIENT_SERVICE_BALANCE'
    | 'INVALID_PHONE'
    | 'GATEWAY_UNAVAILABLE'
    | 'REJECTED';
  message: string;
  rawResponse?: any;
  retryable?: boolean;
}

export interface PayHeroTransactionStatusResult {
  reachable: boolean;
  httpStatus?: number;
  outcome: CanonicalPaymentStatus;
  gatewayStatus: string;
  payheroReference: string;
  externalReference: string;
  checkoutRequestId: string;
  mpesaReceiptNumber: string;
  amount: number | null;
  currency: string;
  phoneNumber: string;
  transactionDate: string | null;
  resultCode: string;
  resultDescription: string;
  errorCode?: string;
  message: string;
  rawResponse?: any;
  retryable?: boolean;
}

export type FetchLike = typeof fetch;

function cleanEnvVal(raw?: string): string {
  return (raw || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

export function getPayHeroConfig(): { ok: true; config: PayHeroConfig } | { ok: false; message: string } {
  const username = cleanEnvVal(process.env.PAYHERO_API_USERNAME);
  const password = cleanEnvVal(process.env.PAYHERO_API_PASSWORD);
  const explicitBasic = cleanEnvVal(process.env.PAYHERO_BASIC_AUTH_TOKEN || process.env.PAYHERO_AUTH_TOKEN);
  const channelIdRaw = cleanEnvVal(process.env.PAYHERO_CHANNEL_ID);

  let basicAuthHeader = '';

  if (explicitBasic) {
    if (/^basic\s+/i.test(explicitBasic)) {
      basicAuthHeader = `Basic ${explicitBasic.replace(/^basic\s+/i, '').trim()}`;
    } else if (explicitBasic.includes(':')) {
      basicAuthHeader = `Basic ${Buffer.from(explicitBasic, 'utf8').toString('base64')}`;
    } else {
      basicAuthHeader = `Basic ${explicitBasic}`;
    }
  } else if (username && password) {
    // Guard against accidentally pasting "Basic <base64(username:password)>" into PAYHERO_API_PASSWORD
    if (/^basic\s+/i.test(password)) {
      const candidateTok = password.replace(/^basic\s+/i, '').trim();
      const decoded = Buffer.from(candidateTok, 'base64').toString('utf8');
      if (decoded.startsWith(`${username}:`)) {
        basicAuthHeader = `Basic ${candidateTok}`;
      }
    }
    if (!basicAuthHeader) {
      const basicToken = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
      basicAuthHeader = `Basic ${basicToken}`;
    }
  } else if (/^basic\s+/i.test(username) && !password) {
    basicAuthHeader = `Basic ${username.replace(/^basic\s+/i, '').trim()}`;
  } else {
    return {
      ok: false,
      message: 'PayHero API credentials are not configured on the server.'
    };
  }

  const channelId = Number.parseInt(channelIdRaw, 10);
  if (!Number.isFinite(channelId) || channelId <= 0) {
    return {
      ok: false,
      message: 'PayHero payment channel ID is invalid or not configured on the server.'
    };
  }

  const fallbackBase = (
    cleanEnvVal(process.env.PUBLIC_SITE_URL) ||
    cleanEnvVal(process.env.APP_URL) ||
    'https://odamarket.co.ke'
  ).replace(/\/$/, '');
  const defaultCallback = `${fallbackBase}/api/payhero/callback`;

  const configuredCallback = cleanEnvVal(process.env.PAYHERO_CALLBACK_URL);
  let callbackUrl = defaultCallback;
  if (configuredCallback) {
    let candidate = configuredCallback;
    if (candidate.startsWith('/')) {
      candidate = `${fallbackBase}${candidate}`;
    } else if (!/^https?:\/\//i.test(candidate) && /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(candidate)) {
      candidate = `https://${candidate}`;
    }
    try {
      const parsedUrl = new URL(candidate);
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        callbackUrl = parsedUrl.toString();
      } else {
        console.warn(`[PayHero] Ignoring non-HTTP PAYHERO_CALLBACK_URL protocol (${parsedUrl.protocol}); falling back to ${defaultCallback}.`);
      }
    } catch {
      console.warn(`[PayHero] Ignoring invalid PAYHERO_CALLBACK_URL; falling back to ${defaultCallback}.`);
    }
  }

  return {
    ok: true,
    config: {
      username,
      password,
      channelId,
      callbackUrl,
      basicAuthHeader
    }
  };
}

export function classifyPayHeroApiError(
  httpStatus: number,
  rawBody: any,
  rawText = ''
): {
  errorCode: PayHeroInitiateResult['errorCode'];
  message: string;
  gatewayError: string;
  retryable: boolean;
} {
  const gatewayError = String(
    rawBody?.error_message ||
      rawBody?.message ||
      rawBody?.error ||
      rawBody?.detail ||
      rawText ||
      ''
  )
    .trim()
    .slice(0, 300);
  const msg = gatewayError.toLowerCase();

  if (
    msg.includes('channel') &&
    (msg.includes('not found') ||
      msg.includes('invalid') ||
      msg.includes('does not exist') ||
      msg.includes('belong') ||
      msg.includes('active') ||
      msg.includes('authorized') ||
      msg.includes('permission') ||
      msg.includes('forbidden') ||
      httpStatus === 401 ||
      httpStatus === 403 ||
      httpStatus === 404)
  ) {
    return {
      errorCode: 'INVALID_CHANNEL_ID',
      message: 'Payment channel configuration is currently unavailable. Please contact ODA Market support.',
      gatewayError,
      retryable: false
    };
  }

  if (
    msg.includes('balance') ||
    msg.includes('wallet') ||
    msg.includes('insufficient') ||
    msg.includes('service charge') ||
    httpStatus === 402
  ) {
    return {
      errorCode: 'INSUFFICIENT_SERVICE_BALANCE',
      message: 'M-Pesa payment gateway is temporarily unable to process prompts. Please try again shortly or contact support.',
      gatewayError,
      retryable: true
    };
  }

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    msg.includes('unauthorized') ||
    msg.includes('credential') ||
    msg.includes('authentication')
  ) {
    return {
      errorCode: 'INVALID_CREDENTIALS',
      message: 'Payment gateway authentication failed on the server. Please contact ODA Market support.',
      gatewayError,
      retryable: false
    };
  }

  if (msg.includes('phone') || msg.includes('msisdn') || msg.includes('mobile')) {
    return {
      errorCode: 'INVALID_PHONE',
      message: 'The phone number provided could not receive an M-Pesa prompt. Verify your Safaricom number and try again.',
      gatewayError,
      retryable: false
    };
  }

  if (httpStatus >= 500 || httpStatus === 408 || httpStatus === 429) {
    return {
      errorCode: 'GATEWAY_UNAVAILABLE',
      message: 'M-Pesa gateway is temporarily busy. Please try again in a moment.',
      gatewayError,
      retryable: true
    };
  }

  return {
    errorCode: 'REJECTED',
    message: 'Unable to initiate M-Pesa STK Push. Please check your phone number and try again.',
    gatewayError,
    retryable: false
  };
}

export function mapPayHeroStatusToCanonical(
  gatewayStatus: string | null | undefined,
  resultCode?: string | number | null,
  resultDescription?: string | null
): CanonicalPaymentStatus {
  const normStatus = String(gatewayStatus || '').trim().toUpperCase();
  const normCode = resultCode !== undefined && resultCode !== null ? String(resultCode).trim() : '';
  const normDesc = String(resultDescription || '').trim().toLowerCase();

  if (
    normStatus === 'CANCELLED' ||
    normStatus === 'CANCELED' ||
    normCode === '1032' ||
    normDesc.includes('cancel')
  ) {
    return 'cancelled';
  }

  if (normStatus === 'SUCCESS' || normStatus === 'SUCCESSFUL' || normStatus === 'COMPLETED') {
    return 'successful';
  }

  if (normStatus === 'QUEUED' || normStatus === 'PENDING' || normStatus === 'PROCESSING' || normStatus === 'INITIATED') {
    return 'processing';
  }

  if (normStatus === 'FAILED' || normStatus === 'TIMEOUT' || normStatus === 'EXPIRED' || normStatus === 'REJECTED') {
    return 'failed';
  }

  // Fallback on Safaricom result codes if status field is empty
  if (normCode === '0' || normCode === '0000') {
    return 'successful';
  }
  if (normCode && normCode !== '0' && normCode !== '0000') {
    return 'failed';
  }

  return 'processing';
}

/**
 * Initiates an M-Pesa STK Push payment via PayHero v2 API on the server.
 */
export async function initiatePayHeroPayment(
  input: PayHeroInitiateInput,
  fetchImpl: FetchLike = fetch
): Promise<PayHeroInitiateResult> {
  const cfgRes = getPayHeroConfig();
  if (cfgRes.ok === false) {
    return {
      success: false,
      status: 'failed',
      errorCode: 'CONFIG_MISSING',
      message: cfgRes.message,
      retryable: false
    };
  }

  const phoneCheck = normalizeKenyanPhone(input.phoneNumber);
  if (!phoneCheck.valid) {
    return {
      success: false,
      status: 'failed',
      errorCode: 'INVALID_PHONE',
      message: phoneCheck.error || 'Invalid Kenyan M-Pesa phone number.',
      retryable: false
    };
  }

  const cleanAmount = Math.round(Number(input.amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount < 1) {
    return {
      success: false,
      status: 'failed',
      errorCode: 'REJECTED',
      message: 'Order payment amount must be at least KSh 1.',
      retryable: false
    };
  }

  const payload: Record<string, any> = {
    amount: cleanAmount,
    phone_number: phoneCheck.normalized,
    channel_id: cfgRes.config.channelId,
    provider: 'm-pesa',
    external_reference: input.externalReference,
    callback_url: input.callbackUrl || cfgRes.config.callbackUrl
  };

  if (input.customerName && input.customerName.trim()) {
    payload.customer_name = input.customerName.trim().slice(0, 100);
  }

  try {
    const postPayment = async (channelIdToUse: number) => {
      const response = await fetchImpl(`${PAYHERO_BASE_URL}/api/v2/payments`, {
        method: 'POST',
        headers: {
          Authorization: cfgRes.config.basicAuthHeader,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({ ...payload, channel_id: channelIdToUse }),
        signal: AbortSignal.timeout(25000)
      });

      const rawText = await response.text();
      let body: any = {};
      try {
        body = rawText ? JSON.parse(rawText) : {};
      } catch {
        body = { rawText: rawText.slice(0, 300) };
      }
      return { response, rawText, body };
    };

    let { response, rawText, body } = await postPayment(cfgRes.config.channelId);

    if (!response.ok || body?.success === false) {
      let classified = classifyPayHeroApiError(response.status, body, rawText);

      // On 401/403/404, verify against /api/v2/payment_channels to distinguish true credential failures
      // from a wrong/stale PAYHERO_CHANNEL_ID and safely auto-resolve if the account has 1 active channel.
      if (
        response.status === 401 ||
        response.status === 403 ||
        response.status === 404 ||
        classified.errorCode === 'INVALID_CREDENTIALS' ||
        classified.errorCode === 'INVALID_CHANNEL_ID'
      ) {
        try {
          const chResp = await fetchImpl(`${PAYHERO_BASE_URL}/api/v2/payment_channels`, {
            method: 'GET',
            headers: {
              Authorization: cfgRes.config.basicAuthHeader,
              Accept: 'application/json'
            },
            signal: AbortSignal.timeout(10000)
          });

          if (chResp.ok) {
            const chJson: any = await chResp.json().catch(() => null);
            const channels: any[] = Array.isArray(chJson?.payment_channels)
              ? chJson.payment_channels
              : Array.isArray(chJson?.results)
              ? chJson.results
              : Array.isArray(chJson?.data)
              ? chJson.data
              : Array.isArray(chJson)
              ? chJson
              : [];

            const configuredMatches = channels.some(
              (c) => Number(c?.id ?? c?.channel_id) === cfgRes.config.channelId
            );

            if (!configuredMatches) {
              const activeChannels = channels.filter(
                (c) =>
                  c?.is_active !== false &&
                  c?.active !== false &&
                  String(c?.status || '').toLowerCase() !== 'inactive'
              );
              const soleChannelId =
                activeChannels.length === 1
                  ? Number(activeChannels[0]?.id ?? activeChannels[0]?.channel_id)
                  : NaN;

              if (Number.isFinite(soleChannelId) && soleChannelId > 0) {
                console.warn(
                  `[PayHero] Configured PAYHERO_CHANNEL_ID (${cfgRes.config.channelId}) was not found in PayHero account channels; retrying with sole active channel ${soleChannelId}. Please update PAYHERO_CHANNEL_ID=${soleChannelId}.`
                );
                const retryRes = await postPayment(soleChannelId);
                response = retryRes.response;
                rawText = retryRes.rawText;
                body = retryRes.body;
                if (!response.ok || body?.success === false) {
                  classified = classifyPayHeroApiError(response.status, body, rawText);
                }
              } else {
                const availIds = channels.map((c) => Number(c?.id ?? c?.channel_id)).filter(Boolean);
                return {
                  success: false,
                  status: 'failed',
                  httpStatus: response.status,
                  gatewayError: `Configured PAYHERO_CHANNEL_ID=${cfgRes.config.channelId} not found in PayHero account channels [${availIds.join(', ')}].`,
                  errorCode: 'INVALID_CHANNEL_ID',
                  message: 'Payment channel configuration is currently unavailable. Please contact ODA Market support.',
                  rawResponse: body,
                  retryable: false
                };
              }
            }
          }
        } catch {
          // Keep original classification if channel verification call fails
        }
      }

      // If PayHero still returned 400 request_failed, check whether service_wallet balance is 0 / PENDING
      if ((!response.ok || body?.success === false) && response.status === 400 && classified.errorCode === 'REJECTED') {
        try {
          const wResp = await fetchImpl(`${PAYHERO_BASE_URL}/api/v2/wallets?wallet_type=service_wallet`, {
            method: 'GET',
            headers: {
              Authorization: cfgRes.config.basicAuthHeader,
              Accept: 'application/json'
            },
            signal: AbortSignal.timeout(8000)
          });
          if (wResp.ok) {
            const wJson: any = await wResp.json().catch(() => null);
            const availBal = Number(wJson?.available_balance ?? 0);
            const wStatus = String(wJson?.wallet_status || '').toUpperCase();
            if (Number.isFinite(availBal) && availBal <= 0) {
              return {
                success: false,
                status: 'failed',
                httpStatus: response.status,
                gatewayError: `${classified.gatewayError || 'request_failed'} (PayHero service_wallet status=${wStatus || 'UNKNOWN'}, available_balance=${availBal} KES — top up your PayHero Service Wallet)`,
                errorCode: 'INSUFFICIENT_SERVICE_BALANCE',
                message: 'M-Pesa payment gateway is temporarily unable to process prompts. Please try again shortly or contact support.',
                rawResponse: body,
                retryable: true
              };
            }
            if (wStatus === 'PENDING') {
              return {
                success: false,
                status: 'failed',
                httpStatus: response.status,
                gatewayError: `${classified.gatewayError || 'request_failed'} (PayHero service_wallet status=PENDING, available_balance=${availBal} KES — verify/activate your PayHero Service Wallet or Till channel in PayHero)`,
                errorCode: 'INSUFFICIENT_SERVICE_BALANCE',
                message: 'M-Pesa payment gateway account activation is pending on PayHero. Please contact ODA Market support.',
                rawResponse: body,
                retryable: false
              };
            }
          }
        } catch {
          // Non-fatal diagnostic check
        }
      }

      if (!response.ok || body?.success === false) {
        return {
          success: false,
          status: 'failed',
          httpStatus: response.status,
          gatewayError: classified.gatewayError,
          errorCode: classified.errorCode,
          message: classified.message,
          rawResponse: body,
          retryable: classified.retryable
        };
      }
    }

    const payheroReference = String(
      body?.reference || body?.Reference || body?.data?.reference || ''
    ).trim();
    const checkoutRequestId = String(
      body?.CheckoutRequestID || body?.checkout_request_id || body?.data?.CheckoutRequestID || ''
    ).trim();
    const gatewayStatus = String(body?.status || body?.Status || 'QUEUED').trim();

    if (!payheroReference && !checkoutRequestId) {
      return {
        success: false,
        status: 'failed',
        errorCode: 'REJECTED',
        message: 'PayHero did not return a transaction reference for the STK Push.',
        rawResponse: body,
        retryable: true
      };
    }

    return {
      success: true,
      status: 'processing',
      payheroReference: payheroReference || undefined,
      checkoutRequestId: checkoutRequestId || undefined,
      gatewayStatus,
      message: 'M-Pesa STK Push sent! Check your phone and enter your M-Pesa PIN.',
      rawResponse: body,
      retryable: true
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      success: false,
      status: 'failed',
      errorCode: 'GATEWAY_UNAVAILABLE',
      message: isTimeout
        ? 'M-Pesa STK Push request timed out. Please check your phone or verify payment status before retrying.'
        : 'Network error reaching PayHero payment gateway. Please try again.',
      retryable: true
    };
  }
}

/**
 * Authoritatively queries PayHero's transaction status endpoint:
 * GET /api/v2/transaction-status?reference=TRANSACTION_REFERENCE
 */
export async function queryPayHeroTransactionStatus(
  reference: string,
  fetchImpl: FetchLike = fetch
): Promise<PayHeroTransactionStatusResult> {
  const cleanRef = String(reference || '').trim();
  if (!cleanRef) {
    return {
      reachable: false,
      outcome: 'pending',
      gatewayStatus: '',
      payheroReference: '',
      externalReference: '',
      checkoutRequestId: '',
      mpesaReceiptNumber: '',
      amount: null,
      currency: 'KES',
      phoneNumber: '',
      transactionDate: null,
      resultCode: '',
      resultDescription: '',
      message: 'Missing transaction reference for PayHero verification.',
      retryable: false
    };
  }

  const cfgRes = getPayHeroConfig();
  if (cfgRes.ok === false) {
    return {
      reachable: false,
      outcome: 'processing',
      gatewayStatus: 'CONFIG_MISSING',
      payheroReference: cleanRef,
      externalReference: '',
      checkoutRequestId: '',
      mpesaReceiptNumber: '',
      amount: null,
      currency: 'KES',
      phoneNumber: '',
      transactionDate: null,
      resultCode: '',
      resultDescription: '',
      errorCode: 'CONFIG_MISSING',
      message: cfgRes.message,
      retryable: true
    };
  }

  try {
    const url = `${PAYHERO_BASE_URL}/api/v2/transaction-status?reference=${encodeURIComponent(cleanRef)}`;
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Authorization: cfgRes.config.basicAuthHeader,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(15000)
    });

    const rawText = await response.text();
    let body: any = {};
    try {
      body = rawText ? JSON.parse(rawText) : {};
    } catch {
      body = { rawText: rawText.slice(0, 300) };
    }

    if (!response.ok) {
      const classified = classifyPayHeroApiError(response.status, body, rawText);
      const isNotFound = response.status === 404;
      const looksLikeInternalOrdRef = cleanRef.startsWith('ord_');
      return {
        reachable: false,
        httpStatus: response.status,
        outcome: isNotFound ? 'failed' : 'processing',
        gatewayStatus: String(response.status),
        payheroReference: looksLikeInternalOrdRef ? '' : cleanRef,
        externalReference: looksLikeInternalOrdRef ? cleanRef : '',
        checkoutRequestId: '',
        mpesaReceiptNumber: '',
        amount: null,
        currency: 'KES',
        phoneNumber: '',
        transactionDate: null,
        resultCode: '',
        resultDescription: classified.gatewayError || '',
        errorCode: classified.errorCode,
        message: isNotFound
          ? 'Transaction reference not found on PayHero.'
          : classified.message,
        rawResponse: body,
        retryable: !isNotFound
      };
    }

    const src = body?.data && typeof body.data === 'object' ? body.data : body;
    const gatewayStatus = String(src?.status || src?.Status || '').trim();
    const resultCode =
      src?.ResultCode !== undefined && src?.ResultCode !== null
        ? String(src.ResultCode)
        : src?.result_code !== undefined && src?.result_code !== null
        ? String(src.result_code)
        : '';
    const resultDescription = String(
      src?.ResultDesc || src?.result_desc || src?.message || src?.Message || ''
    ).trim();

    const outcome = mapPayHeroStatusToCanonical(gatewayStatus, resultCode, resultDescription);

    const parsedAmountRaw = src?.amount ?? src?.Amount ?? null;
    const parsedAmount =
      parsedAmountRaw !== null && parsedAmountRaw !== undefined && parsedAmountRaw !== ''
        ? Number(parsedAmountRaw)
        : null;

    const mpesaReceiptNumber = String(
      src?.provider_reference ||
        src?.third_party_reference ||
        src?.MpesaReceiptNumber ||
        src?.mpesa_receipt_number ||
        ''
    ).trim();

    const payheroReference = String(src?.reference || src?.Reference || cleanRef).trim();
    const externalReference = String(
      src?.external_reference || src?.ExternalReference || ''
    ).trim();
    const checkoutRequestId = String(
      src?.CheckoutRequestID || src?.checkout_request_id || ''
    ).trim();
    const phoneNumber = String(
      src?.phone_number || src?.PhoneNumber || src?.Phone || ''
    ).trim();
    const transactionDate =
      src?.transaction_date || src?.TransactionDate || null;

    return {
      reachable: true,
      httpStatus: response.status,
      outcome,
      gatewayStatus: gatewayStatus || outcome.toUpperCase(),
      payheroReference,
      externalReference,
      checkoutRequestId,
      mpesaReceiptNumber,
      amount: parsedAmount !== null && Number.isFinite(parsedAmount) ? parsedAmount : null,
      currency: String(src?.currency || 'KES').toUpperCase(),
      phoneNumber,
      transactionDate: transactionDate ? String(transactionDate) : null,
      resultCode,
      resultDescription,
      message:
        outcome === 'successful'
          ? 'M-Pesa payment confirmed by PayHero.'
          : outcome === 'cancelled'
          ? 'M-Pesa payment was cancelled on the customer phone.'
          : outcome === 'failed'
          ? resultDescription || 'M-Pesa payment failed or timed out.'
          : 'M-Pesa payment is still awaiting Safaricom confirmation.',
      rawResponse: body,
      retryable: outcome === 'processing' || outcome === 'pending'
    };
  } catch (err: any) {
    return {
      reachable: false,
      outcome: 'processing',
      gatewayStatus: 'NETWORK_ERROR',
      payheroReference: cleanRef,
      externalReference: '',
      checkoutRequestId: '',
      mpesaReceiptNumber: '',
      amount: null,
      currency: 'KES',
      phoneNumber: '',
      transactionDate: null,
      resultCode: '',
      resultDescription: '',
      errorCode: 'GATEWAY_UNAVAILABLE',
      message: 'Network error verifying PayHero transaction status. Payment remains pending reconciliation.',
      retryable: true
    };
  }
}

export function isMissingPaymentTableError(error: any): boolean {
  const code = String(error?.code || '');
  const msg = String(error?.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === '42703' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('column')
  );
}

export async function insertPaymentAuditLog(
  supabase: SupabaseClient,
  entry: {
    orderId?: string | null;
    paymentReference?: string | null;
    payheroReference?: string | null;
    mpesaReceiptNumber?: string | null;
    eventType: string;
    status: string;
    amountKes?: number | null;
    source: string;
    rawPayload?: any;
  }
): Promise<void> {
  try {
    const amountKobo =
      typeof entry.amountKes === 'number' && Number.isFinite(entry.amountKes)
        ? Math.round(entry.amountKes * 100)
        : null;

    const { error } = await supabase.from('payment_verification_logs').insert({
      order_id: entry.orderId || null,
      payment_reference: entry.paymentReference || entry.payheroReference || null,
      payhero_reference: entry.payheroReference || null,
      mpesa_receipt_number: entry.mpesaReceiptNumber || null,
      payment_provider: 'payhero',
      event_type: entry.eventType,
      status: entry.status,
      amount_kobo: amountKobo,
      currency: 'KES',
      source: entry.source,
      raw_payload: entry.rawPayload || null
    });

    if (error && isMissingPaymentTableError(error)) {
      // Fallback without newly added columns if migration has not yet run
      await supabase.from('payment_verification_logs').insert({
        order_id: entry.orderId || null,
        payment_reference: entry.paymentReference || entry.payheroReference || null,
        event_type: entry.eventType,
        status: entry.status,
        amount_kobo: amountKobo,
        currency: 'KES',
        source: entry.source,
        raw_payload: entry.rawPayload || null
      });
    }
  } catch {
    // Non-fatal audit logging guard
  }
}
