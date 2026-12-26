import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  ensureOrderPickupVerificationCode,
  maskPhoneNumber,
  verifyPickupCodeTimingSafe,
  decryptSensitiveIdentityValue,
  maskIdentificationNumber
} from '../routes/pickupCodeService.js';
import {
  buildOrderConfirmationEmailHtml,
  buildOrderEmailPlainText,
  buildOrderTemplateVariables
} from '../emailService.js';
import {
  verifyOrderPickupCodeService,
  confirmParcelHandoverService,
  assignOrCreateDeliveryPersonnelService,
  requestThirdPartyAuthorizationService,
  respondThirdPartyAuthorizationService,
  broadcastDeliveryHubUpdate,
  type PersonnelContext
} from '../routes/deliveryRoutes.js';
import http from 'node:http';
import prodApiApp from '../api/index.js';

type TableName =
  | 'pickup_points'
  | 'delivery_personnel'
  | 'orders'
  | 'order_items'
  | 'profiles'
  | 'parcel_collection_audits'
  | 'pickup_verification_attempts'
  | 'notifications'
  | 'third_party_collection_authorizations'
  | 'third_party_collection_records'
  | 'third_party_identity_access_logs';

function createMockSupabase() {
  const db: Record<TableName, any[]> = {
    pickup_points: [],
    delivery_personnel: [],
    orders: [],
    order_items: [],
    profiles: [],
    parcel_collection_audits: [],
    pickup_verification_attempts: [],
    notifications: [],
    third_party_collection_authorizations: [],
    third_party_collection_records: [],
    third_party_identity_access_logs: []
  };

  class QueryBuilder {
    private table: TableName;
    private filters: Array<(row: any) => boolean> = [];
    private orderSpec: { col: string; asc: boolean } | null = null;
    private limitNum: number | null = null;
    private mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
    private payload: any = null;

    constructor(table: TableName) {
      this.table = table;
    }

    select(_cols?: string) {
      return this;
    }

    insert(rows: any | any[]) {
      this.mode = 'insert';
      this.payload = Array.isArray(rows) ? rows : [rows];
      return this;
    }

    upsert(rows: any | any[]) {
      this.mode = 'upsert' as any;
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

    is(col: string, val: any) {
      if (val === null) {
        this.filters.push((r) => r[col] === null || r[col] === undefined);
      } else {
        this.filters.push((r) => r[col] === val);
      }
      return this;
    }

    ilike(col: string, pattern: string) {
      const target = String(pattern || '').toLowerCase();
      this.filters.push((r) => String(r[col] ?? '').toLowerCase() === target);
      return this;
    }

    gte(col: string, val: any) {
      this.filters.push((r) => String(r[col] ?? '') >= String(val ?? ''));
      return this;
    }

    lte(col: string, val: any) {
      this.filters.push((r) => String(r[col] ?? '') <= String(val ?? ''));
      return this;
    }

    not(col: string, op: string, val: any) {
      if (op === 'is' && val === null) {
        this.filters.push((r) => r[col] !== null && r[col] !== undefined);
      } else {
        this.filters.push((r) => r[col] !== val);
      }
      return this;
    }

    in(col: string, vals: any[]) {
      this.filters.push((r) => vals.includes(r[col]));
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
      const rows = Array.isArray(res.data) ? res.data : [];
      return { data: rows[0] || null, error: res.error };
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
      // Yield a microtask tick to accurately exercise async interleaving / concurrency
      await Promise.resolve();

      const rows = db[this.table];
      const matches = (r: any) => this.filters.every((fn) => fn(r));

      if (this.mode === 'insert') {
        const inserted: any[] = [];
        for (const item of this.payload) {
          if (
            this.table === 'parcel_collection_audits' &&
            rows.some((existing) => existing.order_id === item.order_id)
          ) {
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' }
            };
          }
          const rec = {
            id: item.id || crypto.randomUUID(),
            created_at: item.created_at || new Date().toISOString(),
            ...item
          };
          rows.push(rec);
          inserted.push({ ...rec });
        }
        return { data: inserted, error: null };
      }

      if ((this.mode as string) === 'upsert') {
        const upserted: any[] = [];
        for (const item of this.payload) {
          const existing = rows.find((r) => r.id && item.id && r.id === item.id);
          if (existing) {
            Object.assign(existing, item);
            upserted.push({ ...existing });
          } else {
            const rec = {
              id: item.id || crypto.randomUUID(),
              created_at: item.created_at || new Date().toISOString(),
              ...item
            };
            rows.push(rec);
            upserted.push({ ...rec });
          }
        }
        return { data: upserted, error: null };
      }

      if (this.mode === 'update') {
        const updated: any[] = [];
        for (const r of rows) {
          if (matches(r)) {
            Object.assign(r, this.payload);
            updated.push({ ...r });
          }
        }
        return { data: updated, error: null };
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

  const authUsers: any[] = [];

  return {
    db,
    authUsers,
    client: {
      from(table: TableName) {
        return new QueryBuilder(table);
      },
      auth: {
        admin: {
          async getUserById(id: string) {
            const u = authUsers.find((user) => user.id === id) || null;
            return { data: { user: u }, error: u ? null : { message: 'Not found' } };
          },
          async listUsers({ page = 1, perPage = 1000 }: { page?: number; perPage?: number } = {}) {
            const start = (page - 1) * perPage;
            return { data: { users: authUsers.slice(start, start + perPage) }, error: null };
          },
          async updateUserById(id: string, attrs: Record<string, any>) {
            const u = authUsers.find((user) => user.id === id);
            if (!u) return { data: null, error: { message: 'User not found' } };
            Object.assign(u, attrs);
            return { data: { user: u }, error: null };
          },
          async createUser(attrs: Record<string, any>) {
            if (authUsers.some((u) => String(u.email).toLowerCase() === String(attrs.email).toLowerCase())) {
              return { data: null, error: { message: 'A user with this email address has already been registered' } };
            }
            const created = { id: crypto.randomUUID(), ...attrs };
            authUsers.push(created);
            return { data: { user: created }, error: null };
          }
        }
      }
    } as any
  };
}

async function runTests() {
  process.env.PICKUP_CODE_SECRET = 'test_oda_pickup_secret_2026';

  let passed = 0;
  const pass = (label: string) => {
    passed++;
    console.log(`PASS [${passed}]: ${label}`);
  };

  const { db, authUsers, client } = createMockSupabase();

  const hubCbdId = 'aaaaaaaa-1111-4111-8111-111111111111';
  const hubWestlandsId = 'bbbbbbbb-2222-4222-8222-222222222222';
  const buyerId = 'cccccccc-3333-4333-8333-333333333333';
  const adminId = 'dddddddd-4444-4444-8444-444444444444';
  const attendantUserId = 'eeeeeeee-5555-4555-8555-555555555555';
  const attendantId = 'ffffffff-6666-4666-8666-666666666666';

  db.pickup_points.push(
    {
      id: hubCbdId,
      name: 'ODA Market CBD Pickup Hub',
      code: 'NRB-CBD-01',
      city: 'Nairobi',
      address: 'Kimathi Street, Corner House Ground Floor',
      operating_hours: 'Mon-Sat 8:00 AM - 6:00 PM',
      is_active: true
    },
    {
      id: hubWestlandsId,
      name: 'ODA Market Westlands Hub',
      code: 'NRB-WST-02',
      city: 'Nairobi',
      address: 'Westlands Square, Ground Floor Suite 4',
      operating_hours: 'Mon-Sat 8:30 AM - 6:30 PM',
      is_active: true
    }
  );

  db.profiles.push(
    {
      id: buyerId,
      first_name: 'Grace',
      last_name: 'Muthoni',
      full_name: 'Grace Muthoni',
      phone_number: '254712345678',
      email: 'grace@example.com',
      role: 'customer'
    },
    {
      id: adminId,
      first_name: 'ODA',
      last_name: 'Admin',
      full_name: 'ODA Admin',
      email: 'odamarket254@gmail.com',
      role: 'admin'
    }
  );

  const activeAttendant: PersonnelContext = {
    id: attendantId,
    user_id: attendantUserId,
    full_name: 'Samuel Kariuki',
    email: 'samuel.cbd@odamarket.co.ke',
    phone: '+254722000111',
    employee_code: 'DLV-CBD001',
    pickup_point_id: hubCbdId,
    status: 'active',
    is_approved: true,
    pickup_point: db.pickup_points[0]
  };

  // Seed Ready Paid Order at CBD Hub
  const readyOrderId = '11111111-aaaa-4aaa-8aaa-111111111111';
  db.orders.push({
    id: readyOrderId,
    order_number: 'ODA-READY001',
    user_id: buyerId,
    status: 'processing',
    payment_status: 'success',
    total: 4200,
    pickup_point_id: hubCbdId,
    pickup_collection_status: 'ready_for_collection',
    collected_at: null,
    pickup_code_used_at: null,
    pickup_code_invalidated_at: null,
    notes: JSON.stringify({
      deliveryMethod: 'pickup',
      pickupPointId: hubCbdId,
      sub_status: 'ready_for_pickup',
      contactDetails: { fullName: 'Grace Muthoni', userPhone: '254712345678', userEmail: 'grace@example.com' }
    }),
    created_at: new Date().toISOString()
  });
  db.order_items.push({
    id: crypto.randomUUID(),
    order_id: readyOrderId,
    product_name: 'Vitron 32-Inch Frameless LED TV',
    quantity: 1,
    unit_price: 4200
  });

  // Ensure code generation + idempotency + email integration
  const codeFirst = await ensureOrderPickupVerificationCode(client, db.orders[0]);
  assert.ok(codeFirst.pickupCode && codeFirst.pickupCode.startsWith('PKP-'));
  const codeSecond = await ensureOrderPickupVerificationCode(client, db.orders[0]);
  assert.equal(codeSecond.pickupCode, codeFirst.pickupCode, 'Repeated confirmation email resends must reuse same active pickup code');

  const storedOrder = db.orders[0];
  assert.ok(storedOrder.pickup_code_hash);
  assert.ok(storedOrder.pickup_code_salt);
  assert.equal(verifyPickupCodeTimingSafe(codeFirst.pickupCode, storedOrder.pickup_code_salt, storedOrder.pickup_code_hash), true);

  // Verify email HTML & plain text embed the pickup code cleanly
  const emailData = {
    orderId: readyOrderId,
    orderNumber: 'ODA-READY001',
    customerName: 'Grace Muthoni',
    customerEmail: 'grace@example.com',
    items: [{ name: 'Vitron 32-Inch Frameless LED TV', quantity: 1, unitPrice: 4200, lineTotal: 4200 }],
    subtotal: 4200,
    deliveryFee: 0,
    total: 4200,
    deliveryMethod: 'pickup',
    deliveryAddress: 'ODA Market CBD Pickup Hub, Kimathi Street',
    paymentMethod: 'M-Pesa (PayHero)',
    paymentStatus: 'PAID',
    orderStatus: 'processing',
    trackingUrl: `https://odamarket.co.ke/track-order?id=${readyOrderId}`,
    orderDate: new Date().toISOString(),
    pickupCode: codeFirst.pickupCode,
    pickupPointName: 'ODA Market CBD Pickup Hub',
    pickupPointAddress: 'Kimathi Street, Corner House Ground Floor',
    pickupPointHours: 'Mon-Sat 8:00 AM - 6:00 PM'
  };
  const emailHtml = buildOrderConfirmationEmailHtml(emailData);
  const emailText = buildOrderEmailPlainText(emailData, 'Order Confirmed', 'Your order is confirmed for pickup.');
  const { stringVariables } = buildOrderTemplateVariables(emailData);
  assert.ok(emailHtml.includes(codeFirst.pickupCode), 'Order confirmation HTML email must contain the unique pickup code');
  assert.ok(emailText.includes(codeFirst.pickupCode), 'Order confirmation plain text email must contain the unique pickup code');
  assert.equal(stringVariables.pickup_code, codeFirst.pickupCode);
  pass('Cryptographic pickup code generation, idempotency, timing-safe hash check, and order confirmation email embedding');

  // Unpaid order must NOT receive a pickup code
  const unpaidOrderId = '22222222-bbbb-4bbb-8bbb-222222222222';
  db.orders.push({
    id: unpaidOrderId,
    order_number: 'ODA-UNPAID02',
    user_id: buyerId,
    status: 'pending',
    payment_status: 'pending',
    total: 1500,
    pickup_point_id: hubCbdId,
    pickup_collection_status: 'ready_for_collection',
    collected_at: null,
    pickup_code_used_at: null,
    notes: JSON.stringify({ deliveryMethod: 'pickup', pickupPointId: hubCbdId }),
    created_at: new Date().toISOString()
  });
  const unpaidCode = await ensureOrderPickupVerificationCode(client, db.orders[1]);
  assert.equal(unpaidCode.pickupCode, null, 'Unpaid orders must never receive a pickup code');

  // Seed other test orders (cancelled, not ready, wrong location)
  const cancelledOrderId = '33333333-cccc-4ccc-8ccc-333333333333';
  const notReadyOrderId = '44444444-dddd-4ddd-8ddd-444444444444';
  const wrongHubOrderId = '55555555-eeee-4eee-8eee-555555555555';

  db.orders.push(
    {
      id: cancelledOrderId,
      order_number: 'ODA-CANCEL03',
      user_id: buyerId,
      status: 'processing',
      payment_status: 'success',
      total: 1800,
      pickup_point_id: hubCbdId,
      pickup_collection_status: 'ready_for_collection',
      collected_at: null,
      pickup_code_used_at: null,
      created_at: new Date().toISOString()
    },
    {
      id: notReadyOrderId,
      order_number: 'ODA-NOTRDY04',
      user_id: buyerId,
      status: 'processing',
      payment_status: 'success',
      total: 2100,
      pickup_point_id: hubCbdId,
      pickup_collection_status: 'not_ready',
      collected_at: null,
      pickup_code_used_at: null,
      created_at: new Date().toISOString()
    },
    {
      id: wrongHubOrderId,
      order_number: 'ODA-WRONGH05',
      user_id: buyerId,
      status: 'processing',
      payment_status: 'success',
      total: 3000,
      pickup_point_id: hubWestlandsId,
      pickup_collection_status: 'ready_for_collection',
      collected_at: null,
      pickup_code_used_at: null,
      created_at: new Date().toISOString()
    }
  );

  // Issue pickup codes for cancelled (before cancellation), notReady, and wrongHub orders
  const cancelledCodeRes = await ensureOrderPickupVerificationCode(client, db.orders[2]);
  db.orders[2].status = 'cancelled'; // Buyer cancelled afterwards
  const notReadyCodeRes = await ensureOrderPickupVerificationCode(client, db.orders[3]);
  const wrongHubCodeRes = await ensureOrderPickupVerificationCode(client, db.orders[4]);

  // Also give unpaid order a synthetic hash/salt to test verify step checking payment_status even if an order ref is supplied
  db.orders[1].pickup_code_hash = storedOrder.pickup_code_hash;
  db.orders[1].pickup_code_salt = storedOrder.pickup_code_salt;

  // Scenario 2: Invalid code
  const invalidRes = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: 'PKP-ZZZZ-9999',
    orderReference: 'ODA-READY001'
  });
  assert.equal(invalidRes.valid, false);
  assert.equal(invalidRes.outcome, 'Invalid Order Code');
  pass('Scenario 2: Invalid pickup verification code returns "Invalid Order Code"');

  // Scenario 3: Order Not Found
  const notFoundRes = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: codeFirst.pickupCode,
    orderReference: 'ODA-DOESNOTEXIST'
  });
  assert.equal(notFoundRes.valid, false);
  assert.equal(notFoundRes.outcome, 'Order Not Found');
  pass('Scenario 3: Non-existent order reference returns "Order Not Found"');

  // Scenario 4: Payment Pending
  const paymentPendingRes = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: codeFirst.pickupCode,
    orderReference: 'ODA-UNPAID02'
  });
  assert.equal(paymentPendingRes.valid, false);
  assert.equal(paymentPendingRes.outcome, 'Payment Pending');
  pass('Scenario 4: Unpaid order returns "Payment Pending"');

  // Scenario 5: Order Cancelled
  const cancelledRes = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: cancelledCodeRes.pickupCode!,
    orderReference: 'ODA-CANCEL03'
  });
  assert.equal(cancelledRes.valid, false);
  assert.equal(cancelledRes.outcome, 'Order Cancelled');
  pass('Scenario 5: Cancelled order returns "Order Cancelled"');

  // Scenario 6: Parcel Not Yet Ready
  const notReadyRes = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: notReadyCodeRes.pickupCode!,
    orderReference: 'ODA-NOTRDY04'
  });
  assert.equal(notReadyRes.valid, false);
  assert.equal(notReadyRes.outcome, 'Parcel Not Yet Ready');
  pass('Scenario 6: Unready parcel returns "Parcel Not Yet Ready"');

  // Scenario 7: Wrong Pickup Location
  const wrongHubRes = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: wrongHubCodeRes.pickupCode!,
    orderReference: 'ODA-WRONGH05'
  });
  assert.equal(wrongHubRes.valid, false);
  assert.equal(wrongHubRes.outcome, 'Wrong Pickup Location');
  pass('Scenario 7: Parcel assigned to another pickup point returns "Wrong Pickup Location"');

  // Scenario 10: Unauthorized / suspended / unapproved personnel blocked
  const suspendedPersonnel: PersonnelContext = { ...activeAttendant, status: 'suspended', is_approved: false };
  const unauthRes = await verifyOrderPickupCodeService(client, suspendedPersonnel, {
    pickupCode: codeFirst.pickupCode!
  });
  assert.equal(unauthRes.valid, false);
  assert.equal(unauthRes.httpStatus, 403);
  pass('Scenario 10: Suspended/unapproved personnel is strictly blocked (HTTP 403)');

  // Scenario 1: Valid order + valid pickup code + masked receiver preview
  const validRes = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: codeFirst.pickupCode!
  });
  assert.equal(validRes.valid, true);
  assert.equal(validRes.outcome, 'Valid Order – Ready for Collection');
  assert.ok(validRes.parcel);
  assert.equal(validRes.parcel.customerName, 'Grace Muthoni');
  assert.equal(validRes.parcel.maskedPhone, maskPhoneNumber('254712345678'));
  assert.equal(validRes.parcel.maskedPhone.includes('12345'), false, 'Full phone number must never be exposed');
  assert.equal((validRes.parcel as any).total, undefined, 'Financial totals/payment tokens must not be unnecessarily exposed');
  pass('Scenario 1a: Valid order & pickup code passes all 9 checks with masked receiver preview');

  // Handover must be blocked if receiverIdentityConfirmed === false
  const noConfirmHandover = await confirmParcelHandoverService(client, activeAttendant, {
    orderId: readyOrderId,
    pickupCode: codeFirst.pickupCode!,
    receiverIdentityConfirmed: false
  });
  assert.equal(noConfirmHandover.success, false);
  assert.equal(noConfirmHandover.httpStatus, 400);
  pass('Scenario 1b: Parcel release blocked until attendant confirms receiver identity');

  // Scenario 11: Concurrent handover protection (two simultaneous confirm clicks -> strictly 1 succeeds, 1 gets 409)
  const [raceA, raceB] = await Promise.all([
    confirmParcelHandoverService(client, activeAttendant, {
      orderId: readyOrderId,
      pickupCode: codeFirst.pickupCode!,
      receiverIdentityConfirmed: true,
      handoverNotes: 'National ID matched'
    }),
    confirmParcelHandoverService(client, activeAttendant, {
      orderId: readyOrderId,
      pickupCode: codeFirst.pickupCode!,
      receiverIdentityConfirmed: true,
      handoverNotes: 'Duplicate parallel request'
    })
  ]);
  const successes = [raceA, raceB].filter((r) => r.success);
  const conflicts = [raceA, raceB].filter((r) => !r.success && r.outcome === 'Already Collected' && r.httpStatus === 409);
  assert.equal(successes.length, 1, 'Exactly one concurrent handover must succeed');
  assert.equal(conflicts.length, 1, 'Duplicate concurrent handover must fail atomically with 409 Already Collected');

  // Verify code ciphertext wiped & order marked collected + audit log created + notifications emitted
  assert.equal(db.orders[0].status, 'delivered');
  assert.equal(db.orders[0].pickup_collection_status, 'collected');
  assert.equal(db.orders[0].pickup_code_ciphertext, null);
  assert.ok(db.orders[0].pickup_code_used_at);
  assert.ok(db.orders[0].pickup_code_invalidated_at);
  assert.equal(db.parcel_collection_audits.length, 1);
  assert.equal(db.parcel_collection_audits[0].receiver_identity_confirmed, true);
  assert.ok(db.notifications.some((n) => n.user_id === buyerId && n.title === 'Parcel Collected'));
  assert.ok(db.notifications.some((n) => n.user_id === adminId && n.title === 'Parcel Handed Over'));
  pass('Scenario 1c & 11: Atomic parcel handover succeeds once, creates immutable audit + notifications, and rejects concurrent duplicates');

  // Scenario 8: Re-verifying collected order/code returns Already Collected
  const alreadyCollectedVerify = await verifyOrderPickupCodeService(client, activeAttendant, {
    pickupCode: codeFirst.pickupCode!
  });
  assert.equal(alreadyCollectedVerify.valid, false);
  assert.equal(alreadyCollectedVerify.outcome, 'Already Collected');
  assert.equal(alreadyCollectedVerify.httpStatus, 409);
  pass('Scenario 8: Re-verifying used code returns "Already Collected"');

  // Scenario 9: Second sequential handover blocked cleanly
  const dupHandover = await confirmParcelHandoverService(client, activeAttendant, {
    orderId: readyOrderId,
    pickupCode: codeFirst.pickupCode!,
    receiverIdentityConfirmed: true
  });
  assert.equal(dupHandover.success, false);
  assert.equal(dupHandover.outcome, 'Already Collected');
  assert.equal(dupHandover.httpStatus, 409);
  pass('Scenario 9: Duplicate collection attempt blocked cleanly');

  // Scenario 12: Assign an existing registered user as delivery personnel without requiring a password
  const existingCustomerId = '11111111-aaaa-4111-8111-aaaaaaaaaaaa';
  authUsers.push({
    id: existingCustomerId,
    email: 'grace.existing@odamarket.co.ke',
    app_metadata: { role: 'customer' },
    user_metadata: { full_name: 'Grace Njeri' },
    phone: '+254700112233'
  });
  db.profiles.push({
    id: existingCustomerId,
    email: 'grace.existing@odamarket.co.ke',
    full_name: 'Grace Njeri',
    first_name: 'Grace',
    last_name: 'Njeri',
    phone: '+254700112233',
    role: 'customer'
  });

  const assignExistingRes = await assignOrCreateDeliveryPersonnelService(client, {
    adminUserId: adminId,
    email: 'grace.existing@odamarket.co.ke',
    pickupPointId: hubCbdId
  });
  assert.equal(assignExistingRes.success, true);
  assert.equal(assignExistingRes.assignedExistingUser, true);
  assert.equal(assignExistingRes.personnel.user_id, existingCustomerId);
  assert.equal(assignExistingRes.personnel.pickup_point_id, hubCbdId);
  assert.equal(assignExistingRes.personnel.status, 'active');
  const updatedAuthUser = authUsers.find((u) => u.id === existingCustomerId);
  assert.equal(updatedAuthUser.app_metadata.role, 'delivery_personnel');

  // Re-assigning the same existing user to another hub updates cleanly without duplicate errors
  const reassignRes = await assignOrCreateDeliveryPersonnelService(client, {
    adminUserId: adminId,
    email: 'grace.existing@odamarket.co.ke',
    pickupPointId: hubWestlandsId
  });
  assert.equal(reassignRes.success, true);
  assert.equal(reassignRes.updatedExistingPersonnel, true);
  assert.equal(reassignRes.personnel.pickup_point_id, hubWestlandsId);

  // Admin accounts cannot be reassigned out of admin access
  authUsers.push({
    id: adminId,
    email: 'odamarket254@gmail.com',
    app_metadata: { role: 'super_admin' }
  });
  const blockAdminRes = await assignOrCreateDeliveryPersonnelService(client, {
    adminUserId: adminId,
    email: 'odamarket254@gmail.com',
    pickupPointId: hubCbdId
  });
  assert.equal(blockAdminRes.success, false);
  assert.equal(blockAdminRes.httpStatus, 400);
  pass('Scenario 12: Existing user can be assigned & reassigned as delivery personnel without password while protecting admin accounts');

  // Scenario 13: Verify production serverless entry (/api/index.ts) mounts /api/delivery routes & broadcast helper works
  const sentBroadcasts: Array<{ channel: string; event: string; payload: any }> = [];
  const fakeRealtimeSupabase: any = {
    channel(name: string) {
      return {
        async httpSend(event: string, payload: any) {
          sentBroadcasts.push({ channel: name, event, payload });
          return { success: true };
        }
      };
    },
    async removeChannel() {
      return 'ok';
    }
  };
  await broadcastDeliveryHubUpdate(fakeRealtimeSupabase, [hubCbdId], {
    type: 'parcel_collected',
    orderId: readyOrderId,
    pickupPointId: hubCbdId
  });
  assert.ok(sentBroadcasts.some((b) => b.channel === 'delivery-admin' && b.event === 'hub_update'));
  assert.ok(sentBroadcasts.some((b) => b.channel === `delivery-hub:${hubCbdId}` && b.event === 'hub_update'));

  await new Promise<void>((resolve, reject) => {
    const server = http.createServer(prodApiApp);
    server.listen(0, '127.0.0.1', async () => {
      try {
        const addr = server.address() as any;
        const base = `http://127.0.0.1:${addr.port}`;

        const pubRes = await fetch(`${base}/api/delivery/pickup-points/public`);
        assert.equal(pubRes.status, 200, 'Production /api/delivery/pickup-points/public must not 404');
        const pubJson: any = await pubRes.json();
        assert.equal(pubJson.success, true);
        assert.ok(String(pubRes.headers.get('cache-control') || '').includes('no-store'));

        const bootRes = await fetch(`${base}/api/delivery/bootstrap`);
        assert.equal(bootRes.status, 401, 'Production /api/delivery/bootstrap must hit deliveryRoutes auth guard, not 404');
        const bootJson: any = await bootRes.json();
        assert.equal(bootJson.errorCode, 'SESSION_EXPIRED');

        resolve();
      } catch (e) {
        reject(e);
      } finally {
        server.close();
      }
    });
  });
  pass('Scenario 13: Production serverless /api/index.ts mounts /api/delivery with no-store headers & realtime broadcast dispatch works');

  // Scenario 14: Third-Party Parcel Collection, Buyer Email Authorization, Encryption & Ownership Separation
  const thirdPartyOrderId = '77777777-ffff-4fff-8fff-777777777777';
  db.orders.push({
    id: thirdPartyOrderId,
    order_number: 'ODA-THIRDPARTY07',
    user_id: buyerId,
    status: 'processing',
    payment_status: 'success',
    total: 6500,
    pickup_point_id: hubCbdId,
    pickup_collection_status: 'ready_for_collection',
    collected_at: null,
    pickup_code_used_at: null,
    pickup_code_invalidated_at: null,
    notes: JSON.stringify({
      deliveryMethod: 'pickup',
      pickupPointId: hubCbdId,
      sub_status: 'ready_for_pickup',
      contactDetails: { fullName: 'Grace Muthoni', userPhone: '254712345678', userEmail: 'grace.muthoni@gmail.com' }
    }),
    created_at: new Date().toISOString()
  });

  const tpCodeRes = await ensureOrderPickupVerificationCode(client, db.orders.find((o) => o.id === thirdPartyOrderId));
  assert.ok(tpCodeRes.pickupCode);

  // 14a: Third-party handover without buyer authorization must fail
  const blockedWithoutAuth = await confirmParcelHandoverService(client, activeAttendant, {
    orderId: thirdPartyOrderId,
    pickupCode: tpCodeRes.pickupCode,
    receiverIdentityConfirmed: true,
    collectionType: 'authorized_representative'
  });
  assert.equal(blockedWithoutAuth.success, false);
  assert.equal(blockedWithoutAuth.httpStatus, 403);

  // 14b: Request buyer authorization email & capture encrypted representative identity
  const sentAuthEmails: any[] = [];
  const reqAuthRes = await requestThirdPartyAuthorizationService(
    client,
    activeAttendant,
    {
      orderId: thirdPartyOrderId,
      pickupCode: tpCodeRes.pickupCode,
      representativeFullName: 'Peter Kamau Njoroge',
      representativePhone: '+254722888999',
      representativeIdType: 'national_id',
      representativeIdNumber: '31894512',
      relationshipToBuyer: 'Brother'
    },
    { ipAddress: '127.0.0.1' },
    {
      sendEmailFn: async (payload) => {
        sentAuthEmails.push(payload);
        return { success: true, resendId: 're_test_123', sentAt: new Date().toISOString() };
      }
    }
  );
  assert.equal(reqAuthRes.success, true);
  assert.ok(reqAuthRes.authorization);
  assert.ok(reqAuthRes._testApprovalToken);
  assert.equal(sentAuthEmails.length, 1);
  assert.equal(sentAuthEmails[0].buyerEmail, 'grace.muthoni@gmail.com');
  assert.equal(sentAuthEmails[0].representativeName, 'Peter Kamau Njoroge');
  assert.equal((reqAuthRes.authorization as any).buyerEmail, undefined, 'Buyer email must never be leaked back to attendant');

  // Verify sensitive ID ciphertext decrypts back cleanly and masked ID hides leading digits
  const storedAuthRow = db.third_party_collection_authorizations.find((a) => a.id === reqAuthRes.authorization!.id);
  assert.ok(storedAuthRow.representative_id_ciphertext);
  assert.equal(storedAuthRow.representative_id_masked, maskIdentificationNumber('31894512'));
  assert.equal(decryptSensitiveIdentityValue(storedAuthRow.representative_id_ciphertext), '31894512');

  // 14c: Handover while still pending buyer email confirmation must be strictly blocked
  const blockedWhilePending = await confirmParcelHandoverService(client, activeAttendant, {
    orderId: thirdPartyOrderId,
    pickupCode: tpCodeRes.pickupCode,
    receiverIdentityConfirmed: true,
    collectionType: 'authorized_representative',
    authorizationId: reqAuthRes.authorization.id
  });
  assert.equal(blockedWhilePending.success, false);
  assert.equal(blockedWhilePending.httpStatus, 403);

  // 14d: Buyer declines authorization -> handover strictly blocked
  const declineRes = await respondThirdPartyAuthorizationService(client, {
    token: reqAuthRes._testApprovalToken!,
    decision: 'decline'
  });
  assert.equal(declineRes.success, true);
  assert.equal(declineRes.authorization?.authorizationStatus, 'declined');

  const blockedAfterDecline = await confirmParcelHandoverService(client, activeAttendant, {
    orderId: thirdPartyOrderId,
    pickupCode: tpCodeRes.pickupCode,
    receiverIdentityConfirmed: true,
    collectionType: 'authorized_representative',
    authorizationId: reqAuthRes.authorization.id
  });
  assert.equal(blockedAfterDecline.success, false);
  assert.equal(blockedAfterDecline.httpStatus, 403);

  // 14e: New request -> Buyer approves -> Atomic third-party handover succeeds & keeps original buyer as order owner
  const reqAuth2 = await requestThirdPartyAuthorizationService(
    client,
    activeAttendant,
    {
      orderId: thirdPartyOrderId,
      pickupCode: tpCodeRes.pickupCode,
      representativeFullName: 'Peter Kamau Njoroge',
      representativePhone: '+254722888999',
      representativeIdType: 'national_id',
      representativeIdNumber: '31894512',
      relationshipToBuyer: 'Brother'
    },
    { ipAddress: '127.0.0.1' },
    {
      sendEmailFn: async (payload) => {
        sentAuthEmails.push(payload);
        return { success: true, resendId: 're_test_456', sentAt: new Date().toISOString() };
      }
    }
  );
  assert.equal(reqAuth2.success, true);
  const approveRes = await respondThirdPartyAuthorizationService(client, {
    token: reqAuth2._testApprovalToken!,
    decision: 'approve'
  });
  assert.equal(approveRes.success, true);
  assert.equal(approveRes.authorization?.authorizationStatus, 'approved');

  const handoverTpRes = await confirmParcelHandoverService(client, activeAttendant, {
    orderId: thirdPartyOrderId,
    pickupCode: tpCodeRes.pickupCode,
    receiverIdentityConfirmed: true,
    collectionType: 'authorized_representative',
    authorizationId: reqAuth2.authorization!.id,
    handoverNotes: 'Verified National ID in person'
  });
  assert.equal(handoverTpRes.success, true);
  assert.equal(handoverTpRes.httpStatus, 200);

  // Verify order owner stays original buyer, while representative is stored as separate collector identity
  const finalTpOrder = db.orders.find((o) => o.id === thirdPartyOrderId);
  assert.equal(finalTpOrder.user_id, buyerId, 'Order ownership MUST strictly remain with the original buyer');
  assert.equal(finalTpOrder.pickup_collection_status, 'collected');
  assert.equal(db.third_party_collection_records.length, 1);
  const tpRecord = db.third_party_collection_records[0];
  assert.equal(tpRecord.original_buyer_user_id, buyerId);
  assert.equal(tpRecord.original_buyer_name, 'Grace Muthoni');
  assert.equal(tpRecord.representative_full_name, 'Peter Kamau Njoroge');
  assert.equal(tpRecord.attendant_name, 'Samuel Kariuki');
  assert.equal(decryptSensitiveIdentityValue(tpRecord.representative_id_ciphertext), '31894512');
  assert.ok(db.third_party_identity_access_logs.some((l) => l.action === 'handover_recorded'));

  // Duplicate handover with consumed authorization or code must fail atomically
  const dupTpHandover = await confirmParcelHandoverService(client, activeAttendant, {
    orderId: thirdPartyOrderId,
    pickupCode: tpCodeRes.pickupCode,
    receiverIdentityConfirmed: true,
    collectionType: 'authorized_representative',
    authorizationId: reqAuth2.authorization!.id
  });
  assert.equal(dupTpHandover.success, false);
  assert.equal(dupTpHandover.httpStatus, 409);

  pass('Scenario 14: Third-party representative verification, buyer email approval/decline enforcement, AES-256 ID encryption, and original buyer ownership preservation');

  console.log(`\nALL ${passed} PARCEL PICKUP & DELIVERY PANEL TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error('Fatal test failure:', err);
  process.exit(1);
});
