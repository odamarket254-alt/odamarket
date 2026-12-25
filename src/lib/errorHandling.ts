import {
  normalizeError,
  redactSensitiveData,
  generateRequestId,
  sanitizeLogString,
  mapPayHeroStatusToCustomerMessage,
  CUSTOMER_MESSAGES,
  PAYHERO_CUSTOMER_MESSAGES,
  type ErrorContext,
  type ErrorOperation,
  type NormalizedAppError,
} from './errorMapper';
import { notify } from './notify';

export {
  normalizeError,
  mapPayHeroStatusToCustomerMessage,
  CUSTOMER_MESSAGES,
  PAYHERO_CUSTOMER_MESSAGES,
  type ErrorContext,
  type ErrorOperation,
  type NormalizedAppError,
};

export interface DeveloperErrorLog {
  timestamp: string;
  requestId: string;
  operation: string;
  category: string;
  errorCode: string;
  httpStatus?: number;
  orderId?: string;
  transactionRef?: string;
  actualError: string;
  route?: string;
  context?: unknown;
}

/**
 * Logs full technical diagnostics for developers in a structured format while
 * redacting passwords, OTPs, PINs, tokens, cookies, API keys, and sensitive payment details.
 */
const EXPECTED_AUTH_REJECTION_CODES = new Set([
  'INVALID_CREDENTIALS',
  'EMAIL_NOT_CONFIRMED',
  'ACCOUNT_DEACTIVATED',
  'ACCOUNT_EXISTS',
  'RATE_LIMITED',
]);

export function logClientDeveloperError(
  error: unknown,
  context: ErrorContext & { extra?: Record<string, unknown> } = {}
): NormalizedAppError {
  const requestId = context.requestId || generateRequestId('cli');
  const normalized = normalizeError(error, {
    ...context,
    requestId,
    isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : context.isOffline,
  });

  if (error instanceof AppHttpError && error.alreadyLogged) {
    return normalized;
  }

  const logPayload: DeveloperErrorLog = {
    timestamp: new Date().toISOString(),
    requestId,
    operation: context.operation || 'general',
    category: normalized.category,
    errorCode: normalized.code,
    httpStatus: normalized.httpStatus,
    orderId: context.orderId,
    transactionRef: context.transactionRef,
    actualError: normalized.technicalMessage || sanitizeLogString(String(error || 'Unknown error')),
    route: typeof window !== 'undefined' ? window.location.pathname : undefined,
    context: context.extra ? redactSensitiveData(context.extra) : undefined,
  };

  const isAuthOp = ['login', 'register', 'otp', 'password_reset'].includes(context.operation || '');
  const isExpectedAuthRejection =
    isAuthOp &&
    normalized.category === 'auth' &&
    EXPECTED_AUTH_REJECTION_CODES.has(normalized.code);

  if (isExpectedAuthRejection) {
    console.warn(`[ODA AUTH NOTICE] ${JSON.stringify(logPayload)}`);
  } else {
    console.error(`[ODA ERROR] ${JSON.stringify(logPayload)}`);
  }

  if (error instanceof AppHttpError) {
    error.alreadyLogged = true;
  }
  return normalized;
}

/**
 * Classifies an error, logs redacted developer context, and returns a customer-safe
 * normalized error object without exposing technical internals.
 */
export function handleAppError(
  error: unknown,
  context: ErrorContext & { extra?: Record<string, unknown> } = {}
): NormalizedAppError {
  return logClientDeveloperError(error, context);
}

/**
 * Classifies an error, logs developer diagnostics, displays a clean toast notification,
 * and returns the safe customer message.
 */
export function notifyAppError(
  error: unknown,
  context: ErrorContext & { toastId?: string | number; silent?: boolean; extra?: Record<string, unknown> } = {}
): NormalizedAppError {
  const normalized = logClientDeveloperError(error, context);
  if (!context.silent) {
    const dedupeId = context.toastId || `err-${normalized.category}-${normalized.code}`;
    if (normalized.isNetworkError || normalized.isSessionExpired) {
      notify.warning(normalized.customerMessage, { id: dedupeId });
    } else {
      notify.error(normalized.customerMessage, { id: dedupeId });
    }
  }
  return normalized;
}

export class AppHttpError extends Error {
  public readonly status: number;
  public readonly errorCode?: string;
  public readonly requestId?: string;
  public readonly payload?: any;
  public alreadyLogged: boolean = false;

  constructor(message: string, status: number, errorCode?: string, requestId?: string, payload?: any) {
    super(message);
    this.name = 'AppHttpError';
    this.status = status;
    this.errorCode = errorCode;
    this.requestId = requestId;
    this.payload = payload;
  }
}

/**
 * Safe fetch helper with offline check, request timeout, JSON error normalization,
 * and automatic redacted developer logging.
 */
export async function safeFetchJson<T = any>(
  url: string,
  init: RequestInit = {},
  context: ErrorContext & { timeoutMs?: number } = {}
): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new AppHttpError(CUSTOMER_MESSAGES.network, 0, 'NETWORK_UNAVAILABLE');
  }

  const controller = new AbortController();
  const timeoutMs = context.timeoutMs ?? 25000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...init,
      signal: init.signal || controller.signal,
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      const serverMsg = data?.error || data?.message || `HTTP ${response.status}`;
      const normalized = normalizeError(
        { message: serverMsg, code: data?.errorCode || `HTTP_${response.status}`, status: response.status },
        { ...context, httpStatus: response.status }
      );
      throw new AppHttpError(
        normalized.customerMessage,
        response.status,
        data?.errorCode || normalized.code,
        data?.requestId,
        data
      );
    }

    return data as T;
  } catch (err: any) {
    if (err instanceof AppHttpError) {
      logClientDeveloperError(err, { ...context, httpStatus: err.status, requestId: err.requestId });
      throw err;
    }
    const normalized = logClientDeveloperError(err, context);
    throw new AppHttpError(normalized.customerMessage, normalized.httpStatus || 0, normalized.code);
  } finally {
    clearTimeout(timer);
  }
}

export const DEFAULT_ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/svg+xml',
];

export function validateUploadFile(
  file: File,
  options: { maxSizeMb?: number; allowedTypes?: string[] } = {}
): { valid: boolean; error?: string } {
  const maxMb = options.maxSizeMb ?? 10;
  const allowed = options.allowedTypes ?? [...DEFAULT_ALLOWED_IMAGE_TYPES, 'application/pdf'];

  if (!file) {
    return { valid: false, error: 'Please choose a file to upload.' };
  }
  if (file.size > maxMb * 1024 * 1024) {
    return { valid: false, error: `File must be smaller than ${maxMb}MB.` };
  }
  if (allowed.length > 0 && file.type && !allowed.includes(file.type)) {
    return { valid: false, error: CUSTOMER_MESSAGES.uploadInvalidType };
  }
  return { valid: true };
}
