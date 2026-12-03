import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { normalizeKenyanPhone } from '../src/lib/kenyanPhone.js';
import {
  initiatePayHeroPayment,
  queryPayHeroTransactionStatus,
  FetchLike
} from '../routes/payheroService.js';
import { processAuthoritativePaymentVerification } from '../routes/paymentVerificationService.js';
import { processPayHeroCallbackPayload } from '../routes/payheroCallback.js';
import { initiatePayHeroForOrder } from '../routes/checkoutRoutes.js';

type TableName =
  | 'orders'
  | 'order_items'
  | 'products'
  | 'profiles'
  | 'payment_transactions'
  | 'payment_verification_logs'
  | 'notifications';

function createMockSupabase() {
  const db: Record<TableName, any[]> = {
    orders: [],
    order_items: [],
    products: [],
    profiles: [],
    payment_transactions: [],
    payment_verification_logs: [],
    notifications: []
  };

  class QueryBuilder {
    private table: TableName;
    private filters: Array<(row: any) => boolean> = [];
    private orderSpec: { col: string; asc: boolean } | null = null;
    private limitNum: number | null = null;
    private mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
    private payload: any = null;
    private shouldSelectAfter = false;

    constructor(table: TableName) {
      this.table = table;
    }

    select(_cols?: string) {
      if (this.mode !== 'select') {
        this.shouldSelectAfter = true;
      }
      return this;
    }

    insert(rows: any | any[]) {
      this.mode = 'insert';
      this.payload = Array.isArray(rows) ? rows : [rows];
      return this;
    }

    update(fields: Record<string, any>) {
      this.mode = 'update';
      this.payload = fields;
      return this;
    }

    delete() {
      this.mode = 'delete';
      return this;
    }

    eq(col: string, val: any) {
      this.filters.push((r) => r[col] === val);
      return this;
    }

    neq(col: string, val: any) {
      this.filters.push((r) => r[col] !== val);
      return this;
    }

    in(col: string, vals: any[]) {
      this.filters.push((r) => vals.includes(r[col]));
      return this;
    }

    or(expr: string) {
      const clauses = expr.split(',').map((c) => c.trim());
      this.filters.push((r) =>
        clauses.some((clause) => {
          const [col, op, ...rest] = clause.split('.');
          const val = rest.join('.');
          if (op === 'eq') return String(r[col] ?? '') === val;
          return false;
        })
      );
      return this;
    }

    order(col: string, opts?: { ascending?: boolean }) {
      this.orderSpec = { col, asc: opts?.ascending !== false };
      return this;
    }

    limit(n: number) {
      this.limitNum = n;
      return this;
    }

    async maybeSingle() {
      const res = await this.exec();
      if (res.error) return { data: null, error: res.error };
      const rows = Array.isArray(res.data) ? res.data : [];
      return { data: rows[0] || null, error: null };
    }

    async single() {
      const res = await this.exec();
      if (res.error) return { data: null, error: res.error };
      const rows = Array.isArray(res.data) ? res.data : [];
      if (!rows[0]) return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
      return { data: rows[0], error: null };
    }

    then<TResult1 = any, TResult2 = never>(
      onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
    ) {
      return this.exec().then(onfulfilled, onrejected);
    }

    private async exec(): Promise<{ data: any; error: any }> {
      const rows = db[this.table];

      if (this.mode === 'insert') {
        const inserted: any[] = [];
        for (const item of this.payload) {
          const rec = {
            id: item.id || crypto.randomUUID(),
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...item
          };
          // Enforce unique constraints like the PostgreSQL migration
          if (this.table === 'payment_transactions') {
            if (
              rec.external_reference &&
              rows.some((r) => r.external_reference === rec.external_reference)
            ) {
              return { data: null, error: { code: '23505', message: 'duplicate external_reference' } };
            }
          }
          rows.push(rec);
          inserted.push({ ...rec });
        }
        return { data: inserted, error: null };
      }

      const matches = (r: any) => this.filters.every((fn) => fn(r));

      if (this.mode === 'update') {
        const updated: any[] = [];
        for (const r of rows) {
          if (matches(r)) {
            if (
              this.table === 'payment_transactions' &&
              this.payload.payment_status === 'successful' &&
              rows.some(
                (other) =>
                  other.id !== r.id &&
                  other.order_id === r.order_id &&
                  other.payment_status === 'successful'
              )
            ) {
              return { data: null, error: { code: '23505', message: 'one successful tx per order' } };
            }
            Object.assign(r, this.payload);
            updated.push({ ...r });
          }
        }
        return { data: this.shouldSelectAfter ? updated : updated, error: null };
      }

      if (this.mode === 'delete') {
        db[this.table] = rows.filter((r) => !matches(r));
        return { data: [], error: null };
      }

      let result = rows.filter(matches).map((r) => ({ ...r }));
      if (this.orderSpec) {
        const { col, asc } = this.orderSpec;
        result.sort((a, b) => {
          const av = String(a[col] ?? '');
          const bv = String(b[col] ?? '');
          return asc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (this.limitNum !== null) {
        result = result.slice(0, this.limitNum);
      }
      return { data: result, error: null };
    }
  }

  return {
    db,
    client: {
      from(table: TableName) {
        return new QueryBuilder(table);
      }
    } as any
  };
}

function makeJsonResponse(status: number, body: any): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

async function runTests() {
  process.env.PAYHERO_API_USERNAME = 'test_payhero_user';
  process.env.PAYHERO_API_PASSWORD = 'test_payhero_secret_password';
  process.env.PAYHERO_CHANNEL_ID = '3544';
  process.env.PAYHERO_CALLBACK_URL = 'https://odamarket.co.ke/api/payhero/callback';

  let passed = 0;
  function pass(label: string) {
    passed++;
    console.log(`PASS [${passed}]: ${label}`);
  }

  // 1. Phone normalization tests
  assert.equal(normalizeKenyanPhone('0712345678').normalized, '254712345678');
  assert.equal(normalizeKenyanPhone('0112345678').normalized, '254112345678');
  assert.equal(normalizeKenyanPhone('+254712345678').normalized, '254712345678');
  assert.equal(normalizeKenyanPhone('254712345678').normalized, '254712345678');
  assert.equal(normalizeKenyanPhone('712 345 678').normalized, '254712345678');
  assert.equal(normalizeKenyanPhone('12345').valid, false);
  assert.equal(normalizeKenyanPhone('+447911123456').valid, false);
  pass('Kenyan phone normalization & validation');

  // 2. Gateway error classification tests
  const unauthRes = await initiatePayHeroPayment(
    { amount: 500, phoneNumber: '0712345678', externalReference: 'ord_test_1' },
    (async () => makeJsonResponse(401, { message: 'Unauthorized credentials' })) as FetchLike
  );
  assert.equal(unauthRes.success, false);
  assert.equal(unauthRes.errorCode, 'INVALID_CREDENTIALS');

  const badChannelRes = await initiatePayHeroPayment(
    { amount: 500, phoneNumber: '0712345678', externalReference: 'ord_test_2' },
    (async () => makeJsonResponse(404, { message: 'Channel not found' })) as FetchLike
  );
  assert.equal(badChannelRes.success, false);
  assert.equal(badChannelRes.errorCode, 'INVALID_CHANNEL_ID');

  const lowBalRes = await initiatePayHeroPayment(
    { amount: 500, phoneNumber: '0712345678', externalReference: 'ord_test_3' },
    (async () => makeJsonResponse(402, { message: 'Insufficient service wallet balance' })) as FetchLike
  );
  assert.equal(lowBalRes.success, false);
  assert.equal(lowBalRes.errorCode, 'INSUFFICIENT_SERVICE_BALANCE');
  pass('PayHero gateway error classification (401/404/402)');

  // Seed mock DB helper
  function seedOrder(mock: ReturnType<typeof createMockSupabase>, total = 1250, stock = 50) {
    const userId = crypto.randomUUID();
    const orderId = crypto.randomUUID();
    const productId = crypto.randomUUID();

    mock.db.profiles.push({
      id: userId,
      first_name: 'Amina',
      last_name: 'Ochieng',
      email: 'amina@example.co.ke',
      phone: '254712345678'
    });
    mock.db.products.push({
      id: productId,
      name: 'Fresh Tomatoes 2kg',
      price: total,
      stock
    });
    mock.db.orders.push({
      id: orderId,
      user_id: userId,
      order_number: 'ODA-TEST01',
      status: 'pending',
      payment_status: 'pending',
      payment_reference: `ord_${orderId}_init`,
      subtotal: total,
      delivery_fee: 0,
      total,
      notes: JSON.stringify({ paymentMethod: 'M-Pesa (PayHero)' })
    });
    mock.db.order_items.push({
      id: crypto.randomUUID(),
      order_id: orderId,
      product_id: productId,
      product_name: 'Fresh Tomatoes 2kg',
      quantity: 2,
      unit_price: total / 2,
      total_price: total
    });

    return { userId, orderId, productId };
  }

  // Scenario 1: Successful M-Pesa Payment + Stock Deducted Once + Basic Auth + Server Total
  {
    const mock = createMockSupabase();
    const { userId, orderId, productId } = seedOrder(mock, 1250, 50);

    let capturedRequestBody: any = null;
    let capturedAuthHeader = '';
    const stkFetch: FetchLike = async (_url, init) => {
      capturedAuthHeader = String((init?.headers as any)?.Authorization || '');
      capturedRequestBody = JSON.parse(String(init?.body || '{}'));
      return makeJsonResponse(200, {
        success: true,
        status: 'QUEUED',
        reference: 'PH-REF-1001',
        CheckoutRequestID: 'ws_CO_1001'
      });
    };

    const initOut = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: stkFetch
    });

    assert.equal(initOut.ok, true);
    assert.equal(initOut.body.payheroReference, 'PH-REF-1001');
    assert.equal(capturedRequestBody.amount, 1250);
    assert.equal(capturedRequestBody.phone_number, '254712345678');
    assert.equal(capturedRequestBody.channel_id, 3544);
    assert.equal(capturedRequestBody.provider, 'm-pesa');
    assert.equal(capturedRequestBody.callback_url, 'https://odamarket.co.ke/api/payhero/callback');
    assert.ok(capturedAuthHeader.startsWith('Basic '));

    const extRef = initOut.body.paymentReference;
    const statusFetch: FetchLike = async () =>
      makeJsonResponse(200, {
        status: 'SUCCESS',
        reference: 'PH-REF-1001',
        external_reference: extRef,
        CheckoutRequestID: 'ws_CO_1001',
        provider_reference: 'QWE998877',
        amount: 1250,
        currency: 'KES',
        ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.'
      });

    const verifyRes = await processAuthoritativePaymentVerification({
      orderId,
      reference: extRef,
      payheroReference: 'PH-REF-1001',
      source: 'inline_checkout',
      authenticatedUserId: userId,
      fetchImpl: statusFetch,
      supabaseClient: mock.client
    });

    assert.equal(verifyRes.success, true);
    assert.equal(verifyRes.status, 'paid');
    assert.equal(verifyRes.mpesaReceiptNumber, 'QWE998877');
    assert.equal(mock.db.orders[0].payment_status, 'success');
    assert.equal(mock.db.orders[0].status, 'processing');
    assert.equal(mock.db.orders[0].mpesa_receipt_number, 'QWE998877');
    assert.equal(mock.db.payment_transactions[0].payment_status, 'successful');
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 48);
    pass('Scenario 1: Successful M-Pesa STK Push payment & verification');

    // Scenario 5: Duplicate callback must be strictly idempotent (zero double stock deduction)
    const dupCallbackRes = await processPayHeroCallbackPayload(
      {
        status: true,
        response: {
          Status: 'Success',
          Reference: 'PH-REF-1001',
          ExternalReference: extRef,
          CheckoutRequestID: 'ws_CO_1001',
          Amount: 1250,
          MpesaReceiptNumber: 'QWE998877',
          ResultCode: 0
        }
      },
      { supabaseClient: mock.client, fetchImpl: statusFetch }
    );
    assert.equal(dupCallbackRes.statusCode, 200);
    assert.equal(dupCallbackRes.body.duplicate, true);
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 48);
    pass('Scenario 5: Duplicate callback idempotency');
  }

  // Scenario 2: Failed Payment
  {
    const mock = createMockSupabase();
    const { userId, orderId, productId } = seedOrder(mock, 900, 30);

    const initOut = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '254712345678',
      supabaseClient: mock.client,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-FAIL-1',
          CheckoutRequestID: 'ws_CO_FAIL_1'
        })
    });

    const verifyFail = await processAuthoritativePaymentVerification({
      orderId,
      reference: initOut.body.paymentReference,
      payheroReference: 'PH-FAIL-1',
      source: 'inline_checkout',
      authenticatedUserId: userId,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          status: 'FAILED',
          reference: 'PH-FAIL-1',
          external_reference: initOut.body.paymentReference,
          ResultCode: 1,
          ResultDesc: 'The balance is insufficient for the transaction'
        }),
      supabaseClient: mock.client
    });

    assert.equal(verifyFail.success, false);
    assert.equal(verifyFail.status, 'failed');
    assert.equal(mock.db.orders[0].payment_status, 'failed');
    assert.equal(mock.db.orders[0].status, 'pending');
    assert.equal(mock.db.payment_transactions[0].payment_status, 'failed');
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 30);
    pass('Scenario 2: Failed payment does not mark paid or deduct stock');
  }

  // Scenario 3 & 10: Cancelled STK Push + Customer retrying payment on same order
  {
    const mock = createMockSupabase();
    const { userId, orderId, productId } = seedOrder(mock, 1500, 20);

    const firstInit = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-CANCEL-1',
          CheckoutRequestID: 'ws_CO_CANCEL_1'
        })
    });

    const cancelVerify = await processAuthoritativePaymentVerification({
      orderId,
      reference: firstInit.body.paymentReference,
      payheroReference: 'PH-CANCEL-1',
      source: 'inline_checkout',
      authenticatedUserId: userId,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          status: 'CANCELLED',
          reference: 'PH-CANCEL-1',
          external_reference: firstInit.body.paymentReference,
          ResultCode: 1032,
          ResultDesc: 'Request cancelled by user'
        }),
      supabaseClient: mock.client
    });

    assert.equal(cancelVerify.success, false);
    assert.equal(cancelVerify.status, 'cancelled');
    assert.equal(mock.db.orders[0].payment_status, 'cancelled');
    assert.equal(mock.db.payment_transactions[0].payment_status, 'cancelled');
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 20);
    pass('Scenario 3: Cancelled STK Push (ResultCode 1032)');

    // Customer retries on the same orderId -> creates fresh externalReference without creating duplicate order
    const retryInit = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-RETRY-2',
          CheckoutRequestID: 'ws_CO_RETRY_2'
        })
    });

    assert.equal(retryInit.ok, true);
    assert.equal(mock.db.orders.length, 1);
    assert.notEqual(retryInit.body.paymentReference, firstInit.body.paymentReference);
    assert.equal(mock.db.payment_transactions.length, 2);

    const retryVerify = await processAuthoritativePaymentVerification({
      orderId,
      reference: retryInit.body.paymentReference,
      payheroReference: 'PH-RETRY-2',
      source: 'inline_checkout',
      authenticatedUserId: userId,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          status: 'SUCCESS',
          reference: 'PH-RETRY-2',
          external_reference: retryInit.body.paymentReference,
          provider_reference: 'RETRY123MPESA',
          amount: 1500,
          currency: 'KES',
          ResultCode: 0
        }),
      supabaseClient: mock.client
    });

    assert.equal(retryVerify.success, true);
    assert.equal(retryVerify.status, 'paid');
    assert.equal(mock.db.orders[0].payment_status, 'success');
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 18);
    pass('Scenario 10: Retry unsuccessful payment reuses existing order cleanly');
  }

  // Scenario 4 & 9: Pending/queued payment + Refresh/double-charge guard
  {
    const mock = createMockSupabase();
    const { userId, orderId, productId } = seedOrder(mock, 800, 15);

    const init1 = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-QUEUE-1',
          CheckoutRequestID: 'ws_CO_QUEUE_1'
        })
    });

    const queuedStatus = await processAuthoritativePaymentVerification({
      orderId,
      reference: init1.body.paymentReference,
      payheroReference: 'PH-QUEUE-1',
      source: 'inline_checkout',
      authenticatedUserId: userId,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          status: 'QUEUED',
          reference: 'PH-QUEUE-1',
          external_reference: init1.body.paymentReference
        }),
      supabaseClient: mock.client
    });

    assert.equal(queuedStatus.success, false);
    assert.equal(queuedStatus.status, 'processing');
    assert.equal(queuedStatus.retryable, true);
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 15);
    pass('Scenario 4: Queued/pending STK Push remains processing without deducting stock');

    // Scenario 9: Refresh & double-charge guard prevents firing second STK Push while active QUEUED attempt exists
    let stkCalledSecondTime = false;
    const guardOut = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: async (url) => {
        if (String(url).includes('/api/v2/transaction-status')) {
          return makeJsonResponse(200, {
            status: 'QUEUED',
            reference: 'PH-QUEUE-1',
            external_reference: init1.body.paymentReference
          });
        }
        stkCalledSecondTime = true;
        return makeJsonResponse(200, { success: true, reference: 'SHOULD_NOT_FIRE' });
      }
    });

    assert.equal(guardOut.ok, true);
    assert.equal(guardOut.body.inProgress, true);
    assert.equal(stkCalledSecondTime, false);
    pass('Scenario 9: Checkout refresh reconciliation & anti-double-charge guard');
  }

  // Scenario 6: Spoofed callback (when PayHero status is still QUEUED) + Delayed genuine callback
  {
    const mock = createMockSupabase();
    const { userId, orderId, productId } = seedOrder(mock, 2100, 12);

    const init = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-DELAY-1',
          CheckoutRequestID: 'ws_CO_DELAY_1'
        })
    });

    // Untrusted callback claims Success while PayHero API still reports QUEUED
    const spoofRes = await processPayHeroCallbackPayload(
      {
        response: {
          Status: 'Success',
          Reference: 'PH-DELAY-1',
          ExternalReference: init.body.paymentReference,
          Amount: 2100,
          MpesaReceiptNumber: 'SPOOF999'
        }
      },
      {
        supabaseClient: mock.client,
        fetchImpl: async () =>
          makeJsonResponse(200, {
            status: 'QUEUED',
            reference: 'PH-DELAY-1',
            external_reference: init.body.paymentReference
          })
      }
    );

    assert.equal(spoofRes.body.success, false);
    assert.notEqual(mock.db.orders[0].payment_status, 'success');
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 12);

    // Delayed callback arrives once PayHero confirms SUCCESS
    const delayedRes = await processPayHeroCallbackPayload(
      {
        response: {
          Status: 'Success',
          Reference: 'PH-DELAY-1',
          ExternalReference: init.body.paymentReference,
          CheckoutRequestID: 'ws_CO_DELAY_1',
          Amount: 2100,
          MpesaReceiptNumber: 'REAL554433',
          ResultCode: 0
        }
      },
      {
        supabaseClient: mock.client,
        fetchImpl: async () =>
          makeJsonResponse(200, {
            status: 'SUCCESS',
            reference: 'PH-DELAY-1',
            external_reference: init.body.paymentReference,
            provider_reference: 'REAL554433',
            amount: 2100,
            currency: 'KES',
            ResultCode: 0
          })
      }
    );

    assert.equal(delayedRes.statusCode, 200);
    assert.equal(delayedRes.body.success, true);
    assert.equal(mock.db.orders[0].payment_status, 'success');
    assert.equal(mock.db.orders[0].mpesa_receipt_number, 'REAL554433');
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 10);
    pass('Scenario 6: Unverified callback rejected vs delayed authoritative callback succeeds');
  }

  // Scenario 7: Incorrect Payment Amount
  {
    const mock = createMockSupabase();
    const { userId, orderId, productId } = seedOrder(mock, 3000, 10);

    const init = await initiatePayHeroForOrder({
      orderId,
      userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-AMT-1',
          CheckoutRequestID: 'ws_CO_AMT_1'
        })
    });

    const mismatchRes = await processAuthoritativePaymentVerification({
      orderId,
      reference: init.body.paymentReference,
      payheroReference: 'PH-AMT-1',
      source: 'inline_checkout',
      authenticatedUserId: userId,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          status: 'SUCCESS',
          reference: 'PH-AMT-1',
          external_reference: init.body.paymentReference,
          provider_reference: 'PARTIAL99',
          amount: 500, // Wrong amount! Expected 3000
          currency: 'KES',
          ResultCode: 0
        }),
      supabaseClient: mock.client
    });

    assert.equal(mismatchRes.success, false);
    assert.equal(mismatchRes.status, 'failed');
    assert.ok(mismatchRes.message.toLowerCase().includes('amount mismatch'));
    assert.equal(mock.db.orders[0].payment_status, 'failed');
    assert.equal(mock.db.products.find((p) => p.id === productId).stock, 10);
    pass('Scenario 7: Incorrect payment amount strictly rejected');
  }

  // Scenario 8: Incorrect / Cross-Order Transaction Reference
  {
    const mock = createMockSupabase();
    const o1 = seedOrder(mock, 1000, 10);
    const o2 = seedOrder(mock, 1000, 10);

    const refForOrder1 = `ord_${o1.orderId}_${Date.now()}`;
    const crossRefRes = await processAuthoritativePaymentVerification({
      orderId: o2.orderId,
      reference: refForOrder1,
      source: 'inline_checkout',
      authenticatedUserId: o2.userId,
      fetchImpl: async () => makeJsonResponse(200, { status: 'SUCCESS', amount: 1000 }),
      supabaseClient: mock.client
    });

    assert.equal(crossRefRes.success, false);
    assert.equal(crossRefRes.status, 'failed');
    assert.ok(crossRefRes.message.includes('not associated with this order'));

    // Also test PayHero returning an external_reference belonging to another order
    const initO2 = await initiatePayHeroForOrder({
      orderId: o2.orderId,
      userId: o2.userId,
      phoneNumber: '0712345678',
      supabaseClient: mock.client,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-CROSS-2',
          CheckoutRequestID: 'ws_CO_CROSS_2'
        })
    });

    const gatewayCrossRes = await processAuthoritativePaymentVerification({
      orderId: o2.orderId,
      reference: initO2.body.paymentReference,
      payheroReference: 'PH-CROSS-2',
      source: 'inline_checkout',
      authenticatedUserId: o2.userId,
      fetchImpl: async () =>
        makeJsonResponse(200, {
          status: 'SUCCESS',
          reference: 'PH-CROSS-2',
          external_reference: `ord_${o1.orderId}_wrong`,
          amount: 1000
        }),
      supabaseClient: mock.client
    });

    assert.equal(gatewayCrossRes.success, false);
    assert.equal(gatewayCrossRes.status, 'failed');
    pass('Scenario 8: Cross-order / incorrect transaction reference rejected');
  }

  // Verify transaction status helper directly handles 404 cleanly
  {
    const notFoundStatus = await queryPayHeroTransactionStatus(
      'NONEXISTENT-REF',
      (async () => makeJsonResponse(404, { message: 'Transaction not found' })) as FetchLike
    );
    assert.equal(notFoundStatus.reachable, false);
    assert.equal(notFoundStatus.outcome, 'failed');
    pass('PayHero transaction-status 404 handling');
  }

  // Verify reconciliation on an un-initiated order (even with legacy polluted ord_ in payhero_reference) never triggers 404 failure
  {
    const mock = createMockSupabase();
    const { userId, orderId } = seedOrder(mock, 500, 10);
    mock.db.orders[0].payhero_reference = mock.db.orders[0].payment_reference;
    let payheroApiCalled = false;

    const uninitVerify = await processAuthoritativePaymentVerification({
      orderId,
      reference: mock.db.orders[0].payment_reference,
      source: 'inline_checkout',
      authenticatedUserId: userId,
      fetchImpl: async () => {
        payheroApiCalled = true;
        return makeJsonResponse(404, { message: 'Not found' });
      },
      supabaseClient: mock.client
    });

    assert.equal(payheroApiCalled, false);
    assert.equal(uninitVerify.success, false);
    assert.equal(uninitVerify.status, 'pending');
    assert.equal(mock.db.orders[0].payment_status, 'pending');
    pass('Un-initiated order reconciliation guard avoids false 404 failure');
  }

  // Verify 403 channel error is not misclassified as INVALID_CREDENTIALS
  {
    const ch403Res = await initiatePayHeroPayment(
      { amount: 500, phoneNumber: '0712345678', externalReference: 'ord_ch_403' },
      (async () => makeJsonResponse(403, { error_message: 'Payment channel is not active or does not belong to account' })) as FetchLike
    );
    assert.equal(ch403Res.success, false);
    assert.equal(ch403Res.errorCode, 'INVALID_CHANNEL_ID');
    assert.equal(ch403Res.httpStatus, 403);
    pass('403 channel error classification');
  }

  // Verify stale PAYHERO_CHANNEL_ID safely resolves when /api/v2/payment_channels has 1 active channel
  {
    const postedChannels: number[] = [];
    const autoResolveRes = await initiatePayHeroPayment(
      { amount: 500, phoneNumber: '0712345678', externalReference: 'ord_ch_autoresolve' },
      (async (url, init) => {
        const u = String(url);
        if (u.includes('/api/v2/payment_channels')) {
          return makeJsonResponse(200, {
            payment_channels: [{ id: 15699, channel_type: 'till', is_active: true }]
          });
        }
        const body = JSON.parse(String(init?.body || '{}'));
        postedChannels.push(body.channel_id);
        if (body.channel_id === 3544) {
          return makeJsonResponse(401, { error_message: 'Unauthorized channel' });
        }
        return makeJsonResponse(200, {
          success: true,
          status: 'QUEUED',
          reference: 'PH-AUTO-CH-1',
          CheckoutRequestID: 'ws_CO_AUTO_1'
        });
      }) as FetchLike
    );
    assert.equal(autoResolveRes.success, true);
    assert.equal(autoResolveRes.payheroReference, 'PH-AUTO-CH-1');
    assert.deepEqual(postedChannels, [3544, 15699]);
    pass('Stale PAYHERO_CHANNEL_ID auto-resolution via sole active channel');
  }

  console.log(`\nALL ${passed} PAYHERO INTEGRATION TEST GROUPS PASSED!`);
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
