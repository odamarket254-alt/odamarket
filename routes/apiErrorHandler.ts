import { Request, Response, NextFunction } from 'express';
import {
  normalizeError,
  redactSensitiveData,
  generateRequestId,
  sanitizeLogString,
  ErrorOperation,
  CUSTOMER_MESSAGES,
} from '../src/lib/errorMapper.js';

export interface ServerErrorLogOptions {
  operation: ErrorOperation | string;
  requestId?: string;
  orderId?: string;
  transactionRef?: string;
  httpStatus?: number;
  errorCode?: string;
  userId?: string;
  extra?: Record<string, unknown>;
}

/**
 * Structured developer logging for server errors with automatic redaction of
 * passwords, OTPs, PINs, tokens, cookies, API keys, and sensitive secrets.
 */
export function logServerError(
  level: 'warn' | 'error',
  error: unknown,
  options: ServerErrorLogOptions
): string {
  const requestId = options.requestId || generateRequestId('srv');
  const rawErr = error as any;
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    requestId,
    operation: options.operation,
    errorCode: options.errorCode || rawErr?.code || rawErr?.errorCode || 'SERVER_ERROR',
    httpStatus: options.httpStatus || rawErr?.status || rawErr?.statusCode || 500,
    orderId: options.orderId || undefined,
    transactionRef: options.transactionRef || undefined,
    userId: options.userId || undefined,
    actualError: sanitizeLogString(String(rawErr?.message || error || 'Unknown error')),
    stack:
      typeof rawErr?.stack === 'string'
        ? sanitizeLogString(rawErr.stack.split('\n').slice(0, 6).join(' | '))
        : undefined,
    context: options.extra ? redactSensitiveData(options.extra) : undefined,
  };

  if (level === 'error') {
    console.error(`[ODA SERVER LOG] ${JSON.stringify(entry)}`);
  } else {
    console.warn(`[ODA SERVER LOG] ${JSON.stringify(entry)}`);
  }

  return requestId;
}

/**
 * Sends a clean, standardized JSON error response without leaking internal errors,
 * stack traces, SQL errors, file paths, or secret configuration diagnostics.
 */
export function sendSafeApiError(
  res: Response,
  error: unknown,
  options: {
    operation: ErrorOperation;
    httpStatus?: number;
    customerMessage?: string;
    orderId?: string;
    transactionRef?: string;
    userId?: string;
    extra?: Record<string, unknown>;
  }
) {
  const normalized = normalizeError(error, {
    operation: options.operation,
    httpStatus: options.httpStatus,
    orderId: options.orderId,
    transactionRef: options.transactionRef,
  });

  const status = options.httpStatus || normalized.httpStatus || 500;
  const requestId = logServerError(status >= 500 ? 'error' : 'warn', error, {
    operation: options.operation,
    httpStatus: status,
    errorCode: normalized.code,
    orderId: options.orderId,
    transactionRef: options.transactionRef,
    userId: options.userId,
    extra: options.extra,
  });

  if (res.headersSent) {
    return res;
  }

  const safeMessage = options.customerMessage || normalized.customerMessage || CUSTOMER_MESSAGES.general;

  return res.status(status).json({
    success: false,
    error: safeMessage,
    message: safeMessage,
    errorCode: normalized.code,
    retryable: normalized.retryable,
    requestId,
  });
}

/**
 * Global Express error-handling middleware that logs full redacted details server-side
 * and returns a calm customer-safe response to the client.
 */
export function apiErrorMiddleware(err: any, req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) {
    return next(err);
  }

  const status =
    typeof err?.status === 'number'
      ? err.status
      : typeof err?.statusCode === 'number'
      ? err.statusCode
      : 500;

  return sendSafeApiError(res, err, {
    operation: req.path.includes('/checkout')
      ? 'order_create'
      : req.path.includes('/auth')
      ? 'login'
      : 'general',
    httpStatus: status,
    extra: {
      method: req.method,
      path: req.path,
    },
  });
}
