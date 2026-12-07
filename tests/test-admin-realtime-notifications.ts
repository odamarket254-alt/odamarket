import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createAdminInAppNotification, syncRecentPaidOrdersForAdmins } from '../routes/notificationRoutes.js';
import { processAuthoritativePaymentVerification } from '../routes/paymentVerificationService.js';
import { FetchLike } from '../routes/payheroService.js';
import { useNotificationStore, AppNotification } from '../src/store/useNotificationStore.js';
import {
  parseOrderIdFromNotification,
  isAdminOrderReceivedNotification
} from '../src/services/notificationService.js';
import {
  isOrderAlertSoundEnabled,
  setOrderAlertSoundEnabled,
  playOrderAlertSound
} from '../src/lib/orderAlertSound.js';

type TableName =
  | 'profiles'
  | 'notifications'
  | 'orders'
  | 'order_items'
  | 'products'
  | 'payment_transactions'
  | 'payment_verification_logs';

function createMockSupabase() {
  const db: Record<TableName, any[]> = {
    profiles: [],
    notifications: [],
    orders: [],
    order_items: [],
    products: [],
    payment_transactions: [],
    payment_verification_logs: []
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

    gte(col: string, val: any) {
      this.filters.push((r) => String(r[col] ?? '') >= String(val ?? ''));
      return this;
    }

    in(col: string, vals: any[]) {
      if (this.table === 'profiles' && col === 'role' && vals.includes('super_admin')) {
        throw new Error('invalid input value for enum user_role: "super_admin"');
      }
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
      const rows = Array.isArray(res.data) ? res.data : [];
      return { data: rows[0] || null, error: res.error };
    }

    async single() {
      const res = await this.exec();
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
      const matches = (r: any) => this.filters.every((fn) => fn(r));

      if (this.mode === 'insert') {
        const inserted: any[] = [];
        for (const item of this.payload) {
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

  let passed = 0;
  function pass(label: string) {
    passed++;
    console.log(`PASS [${passed}]: ${label}`);
  }

  // 1. Role targeting + deduplication for createAdminInAppNotification
  const { db, client } = createMockSupabase();
  db.profiles.push(
    { id: 'admin-1', role: 'admin' },
    { id: 'super-1', role: 'super_admin' },
    { id: 'mgr-1', role: 'manager' },
    { id: 'mod-1', role: 'moderator' },
    { id: 'sup-1', role: 'support_agent' },
    { id: 'cust-1', role: 'customer' }
  );

  const orderId = '11111111-2222-4333-8444-555555555555';
  const res1 = await createAdminInAppNotification(client, {
    title: 'New Order Received! 📦',
    message: 'Order #ODA-11111111 (KSh 2,500) received from Grace Muthoni.',
    type: `admin_new_order:${orderId}`,
    orderId
  });
  assert.equal(res1.created, 5);
  assert.equal(db.notifications.length, 5);
  assert.equal(
    db.notifications.some((n) => n.user_id === 'cust-1'),
    false
  );
  assert.equal(db.notifications[0].order_id, orderId);
  assert.equal(db.notifications[0].is_read, false);
  pass('createAdminInAppNotification targets all admin roles and excludes customers');

  // Re-running with same type must deduplicate cleanly
  const resDup = await createAdminInAppNotification(client, {
    title: 'New Order Received! 📦',
    message: 'Order #ODA-11111111 (KSh 2,500) received from Grace Muthoni.',
    type: `admin_new_order:${orderId}`,
    orderId
  });
  assert.equal(resDup.created, 0);
  assert.equal(db.notifications.length, 5);
  pass('createAdminInAppNotification deduplicates repeat webhook/trigger events');

  // 2. Payment verification creates ONLY paid order-received admin notifications (no low-stock, no failed-payment)
  const prodId = 'prod-low-stock-1';
  const paidOrderId = '22222222-3333-4444-8555-666666666666';
  const paidExtRef = `ord_${paidOrderId}_1765000000000`;
  db.products.push({ id: prodId, name: 'Organic Acacia Honey 500g', stock: 7 });
  db.orders.push({
    id: paidOrderId,
    user_id: 'cust-1',
    order_number: 'ODA-22222222',
    status: 'pending',
    payment_status: 'pending',
    payment_reference: paidExtRef,
    total: 1400,
    subtotal: 1200,
    delivery_fee: 200,
    notes: JSON.stringify({
      payment_reference: paidExtRef,
      contactDetails: { fullName: 'Wanjiku Kamau', userEmail: 'wanjiku@gmail.com', userPhone: '254712345678' }
    })
  });
  db.order_items.push({
    order_id: paidOrderId,
    product_id: prodId,
    product_name: 'Organic Acacia Honey 500g',
    quantity: 3,
    unit_price: 400,
    total_price: 1200
  });
  db.payment_transactions.push({
    id: 'tx-paid-1',
    order_id: paidOrderId,
    user_id: 'cust-1',
    external_reference: paidExtRef,
    payhero_reference: 'PH-1',
    amount: 1400,
    payment_status: 'pending'
  });

  const paidStatusFetch: FetchLike = async () =>
    makeJsonResponse(200, {
      status: 'SUCCESS',
      reference: 'PH-1',
      external_reference: paidExtRef,
      CheckoutRequestID: 'ws_CO_PAID_1',
      provider_reference: 'ABC123XYZ',
      amount: 1400,
      currency: 'KES',
      ResultCode: 0,
      ResultDesc: 'Success'
    });

  const payRes = await processAuthoritativePaymentVerification({
    orderId: paidOrderId,
    reference: paidExtRef,
    payheroReference: 'PH-1',
    source: 'webhook',
    fetchImpl: paidStatusFetch,
    supabaseClient: client
  });
  assert.equal(payRes.status, 'paid');
  assert.equal(db.products[0].stock, 4);
  const admin1PaidNotifs = db.notifications.filter((n) => n.user_id === 'admin-1');
  const orderBellNotif = admin1PaidNotifs.find((n) => n.type === `admin_new_order:${paidOrderId}`);
  assert.ok(orderBellNotif);
  assert.ok(orderBellNotif.message.includes('Wanjiku Kamau'));
  assert.ok(orderBellNotif.message.includes('ODA-22222222'));
  assert.equal(
    admin1PaidNotifs.some((n) => String(n.type).startsWith('admin_low_stock:')),
    false
  );
  pass('Verified payment creates ONLY order-received admin bell notification (no low-stock spam)');

  // Failed payment must NOT create an admin bell notification
  const failedOrderId = '33333333-4444-4555-8666-777777777777';
  const failedExtRef = `ord_${failedOrderId}_1765000000001`;
  db.orders.push({
    id: failedOrderId,
    user_id: 'cust-1',
    order_number: 'ODA-33333333',
    status: 'pending',
    payment_status: 'pending',
    payment_reference: failedExtRef,
    total: 900,
    notes: JSON.stringify({ payment_reference: failedExtRef })
  });
  db.payment_transactions.push({
    id: 'tx-fail-1',
    order_id: failedOrderId,
    user_id: 'cust-1',
    external_reference: failedExtRef,
    payhero_reference: 'PH-FAIL-1',
    amount: 900,
    payment_status: 'pending'
  });

  const failedStatusFetch: FetchLike = async () =>
    makeJsonResponse(200, {
      status: 'FAILED',
      reference: 'PH-FAIL-1',
      external_reference: failedExtRef,
      ResultCode: 1,
      ResultDesc: 'Insufficient balance'
    });

  const failRes = await processAuthoritativePaymentVerification({
    orderId: failedOrderId,
    reference: failedExtRef,
    payheroReference: 'PH-FAIL-1',
    source: 'webhook',
    fetchImpl: failedStatusFetch,
    supabaseClient: client
  });
  assert.equal(failRes.status, 'failed');
  assert.equal(
    db.notifications.some(
      (n) => n.user_id === 'admin-1' && String(n.type).startsWith('admin_payment_failed:')
    ),
    false
  );
  pass('Failed payment does NOT create admin bell notification');

  // 3. Admin bell strict filter excludes non-order-received notifications
  assert.equal(isAdminOrderReceivedNotification({ type: `admin_new_order:${paidOrderId}` }), true);
  assert.equal(isAdminOrderReceivedNotification({ type: `admin_payment_failed:${failedOrderId}` }), false);
  assert.equal(isAdminOrderReceivedNotification({ type: `admin_low_stock:${prodId}:4` }), false);
  assert.equal(isAdminOrderReceivedNotification({ type: `admin_new_user:u-1` }), false);
  assert.equal(isAdminOrderReceivedNotification({ type: `admin_support_ticket:t-1` }), false);
  assert.equal(isAdminOrderReceivedNotification({ type: 'promotional_announcement' }), false);
  assert.equal(isAdminOrderReceivedNotification({ type: `order_status:confirmed:${paidOrderId}` }), false);
  pass('isAdminOrderReceivedNotification strictly permits only user order received notifications');

  // 4. Notification store Realtime state, deduplication, scoped markAllAsRead, delete
  useNotificationStore.getState().reset();
  const sampleOrder1: AppNotification = {
    id: 'notif-1',
    user_id: 'admin-1',
    order_id: paidOrderId,
    type: `admin_new_order:${paidOrderId}`,
    title: 'New Order Received! 📦',
    message: 'Order ODA-22222222 (KSh 1,400) received from Wanjiku Kamau.',
    is_read: false,
    created_at: new Date().toISOString()
  };
  const sampleOrder2: AppNotification = {
    id: 'notif-2',
    user_id: 'admin-1',
    order_id: orderId,
    type: `admin_new_order:${orderId}`,
    title: 'New Order Received! 📦',
    message: 'Order #ODA-11111111 (KSh 2,500) received from Grace Muthoni.',
    is_read: false,
    created_at: new Date().toISOString()
  };

  useNotificationStore.getState().addNotification(sampleOrder1, false);
  useNotificationStore.getState().addNotification(sampleOrder2, false);
  // Duplicate by ID
  useNotificationStore.getState().addNotification(sampleOrder1, false);
  // Duplicate by (type, user_id) from simultaneous broadcast + postgres_changes
  useNotificationStore.getState().addNotification({ ...sampleOrder1, id: 'notif-1-broadcast' }, false);

  assert.equal(useNotificationStore.getState().notifications.length, 2);
  assert.equal(useNotificationStore.getState().unreadCount, 2);
  pass('useNotificationStore adds incoming Realtime order events and deduplicates duplicates');

  await useNotificationStore.getState().markAsRead('notif-1');
  assert.equal(useNotificationStore.getState().unreadCount, 1);

  await useNotificationStore.getState().markAllAsRead('admin-1', ['notif-1', 'notif-2']);
  assert.equal(useNotificationStore.getState().unreadCount, 0);

  await useNotificationStore.getState().deleteNotification('notif-2');
  assert.equal(useNotificationStore.getState().notifications.length, 1);
  pass('useNotificationStore markAsRead, scoped markAllAsRead, and deleteNotification work cleanly');

  // 5. Order ID parsing compatibility
  assert.equal(
    parseOrderIdFromNotification({
      type: `admin_new_order:${paidOrderId}`,
      message: 'New order received'
    }),
    paidOrderId
  );
  pass('parseOrderIdFromNotification extracts order UUID from notification metadata');

  // 6. syncRecentPaidOrdersForAdmins catches missed paid orders cleanly and is idempotent
  const missedOrderId = '44444444-5555-4666-8777-888888888888';
  db.orders.push({
    id: missedOrderId,
    user_id: 'cust-1',
    order_number: 'ODA-44444444',
    status: 'processing',
    payment_status: 'paid',
    total: 3250,
    notes: JSON.stringify({
      contactDetails: { fullName: 'Amina Hassan' }
    }),
    created_at: new Date().toISOString()
  });

  const syncFirst = await syncRecentPaidOrdersForAdmins(client);
  assert.equal(syncFirst.synced, 5);
  assert.equal(syncFirst.createdNotifications.length, 5);
  assert.equal(
    db.notifications.some(
      (n) => n.user_id === 'admin-1' && n.type === `admin_new_order:${missedOrderId}` && n.message.includes('Amina Hassan')
    ),
    true
  );

  // Second run must skip because admin_bell_notified is now true and type already exists
  const syncSecond = await syncRecentPaidOrdersForAdmins(client);
  assert.equal(syncSecond.synced, 0);
  assert.equal(syncSecond.createdNotifications.length, 0);
  pass('syncRecentPaidOrdersForAdmins creates notifications for missed paid orders once idempotently');

  // 7. Order alert sound helper handles default enabled state & non-browser execution gracefully
  assert.equal(isOrderAlertSoundEnabled(), true);
  setOrderAlertSoundEnabled(false);
  const soundPlayed = await playOrderAlertSound();
  assert.equal(soundPlayed, false);
  pass('orderAlertSound defaults to enabled and fails safely outside browser audio contexts');

  console.log(`\nALL ${passed} ADMIN ORDER-ONLY REAL-TIME NOTIFICATION TESTS PASSED!`);
}

runTests().catch((err) => {
  console.error('Fatal test failure:', err);
  process.exit(1);
});
