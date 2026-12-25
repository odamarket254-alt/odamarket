/**
 * ODA Market — Centralized Isomorphic Error Classification, Sanitization & Customer Messaging
 *
 * Pure TypeScript module with zero browser-only DOM globals at module top level so it can
 * run identically on the Vite React frontend and the Node/Express backend.
 */

export type AppErrorCategory =
  | 'network'
  | 'http'
  | 'auth'
  | 'session'
  | 'database'
  | 'validation'
  | 'upload'
  | 'payment'
  | 'order'
  | 'unknown';

export type ErrorOperation =
  | 'general'
  | 'login'
  | 'register'
  | 'password_reset'
  | 'otp'
  | 'session'
  | 'product_load'
  | 'catalog_load'
  | 'cart'
  | 'wishlist'
  | 'order_create'
  | 'order_update'
  | 'order_load'
  | 'payment_initiate'
  | 'payment_verify'
  | 'payment_callback'
  | 'upload'
  | 'profile_update'
  | 'address_save'
  | 'support'
  | 'notification'
  | 'admin';

export const CUSTOMER_MESSAGES = {
  general: 'Something went wrong. Please try again.',
  network: 'Unable to connect. Check your internet connection.',
  timeout: 'This is taking longer than expected. Please check your connection and try again.',
  login: "We couldn't sign you in. Check your details.",
  emailNotConfirmed: 'Please confirm your email before signing in. Check your inbox for the verification link.',
  accountDeactivated: 'Your account is currently deactivated. Please contact ODA Market support.',
  sessionExpired: 'Your session has expired. Please sign in again.',
  unauthorized: "You don't have permission to perform this action.",
  notFound: "We couldn't find what you were looking for.",
  conflict: 'This record already exists or conflicts with a recent change.',
  validation: 'Please check the highlighted details and try again.',
  rateLimited: "Too many requests right now. Please wait a moment and try again.",
  productLoad: "We couldn't load this product right now.",
  catalogLoad: "We couldn't load products right now. Please refresh or try again.",
  orderFailure: "We couldn't process your order. Please try again.",
  orderNotFound: "We couldn't find that order. Please check your order details.",
  paymentPending: 'Your payment is being confirmed. Please wait.',
  paymentFailure: "We couldn't complete your payment. You can try again.",
  uploadFailure: "We couldn't upload your file. Please try again.",
  uploadTooLarge: 'This file is too large. Please choose a smaller file.',
  uploadInvalidType: 'Unsupported file format. Please choose a valid image or PDF file.',
  supportFailure: "We couldn't send your message right now. Please try again.",
} as const;

export const PAYHERO_CUSTOMER_MESSAGES = {
  pending: 'We are waiting for your M-Pesa payment confirmation.',
  processing: 'Your payment is being processed.',
  successful: 'Payment received successfully! Your order is confirmed.',
  failed: 'Your payment could not be completed. Please try again.',
  cancelled: 'Payment was cancelled. You can try again.',
  verificationDelayed: "We haven't received payment confirmation yet. Please check again shortly.",
  invalidPhone: 'Please enter a valid Kenyan M-Pesa phone number (e.g. 0712345678).',
  gatewayBusy: 'M-Pesa payment service is temporarily busy. Please try again shortly.',
} as const;

export interface ErrorContext {
  operation?: ErrorOperation;
  httpStatus?: number;
  requestId?: string;
  orderId?: string;
  transactionRef?: string;
  fallbackMessage?: string;
  isOffline?: boolean;
}

export interface NormalizedAppError {
  category: AppErrorCategory;
  code: string;
  httpStatus?: number;
  customerMessage: string;
  technicalMessage: string;
  retryable: boolean;
  isSessionExpired: boolean;
  isNetworkError: boolean;
  requestId?: string;
}

const SENSITIVE_FIELD_PATTERNS = [
  'password',
  'passcode',
  'pin',
  'otp',
  'token',
  'secret',
  'authorization',
  'apikey',
  'api_key',
  'cookie',
  'cvv',
  'cvc',
  'card_number',
  'cardnumber',
  'encrypted_session',
  'basicauth',
  'private_key',
  'service_role',
];

