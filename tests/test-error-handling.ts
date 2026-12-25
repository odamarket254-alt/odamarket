import assert from 'node:assert/strict';
import {
  normalizeError,
  normalizeHttpStatus,
  mapPayHeroStatusToCustomerMessage,
  redactSensitiveData,
  sanitizeLogString,
  CUSTOMER_MESSAGES,
  PAYHERO_CUSTOMER_MESSAGES,
} from '../src/lib/errorMapper.js';
import { sendSafeApiError, apiErrorMiddleware } from '../routes/apiErrorHandler.js';
import { validateUploadFile } from '../src/lib/errorHandling.js';

function createMockExpressResponse() {
  const state: {
    statusCode: number;
    body: any;
    headersSent: boolean;
  } = {
    statusCode: 200,
    body: null,
    headersSent: false,
  };

  const res: any = {
    get headersSent() {
      return state.headersSent;
    },
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: any) {
      state.body = payload;
      state.headersSent = true;
      return res;
    },
  };

  return { res, state };
}

async function runTests() {
  let passed = 0;
  const pass = (label: string) => {
    passed++;
    console.log(`PASS [${passed}]: ${label}`);
  };

  // 1. HTTP status mapping (400, 401, 403, 404, 408, 409, 422, 429, 500, 503)
  {
    const http400 = normalizeHttpStatus(400, 'general');
    assert.equal(http400.customerMessage, CUSTOMER_MESSAGES.validation);
    assert.equal(http400.retryable, false);

    const http400Order = normalizeHttpStatus(400, 'order_create');
    assert.equal(http400Order.customerMessage, CUSTOMER_MESSAGES.orderFailure);

    const http401 = normalizeHttpStatus(401, 'general');
    assert.equal(http401.customerMessage, CUSTOMER_MESSAGES.sessionExpired);

    const http401Login = normalizeHttpStatus(401, 'login');
    assert.equal(http401Login.customerMessage, CUSTOMER_MESSAGES.login);

    const http403 = normalizeHttpStatus(403, 'general');
    assert.equal(http403.customerMessage, CUSTOMER_MESSAGES.unauthorized);

    const http404Product = normalizeHttpStatus(404, 'product_load');
    assert.equal(http404Product.customerMessage, CUSTOMER_MESSAGES.productLoad);

    const http404Order = normalizeHttpStatus(404, 'order_load');
    assert.equal(http404Order.customerMessage, CUSTOMER_MESSAGES.orderNotFound);

    const http408 = normalizeHttpStatus(408, 'general');
    assert.equal(http408.customerMessage, CUSTOMER_MESSAGES.timeout);
    assert.equal(http408.retryable, true);

    const http409 = normalizeHttpStatus(409, 'general');
    assert.equal(http409.customerMessage, CUSTOMER_MESSAGES.conflict);

    const http422 = normalizeHttpStatus(422, 'general');
    assert.equal(http422.customerMessage, CUSTOMER_MESSAGES.validation);

    const http429 = normalizeHttpStatus(429, 'general');
    assert.equal(http429.customerMessage, CUSTOMER_MESSAGES.rateLimited);
    assert.equal(http429.retryable, true);

    const http500 = normalizeHttpStatus(500, 'general');
    assert.equal(http500.customerMessage, CUSTOMER_MESSAGES.general);
    assert.equal(http500.retryable, true);

    const http503 = normalizeHttpStatus(503, 'catalog_load');
    assert.equal(http503.customerMessage, CUSTOMER_MESSAGES.catalogLoad);
    assert.equal(http503.retryable, true);

    // Verify sendSafeApiError returns clean JSON with requestId and zero SQL/stack leaks
    const { res, state } = createMockExpressResponse();
    sendSafeApiError(
      res,
      new Error('relation "public.orders" does not exist at /app/server.ts:42:10'),
      { operation: 'order_create', httpStatus: 500, orderId: 'ord-123' }
    );
    assert.equal(state.statusCode, 500);
    assert.equal(state.body.success, false);
    assert.equal(state.body.error, CUSTOMER_MESSAGES.orderFailure);
    assert.ok(String(state.body.requestId).startsWith('srv_'));
    assert.equal(JSON.stringify(state.body).includes('public.orders'), false);
    assert.equal(JSON.stringify(state.body).includes('/app/server.ts'), false);

    // Verify apiErrorMiddleware catches unexpected errors safely
    const mid = createMockExpressResponse();
    apiErrorMiddleware(
      Object.assign(new Error('SELECT * FROM profiles failed; stack leak'), { status: 503 }),
      { path: '/api/checkout', method: 'POST' } as any,
      mid.res,
      (() => {}) as any
    );
    assert.equal(mid.state.statusCode, 503);
    assert.equal(mid.state.body.error, CUSTOMER_MESSAGES.orderFailure);
    assert.equal(JSON.stringify(mid.state.body).includes('SELECT'), false);
    pass('HTTP status mapping (400-503) & Express safe error middleware');
  }

  // 2. Supabase PostgreSQL / PostgREST / RLS errors never leak SQL, table names, or schema details
  {
    const err42p01 = normalizeError(
      { code: '42P01', message: 'relation "public.payment_verification_logs" does not exist' },
      { operation: 'order_load' }
    );
    assert.equal(err42p01.category, 'database');
    assert.equal(err42p01.customerMessage, CUSTOMER_MESSAGES.orderFailure);
    assert.equal(err42p01.customerMessage.includes('42P01'), false);
    assert.equal(err42p01.customerMessage.includes('payment_verification_logs'), false);

    const err42501 = normalizeError(
      { code: '42501', message: 'new row violates row-level security policy for table "orders"' },
      { operation: 'order_create' }
    );
    assert.equal(err42501.customerMessage, CUSTOMER_MESSAGES.unauthorized);
    assert.equal(err42501.customerMessage.includes('row-level security'), false);

    const err23505 = normalizeError(
      { code: '23505', message: 'duplicate key value violates unique constraint "orders_pkey"' },
      { operation: 'general' }
    );
    assert.equal(err23505.customerMessage, CUSTOMER_MESSAGES.conflict);

    const errPgrst116 = normalizeError(
      { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
      { operation: 'product_load' }
    );
    assert.equal(errPgrst116.customerMessage, CUSTOMER_MESSAGES.productLoad);

    const errPgrst205 = normalizeError(
      { code: 'PGRST205', message: "Could not find the table 'public.addresses' in the schema cache" },
      { operation: 'address_save' }
    );
    assert.equal(errPgrst205.customerMessage, CUSTOMER_MESSAGES.general);
    assert.equal(errPgrst205.customerMessage.includes('schema cache'), false);
    pass('Supabase PostgreSQL / PostgREST / RLS error sanitization');
  }

  // 3. Offline, network, and timeout errors
  {
    const offlineErr = normalizeError(new TypeError('Failed to fetch'), {
      operation: 'catalog_load',
      isOffline: true,
    });
    assert.equal(offlineErr.category, 'network');
    assert.equal(offlineErr.isNetworkError, true);
    assert.equal(offlineErr.retryable, true);
    assert.equal(offlineErr.customerMessage, CUSTOMER_MESSAGES.network);

    const fetchErr = normalizeError(new TypeError('Failed to fetch'), {
      operation: 'product_load',
    });
    assert.equal(fetchErr.customerMessage, CUSTOMER_MESSAGES.network);

    const timeoutErr = normalizeError(
      Object.assign(new Error('The operation timed out'), { name: 'AbortError' }),
      { operation: 'order_create' }
    );
    assert.equal(timeoutErr.category, 'network');
    assert.equal(timeoutErr.customerMessage, CUSTOMER_MESSAGES.timeout);

    const verifyTimeoutErr = normalizeError(
      Object.assign(new Error('Request timeout'), { name: 'TimeoutError' }),
      { operation: 'payment_verify' }
    );
    assert.equal(verifyTimeoutErr.customerMessage, PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
    pass('Network, offline, and timeout classification');
  }

  // 4. Session expired & Auth login failures
  {
    const refreshErr = normalizeError(
      { message: 'Invalid Refresh Token: Refresh Token Not Found', status: 400 },
      { operation: 'session' }
    );
    assert.equal(refreshErr.isSessionExpired, true);
    assert.equal(refreshErr.customerMessage, CUSTOMER_MESSAGES.sessionExpired);

    const jwtErr = normalizeError(
      { message: 'JWT expired', code: 'PGRST301' },
      { operation: 'order_load' }
    );
    assert.equal(jwtErr.isSessionExpired, true);
    assert.equal(jwtErr.customerMessage, CUSTOMER_MESSAGES.sessionExpired);

    const status401Err = normalizeError({ message: 'Unauthorized', status: 401 }, { operation: 'profile_update' });
    assert.equal(status401Err.isSessionExpired, true);
    assert.equal(status401Err.customerMessage, CUSTOMER_MESSAGES.sessionExpired);

    const badLoginErr = normalizeError(
      { message: 'Invalid login credentials', status: 400 },
      { operation: 'login' }
    );
    assert.equal(badLoginErr.isSessionExpired, false);
    assert.equal(badLoginErr.customerMessage, CUSTOMER_MESSAGES.login);

    const badLogin401Err = normalizeError(
      { message: CUSTOMER_MESSAGES.login, code: 'HTTP_401', status: 401 },
      { operation: 'login', httpStatus: 401 }
    );
    assert.equal(badLogin401Err.isSessionExpired, false);
    assert.equal(badLogin401Err.category, 'auth');
    assert.equal(badLogin401Err.code, 'INVALID_CREDENTIALS');
    assert.equal(badLogin401Err.customerMessage, CUSTOMER_MESSAGES.login);

    const supabaseInvalidCredsErr = normalizeError(
      { message: 'Invalid login credentials', code: 'invalid_credentials', status: 400 },
      { operation: 'login', httpStatus: 401 }
    );
    assert.equal(supabaseInvalidCredsErr.category, 'auth');
    assert.equal(supabaseInvalidCredsErr.code, 'INVALID_CREDENTIALS');
    assert.equal(supabaseInvalidCredsErr.customerMessage, CUSTOMER_MESSAGES.login);
    pass('Session expiration & Supabase Auth error handling');
  }

  // 5. File upload validation & upload error mapping
  {
    const oversizedMockFile = { name: 'huge.png', size: 15 * 1024 * 1024, type: 'image/png' } as File;
    const oversizedCheck = validateUploadFile(oversizedMockFile, { maxSizeMb: 10 });
    assert.equal(oversizedCheck.valid, false);
    assert.ok(oversizedCheck.error?.includes('10MB'));

    const invalidTypeMockFile = { name: 'script.exe', size: 1024, type: 'application/x-msdownload' } as File;
    const invalidTypeCheck = validateUploadFile(invalidTypeMockFile);
    assert.equal(invalidTypeCheck.valid, false);
    assert.equal(invalidTypeCheck.error, CUSTOMER_MESSAGES.uploadInvalidType);

    const validImageFile = { name: 'product.webp', size: 250 * 1024, type: 'image/webp' } as File;
    assert.equal(validateUploadFile(validImageFile).valid, true);

    const uploadErr = normalizeError(
      { message: 'Bucket product-images failed with storage error', status: 500 },
      { operation: 'upload' }
    );
    assert.equal(uploadErr.category, 'upload');
    assert.equal(uploadErr.customerMessage, CUSTOMER_MESSAGES.uploadFailure);
    pass('File upload validation & error normalization');
  }

  // 6. PayHero payment protection & status message mapping (no Paystack)
  {
    assert.equal(mapPayHeroStatusToCustomerMessage('paid'), PAYHERO_CUSTOMER_MESSAGES.successful);
    assert.equal(mapPayHeroStatusToCustomerMessage('QUEUED'), PAYHERO_CUSTOMER_MESSAGES.processing);
    assert.equal(mapPayHeroStatusToCustomerMessage('processing'), PAYHERO_CUSTOMER_MESSAGES.processing);
    assert.equal(mapPayHeroStatusToCustomerMessage('pending'), PAYHERO_CUSTOMER_MESSAGES.pending);
    assert.equal(mapPayHeroStatusToCustomerMessage('cancelled'), PAYHERO_CUSTOMER_MESSAGES.cancelled);
    assert.equal(mapPayHeroStatusToCustomerMessage('failed'), PAYHERO_CUSTOMER_MESSAGES.failed);
    assert.equal(
      mapPayHeroStatusToCustomerMessage('pending', 'VERIFICATION_DELAYED'),
      PAYHERO_CUSTOMER_MESSAGES.verificationDelayed
    );
    assert.equal(
      mapPayHeroStatusToCustomerMessage('failed', 'INVALID_PHONE'),
      PAYHERO_CUSTOMER_MESSAGES.invalidPhone
    );
    assert.equal(
      mapPayHeroStatusToCustomerMessage('failed', 'INSUFFICIENT_SERVICE_BALANCE'),
      PAYHERO_CUSTOMER_MESSAGES.gatewayBusy
    );
    assert.equal(
      mapPayHeroStatusToCustomerMessage('failed', 'INVALID_CREDENTIALS'),
      PAYHERO_CUSTOMER_MESSAGES.gatewayBusy
    );

    const amtMismatch = normalizeError(
      { errorCode: 'AMOUNT_MISMATCH', message: 'Amount mismatch detected for order' },
      { operation: 'payment_verify' }
    );
    assert.equal(amtMismatch.category, 'payment');
    assert.equal(amtMismatch.customerMessage, CUSTOMER_MESSAGES.paymentFailure);

    const dupRef = normalizeError(
      { errorCode: 'DUPLICATE_REFERENCE', message: 'Duplicate reference detected' },
      { operation: 'payment_initiate' }
    );
    assert.equal(dupRef.category, 'payment');
    assert.equal(dupRef.customerMessage, CUSTOMER_MESSAGES.paymentFailure);

    // Ensure zero Paystack references in customer messages
    const allCustomerTexts = [
      ...Object.values(CUSTOMER_MESSAGES),
      ...Object.values(PAYHERO_CUSTOMER_MESSAGES),
    ].join(' ');
    assert.equal(allCustomerTexts.toLowerCase().includes('paystack'), false);
    pass('PayHero payment protection & customer-friendly messaging');
  }

  // 7. Sensitive data redaction in developer logs
  {
    const redactedObj = redactSensitiveData({
      email: 'buyer@odamarket.co.ke',
      password: 'MySecretPassword123!',
      otp: '482910',
      mpesaPin: '1234',
      accessToken: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.signature123',
      cookie: 'sb-auth-token=secret-session-cookie',
      apiKey: 're_live_secret_1234567890abcdef',
      nested: {
        authorization: 'Bearer secret_bearer_token_abc',
        orderId: 'ord-safe-123',
      },
    }) as Record<string, any>;

    assert.equal(redactedObj.email, 'buyer@odamarket.co.ke');
    assert.equal(redactedObj.password, '[REDACTED]');
    assert.equal(redactedObj.otp, '[REDACTED]');
    assert.equal(redactedObj.mpesaPin, '[REDACTED]');
    assert.equal(redactedObj.accessToken, '[REDACTED]');
    assert.equal(redactedObj.cookie, '[REDACTED]');
    assert.equal(redactedObj.apiKey, '[REDACTED]');
    assert.equal(redactedObj.nested.authorization, '[REDACTED]');
    assert.equal(redactedObj.nested.orderId, 'ord-safe-123');

    const logLine = sanitizeLogString(
      'Authorization: Bearer abc.def.ghi eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyIjoiMSJ9.xyz_sig key=re_1234567890abcdef password="supersecret"'
    );
    assert.equal(logLine.includes('abc.def.ghi'), false);
    assert.equal(logLine.includes('xyz_sig'), false);
    assert.equal(logLine.includes('re_1234567890abcdef'), false);
    assert.equal(logLine.includes('supersecret'), false);
    assert.ok(logLine.includes('[REDACTED]'));
    assert.ok(logLine.includes('[REDACTED_JWT]'));
    assert.ok(logLine.includes('[REDACTED_KEY]'));
    pass('Developer log redaction strips passwords, OTPs, PINs, tokens, cookies & API keys');
  }

  console.log(`\nALL ${passed} ERROR HANDLING & PROTECTION TEST SUITES PASSED!`);
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