export function generateRequestId(prefix = 'oda'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function sanitizeLogString(raw: string): string {
  if (!raw) return '';
  return raw
    // Redact Bearer / Basic tokens
    .replace(/(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '$1 [REDACTED]')
    // Redact JWTs
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED_JWT]')
    // Redact Resend / PayHero style keys
    .replace(/\bre_[A-Za-z0-9_]{12,}\b/g, '[REDACTED_KEY]')
    // Redact inline OTPs/PINs in logs
    .replace(/("?(?:otp|pin|password|token|secret|authorization|cookie|cvv)"?\s*[:=]\s*)"?[^",\s}]+"?/gi, '$1"[REDACTED]"')
    .slice(0, 1200);
}

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 4) return '[TRUNCATED]';

  if (typeof value === 'string') {
    return sanitizeLogString(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeLogString(value.message),
      code: (value as any).code,
      status: (value as any).status ?? (value as any).statusCode,
    };
  }

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactSensitiveData(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (SENSITIVE_FIELD_PATTERNS.some((pat) => lower.includes(pat))) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return out;
  }

  return String(value);
}

function extractRawMessageAndCode(error: unknown): {
  message: string;
  code: string;
  status?: number;
  name: string;
} {
  if (!error) {
    return { message: '', code: 'UNKNOWN_ERROR', name: 'Error' };
  }

  if (typeof error === 'string') {
    return { message: error, code: 'ERROR', name: 'Error' };
  }

  if (typeof error === 'object') {
    const err = error as Record<string, any>;
    const message = String(
      err.message ||
        err.error_description ||
        err.error ||
        err.details ||
        err.statusText ||
        ''
    ).trim();
    const code = String(err.code || err.errorCode || err.error_code || err.name || 'ERROR').trim();
    const rawStatus = err.status ?? err.statusCode ?? err.httpStatus;
    const status = typeof rawStatus === 'number' && Number.isFinite(rawStatus) ? rawStatus : undefined;
    const name = String(err.name || 'Error').trim();
    return { message, code, status, name };
  }

  return { message: String(error), code: 'UNKNOWN_ERROR', name: 'Error' };
}

export function isNetworkError(error: unknown, isOffline?: boolean): boolean {
  if (isOffline) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;

  const { message, name, code } = extractRawMessageAndCode(error);
  const lower = message.toLowerCase();
  const codeUpper = code.toUpperCase();

  return (
    name === 'TypeError' && (lower.includes('fetch') || lower.includes('network')) ||
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    codeUpper === 'ECONNREFUSED' ||
    codeUpper === 'ECONNRESET' ||
    codeUpper === 'ENOTFOUND' ||
    codeUpper === 'ETIMEDOUT' ||
    codeUpper === 'ERR_NETWORK' ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('load failed') ||
    lower.includes('the internet connection appears to be offline')
  );
}

export function isSessionExpiredError(
  error: unknown,
  httpStatus?: number,
  operation?: ErrorOperation
): boolean {
  const { message, code, status } = extractRawMessageAndCode(error);
  const effectiveStatus = httpStatus ?? status;
  const lower = message.toLowerCase();
  const codeLower = code.toLowerCase();

  if (
    codeLower.includes('refresh_token') ||
    codeLower.includes('session_not_found') ||
    codeLower === 'pgrst301' ||
    lower.includes('refresh token') ||
    lower.includes('invalid refresh token') ||
    lower.includes('jwt expired') ||
    lower.includes('session expired') ||
    lower.includes('session has expired') ||
    lower.includes('session_not_found') ||
    lower.includes('auth session missing') ||
    lower.includes('invalid or expired token') ||
    lower.includes('invalid or expired session token') ||
    lower.includes('invalid user session')
  ) {
    return true;
  }

  if (operation === 'login') {
    return false;
  }

  if (
    effectiveStatus === 401 &&
    !lower.includes('invalid login') &&
    !lower.includes('credential') &&
    !lower.includes("couldn't sign you in") &&
    !lower.includes('check your details') &&
    !lower.includes('email not confirmed') &&
    !codeLower.includes('invalid_credentials') &&
    !codeLower.includes('email_not_confirmed')
  ) {
    return true;
  }

  return false;
}

function isTimeoutMessage(error: unknown): boolean {
  const { message, name, code } = extractRawMessageAndCode(error);
  const lower = message.toLowerCase();
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    code.toUpperCase() === 'ETIMEDOUT' ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  );
}

function getOperationFallback(operation?: ErrorOperation, explicitFallback?: string): string {
  if (explicitFallback) return explicitFallback;
  switch (operation) {
    case 'login':
      return CUSTOMER_MESSAGES.login;
    case 'product_load':
      return CUSTOMER_MESSAGES.productLoad;
    case 'catalog_load':
      return CUSTOMER_MESSAGES.catalogLoad;
    case 'order_create':
    case 'order_update':
    case 'order_load':
      return CUSTOMER_MESSAGES.orderFailure;
    case 'payment_initiate':
    case 'payment_verify':
    case 'payment_callback':
      return CUSTOMER_MESSAGES.paymentFailure;
    case 'upload':
      return CUSTOMER_MESSAGES.uploadFailure;
    case 'support':
      return CUSTOMER_MESSAGES.supportFailure;
    case 'session':
      return CUSTOMER_MESSAGES.sessionExpired;
    default:
      return CUSTOMER_MESSAGES.general;
  }
}

export function normalizeHttpStatus(status: number, operation?: ErrorOperation): {
  category: AppErrorCategory;
  code: string;
  customerMessage: string;
  retryable: boolean;
} {
  switch (status) {
    case 400:
      return {
        category: 'http',
        code: 'HTTP_400',
        customerMessage:
          operation === 'order_create' || operation === 'order_update'
            ? CUSTOMER_MESSAGES.orderFailure
            : operation === 'payment_initiate' || operation === 'payment_verify'
            ? CUSTOMER_MESSAGES.paymentFailure
            : CUSTOMER_MESSAGES.validation,
        retryable: false,
      };
    case 401:
      return {
        category: operation === 'login' ? 'auth' : 'session',
        code: operation === 'login' ? 'INVALID_CREDENTIALS' : 'HTTP_401',
        customerMessage: operation === 'login' ? CUSTOMER_MESSAGES.login : CUSTOMER_MESSAGES.sessionExpired,
        retryable: false,
      };
    case 403:
      return {
        category: 'auth',
        code: 'HTTP_403',
        customerMessage: CUSTOMER_MESSAGES.unauthorized,
        retryable: false,
      };
    case 404:
      return {
        category: 'http',
        code: 'HTTP_404',
        customerMessage:
          operation === 'product_load'
            ? CUSTOMER_MESSAGES.productLoad
            : operation === 'order_load' || operation === 'order_update'
            ? CUSTOMER_MESSAGES.orderNotFound
            : CUSTOMER_MESSAGES.notFound,
        retryable: false,
      };
    case 408:
      return {
        category: 'network',
        code: 'HTTP_408',
        customerMessage: CUSTOMER_MESSAGES.timeout,
        retryable: true,
      };
    case 409:
      return {
        category: 'http',
        code: 'HTTP_409',
        customerMessage: CUSTOMER_MESSAGES.conflict,
        retryable: false,
      };
    case 422:
      return {
        category: 'validation',
        code: 'HTTP_422',
        customerMessage: CUSTOMER_MESSAGES.validation,
        retryable: false,
      };
    case 429:
      return {
        category: 'http',
        code: 'HTTP_429',
        customerMessage: CUSTOMER_MESSAGES.rateLimited,
        retryable: true,
      };
    default:
      if (status >= 500) {
        return {
          category: 'http',
          code: `HTTP_${status}`,
          customerMessage: getOperationFallback(operation),
          retryable: true,
        };
      }
      return {
        category: 'http',
        code: `HTTP_${status}`,
        customerMessage: getOperationFallback(operation),
        retryable: false,
      };
  }
}

export function mapPayHeroStatusToCustomerMessage(
  status?: string | null,
  errorCode?: string | null
): string {
  const normStatus = String(status || '').trim().toLowerCase();
  const normCode = String(errorCode || '').trim().toUpperCase();

  if (normStatus === 'paid' || normStatus === 'success' || normStatus === 'successful' || normStatus === 'completed') {
    return PAYHERO_CUSTOMER_MESSAGES.successful;
  }
  if (normStatus === 'cancelled' || normStatus === 'canceled' || normCode === 'PAYHERO_CANCELLED') {
    return PAYHERO_CUSTOMER_MESSAGES.cancelled;
  }
  if (normCode === 'VERIFICATION_DELAYED' || normCode === 'PAYHERO_STATUS_UNREACHABLE' || normCode === 'GATEWAY_UNAVAILABLE') {
    return PAYHERO_CUSTOMER_MESSAGES.verificationDelayed;
  }
  if (normCode === 'INVALID_PHONE') {
    return PAYHERO_CUSTOMER_MESSAGES.invalidPhone;
  }
  if (normCode === 'INSUFFICIENT_SERVICE_BALANCE' || normCode === 'INVALID_CREDENTIALS' || normCode === 'INVALID_CHANNEL_ID' || normCode === 'CONFIG_MISSING') {
    return PAYHERO_CUSTOMER_MESSAGES.gatewayBusy;
  }
  if (normStatus === 'pending') {
    return PAYHERO_CUSTOMER_MESSAGES.pending;
  }
  if (normStatus === 'processing' || normStatus === 'queued') {
    return PAYHERO_CUSTOMER_MESSAGES.processing;
  }
  if (normStatus === 'failed' || normStatus === 'rejected') {
    return PAYHERO_CUSTOMER_MESSAGES.failed;
  }
  return CUSTOMER_MESSAGES.paymentFailure;
}

/**
 * Classifies any error (HTTP, Supabase Auth/DB, PayHero, Network, Upload, Validation)
 * and guarantees a clean, non-technical customer-friendly message.
 */
export function normalizeError(error: unknown, context: ErrorContext = {}): NormalizedAppError {
  const { message, code, status, name } = extractRawMessageAndCode(error);
  const lower = message.toLowerCase();
  const codeUpper = code.toUpperCase();
  const effectiveStatus = context.httpStatus ?? status;

  // 1. Timeout vs Offline / Network errors
  if (isTimeoutMessage(error)) {
    return {
      category: 'network',
      code: 'REQUEST_TIMEOUT',
      httpStatus: 408,
      customerMessage:
        context.operation === 'payment_verify'
          ? PAYHERO_CUSTOMER_MESSAGES.verificationDelayed
          : CUSTOMER_MESSAGES.timeout,
      technicalMessage: sanitizeLogString(message || 'Request timed out'),
      retryable: true,
      isSessionExpired: false,
      isNetworkError: true,
      requestId: context.requestId,
    };
  }

  if (isNetworkError(error, context.isOffline)) {
    return {
      category: 'network',
      code: 'NETWORK_UNAVAILABLE',
      httpStatus: effectiveStatus,
      customerMessage: CUSTOMER_MESSAGES.network,
      technicalMessage: sanitizeLogString(message || name || 'Network error'),
      retryable: true,
      isSessionExpired: false,
      isNetworkError: true,
      requestId: context.requestId,
    };
  }

  // 2. Session expiration (Refresh Token / JWT expired)
  if (isSessionExpiredError(error, effectiveStatus, context.operation)) {
    return {
      category: 'session',
      code: 'SESSION_EXPIRED',
      httpStatus: effectiveStatus || 401,
      customerMessage: CUSTOMER_MESSAGES.sessionExpired,
      technicalMessage: sanitizeLogString(message || code),
      retryable: false,
      isSessionExpired: true,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  // 3. PayHero-specific error codes (only when in payment flow or non-auth PayHero gateway error codes)
  const isAuthOp = ['login', 'register', 'password_reset', 'otp', 'session'].includes(context.operation || '');
  if (
    context.operation?.startsWith('payment_') ||
    codeUpper.startsWith('PAYHERO_') ||
    (!isAuthOp &&
      [
        'INVALID_CHANNEL_ID',
        'INSUFFICIENT_SERVICE_BALANCE',
        'INVALID_PHONE',
        'GATEWAY_UNAVAILABLE',
        'CONFIG_MISSING',
        'AMOUNT_MISMATCH',
        'DUPLICATE_REFERENCE',
      ].includes(codeUpper))
  ) {
    const payStatus =
      (typeof error === 'object' && error !== null ? (error as any).status : undefined) ||
      (codeUpper === 'PAYHERO_CANCELLED' ? 'cancelled' : undefined);

    return {
      category: 'payment',
      code: codeUpper || 'PAYMENT_ERROR',
      httpStatus: effectiveStatus,
      customerMessage:
        codeUpper === 'INVALID_PHONE'
          ? PAYHERO_CUSTOMER_MESSAGES.invalidPhone
          : mapPayHeroStatusToCustomerMessage(
              typeof payStatus === 'string' ? payStatus : undefined,
              codeUpper
            ),
      technicalMessage: sanitizeLogString(message || code),
      retryable: codeUpper === 'GATEWAY_UNAVAILABLE' || codeUpper === 'INSUFFICIENT_SERVICE_BALANCE',
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  // 4. Supabase Auth errors
  if (
    lower.includes('invalid login credentials') ||
    lower.includes('invalid email or password') ||
    code === 'invalid_credentials'
  ) {
    return {
      category: 'auth',
      code: 'INVALID_CREDENTIALS',
      httpStatus: effectiveStatus || 401,
      customerMessage: CUSTOMER_MESSAGES.login,
      technicalMessage: sanitizeLogString(message),
      retryable: false,
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  if (lower.includes('email not confirmed') || code === 'email_not_confirmed') {
    return {
      category: 'auth',
      code: 'EMAIL_NOT_CONFIRMED',
      httpStatus: effectiveStatus || 401,
      customerMessage: CUSTOMER_MESSAGES.emailNotConfirmed,
      technicalMessage: sanitizeLogString(message),
      retryable: false,
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  if (lower.includes('deactivated') || lower.includes('user is banned')) {
    return {
      category: 'auth',
      code: 'ACCOUNT_DEACTIVATED',
      httpStatus: effectiveStatus || 403,
      customerMessage: CUSTOMER_MESSAGES.accountDeactivated,
      technicalMessage: sanitizeLogString(message),
      retryable: false,
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  if (lower.includes('already registered') || lower.includes('user_already_exists') || lower.includes('already exists')) {
    return {
      category: 'auth',
      code: 'ACCOUNT_EXISTS',
      httpStatus: effectiveStatus || 409,
      customerMessage: 'An account with this email or phone number already exists. Try signing in instead.',
      technicalMessage: sanitizeLogString(message),
      retryable: false,
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  if (lower.includes('rate limit') || lower.includes('too many requests') || lower.includes('for security purposes') || code === 'over_email_send_rate_limit') {
    return {
      category: 'auth',
      code: 'RATE_LIMITED',
      httpStatus: effectiveStatus || 429,
      customerMessage: CUSTOMER_MESSAGES.rateLimited,
      technicalMessage: sanitizeLogString(message),
      retryable: true,
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  // 5. Supabase / PostgreSQL / PostgREST database errors (never leak SQL, schema, table names, or RLS)
  if (
    ['42P01', '42501', '23505', '23503', '23502', '22P02', '42703', 'PGRST116', 'PGRST204', 'PGRST205'].includes(codeUpper) ||
    lower.includes('row-level security') ||
    lower.includes('row level security') ||
    lower.includes('violates') ||
    lower.includes('relation "') ||
    lower.includes('schema cache') ||
    lower.includes('postgres') ||
    lower.includes('pgrst') ||
    lower.includes('supabase configuration') ||
    lower.includes('database configuration')
  ) {
    let customerMessage = getOperationFallback(context.operation, context.fallbackMessage);
    if (codeUpper === '42501' || lower.includes('row-level security') || lower.includes('row level security')) {
      customerMessage = CUSTOMER_MESSAGES.unauthorized;
    } else if (codeUpper === '23505') {
      customerMessage = CUSTOMER_MESSAGES.conflict;
    } else if (codeUpper === 'PGRST116' && context.operation === 'product_load') {
      customerMessage = CUSTOMER_MESSAGES.productLoad;
    } else if (codeUpper === 'PGRST116' && context.operation === 'order_load') {
      customerMessage = CUSTOMER_MESSAGES.orderNotFound;
    }

    return {
      category: 'database',
      code: codeUpper || 'DB_ERROR',
      httpStatus: effectiveStatus || (codeUpper === '42501' ? 403 : 500),
      customerMessage,
      technicalMessage: sanitizeLogString(message || code),
      retryable: !['42501', '23505', '22P02'].includes(codeUpper),
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  // 6. File upload errors
  if (context.operation === 'upload' || lower.includes('payload too large') || lower.includes('bucket') || lower.includes('storage')) {
    const isTooLarge = lower.includes('size') || lower.includes('large') || effectiveStatus === 413;
    const isInvalidType = lower.includes('mime') || lower.includes('file type') || lower.includes('format');
    return {
      category: 'upload',
      code: isTooLarge ? 'UPLOAD_TOO_LARGE' : isInvalidType ? 'UPLOAD_INVALID_TYPE' : 'UPLOAD_FAILED',
      httpStatus: effectiveStatus,
      customerMessage: isTooLarge
        ? CUSTOMER_MESSAGES.uploadTooLarge
        : isInvalidType
        ? CUSTOMER_MESSAGES.uploadInvalidType
        : CUSTOMER_MESSAGES.uploadFailure,
      technicalMessage: sanitizeLogString(message || code),
      retryable: !isTooLarge && !isInvalidType,
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  // 7. HTTP status classification
  if (effectiveStatus && effectiveStatus >= 400) {
    const httpInfo = normalizeHttpStatus(effectiveStatus, context.operation);
    return {
      category: httpInfo.category,
      code: httpInfo.code,
      httpStatus: effectiveStatus,
      customerMessage: httpInfo.customerMessage,
      technicalMessage: sanitizeLogString(message || `HTTP ${effectiveStatus}`),
      retryable: httpInfo.retryable,
      isSessionExpired: false,
      isNetworkError: false,
      requestId: context.requestId,
    };
  }

  // 8. Check for explicit customer-safe business messages (e.g. out-of-stock, validation) while blocking technical phrasing
  const looksTechnical =
    lower.includes('syntaxerror') ||
    lower.includes('typeerror') ||
    lower.includes('referenceerror') ||
    lower.includes('unexpected token') ||
    lower.includes('did not match the expected pattern') ||
    lower.includes('econn') ||
    lower.includes('sql') ||
    lower.includes('select ') ||
    lower.includes('insert ') ||
    lower.includes('update ') ||
    lower.includes('delete ') ||
    lower.includes('service_wallet') ||
    lower.includes('vite_') ||
    lower.includes('supabase_') ||
    lower.includes('resend') ||
    lower.includes('/app/') ||
    lower.includes('.ts:') ||
    lower.includes('.tsx:') ||
    lower.includes('at object.') ||
    lower.includes('stack');

  const safeBusinessMessage =
    message &&
    message.length <= 180 &&
    !looksTechnical &&
    !lower.includes('internal server error') &&
    !lower.includes('unknown error')
      ? message
      : null;

  return {
    category: context.operation === 'order_create' || context.operation === 'order_update' ? 'order' : 'unknown',
    code: codeUpper || 'UNKNOWN_ERROR',
    httpStatus: effectiveStatus,
    customerMessage: safeBusinessMessage || getOperationFallback(context.operation, context.fallbackMessage),
    technicalMessage: sanitizeLogString(message || code),
    retryable: false,
    isSessionExpired: false,
    isNetworkError: false,
    requestId: context.requestId,
  };
}
