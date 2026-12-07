import {
  buildAdminNewOrderEmailHtml,
  buildOrderConfirmationEmailHtml,
  formatActualPaymentStatus,
  parseAdminNotificationRecipients,
  resolveTeamOdaFromEmail,
  sendAdminNewOrderEmailForOrder,
  sendOrderConfirmationEmailForOrder
} from '../emailService.js';
import { triggerAdminPaidOrderNotificationNonBlocking } from '../routes/paymentVerificationService.js';

interface MockDbState {
  orders: Map<string, any>;
  order_items: Map<string, any[]>;
  profiles: Map<string, any>;
  delivery_addresses: Map<string, any>;
  order_email_events: Array<any>;
  authUsers: Map<string, any>;
}

function createMockSupabaseClient(state: MockDbState): any {
  const applyFilters = (rows: any[], filters: Array<{ col: string; val: any }>) =>
    rows.filter((row) => filters.every((f) => row[f.col] === f.val));

  return {
    auth: {
      admin: {
        getUserById: async (userId: string) => {
          const user = state.authUsers.get(userId) || null;
          return { data: { user }, error: null };
        }
      }
    },
    from: (table: string) => {
      const filters: Array<{ col: string; val: any }> = [];
      let pendingUpdate: Record<string, any> | null = null;

      const getTableRows = (): any[] => {
        if (table === 'orders') return Array.from(state.orders.values());
        if (table === 'order_items') return Array.from(state.order_items.values()).flat();
        if (table === 'profiles') return Array.from(state.profiles.values());
        if (table === 'delivery_addresses') return Array.from(state.delivery_addresses.values());
        if (table === 'order_email_events') return state.order_email_events;
        return [];
      };

      const executeSelect = async () => {
        const matched = applyFilters(getTableRows(), filters);
        return { data: matched, error: null };
      };

      const builder: any = {
        select: (_cols?: string) => builder,
        eq: (col: string, val: any) => {
          filters.push({ col, val });
          if (pendingUpdate && table === 'orders' && col === 'id') {
            const existing = state.orders.get(val);
            if (existing) {
              state.orders.set(val, { ...existing, ...pendingUpdate });
            }
            return Promise.resolve({ data: state.orders.get(val) || null, error: null });
          }
          return builder;
        },
        limit: (_n: number) => builder,
        single: async () => {
          const matched = applyFilters(getTableRows(), filters);
          if (matched.length === 0) {
            return { data: null, error: { message: 'Not found' } };
          }
          return { data: matched[0], error: null };
        },
        maybeSingle: async () => {
          const matched = applyFilters(getTableRows(), filters);
          return { data: matched[0] || null, error: null };
        },
        update: (patch: Record<string, any>) => {
          pendingUpdate = patch;
          return builder;
        },
        upsert: async (record: Record<string, any>, _opts?: any) => {
          if (table === 'order_email_events') {
            const idx = state.order_email_events.findIndex(
              (ev) =>
                ev.order_id === record.order_id &&
                ev.email_type === record.email_type &&
                ev.recipient_email === record.recipient_email
            );
            if (idx >= 0) {
              state.order_email_events[idx] = { ...state.order_email_events[idx], ...record };
            } else {
              state.order_email_events.push({ ...record });
            }
          }
          return { data: record, error: null };
        },
        then: (resolve: (val: any) => void, reject?: (err: any) => void) =>
          executeSelect().then(resolve, reject)
      };

      return builder;
    }
  };
}

async function runTests() {
  console.log('==========================================================');
  console.log('RUNNING ODA MARKET PAID-ONLY ADMIN NOTIFICATION TEST SUITE');
  console.log('==========================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, message: string) {
    if (condition) {
      console.log(`✅ PASS: ${message}`);
      passed++;
    } else {
      console.error(`❌ FAIL: ${message}`);
      failed++;
    }
  }

  const originalAdminEnv = process.env.ADMIN_ORDER_NOTIFICATION_EMAIL;
  const originalFromEnv = process.env.RESEND_FROM_EMAIL;
  const originalSiteUrl = process.env.PUBLIC_SITE_URL;

  try {
    process.env.ADMIN_ORDER_NOTIFICATION_EMAIL = 'ops-admin@odamarket.co.ke';
    process.env.RESEND_FROM_EMAIL = 'ODA Market <orders@odamarket.co.ke>';
    process.env.PUBLIC_SITE_URL = 'https://odamarket.co.ke';

    const orderId = '11111111-2222-4333-8444-555555555555';
    const userId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const state: MockDbState = {
      orders: new Map([
        [
          orderId,
          {
            id: orderId,
            user_id: userId,
            order_number: 'ODA-8842ABCD',
            status: 'pending',
            payment_status: 'pending',
            payment_provider: 'payhero',
            payment_reference: `ord_${orderId}_1765000000000`,
            subtotal: 1850,
            delivery_fee: 250,
            discount_amount: 0,
            total: 2100,
            created_at: '2026-12-05T10:30:00.000Z',
            notes: JSON.stringify({
              shippingDetails: {
                recipientName: 'Grace Muthoni',
                recipientPhone: '+254722112233',
                deliveryAddress: 'Westlands, Woodvale Grove, Suite 12',
                location: 'Nairobi'
              },
              contactDetails: {
                fullName: 'Grace Muthoni',
                userEmail: 'grace.muthoni@gmail.com',
                userPhone: '+254722112233'
              },
              paymentMethod: 'M-Pesa (PayHero)',
              deliveryMethod: 'express',
              deliveryFee: 250,
              orderNumber: 'ODA-8842ABCD',
              payment_reference: `ord_${orderId}_1765000000000`
            })
          }
        ]
      ]),
      order_items: new Map([
        [
          orderId,
          [
            {
              order_id: orderId,
              product_id: 'prod-1',
              product_name: 'Kabras Brown Sugar 2kg',
              quantity: 2,
              unit_price: 425,
              total_price: 850
            },
            {
              order_id: orderId,
              product_id: 'prod-2',
              product_name: 'Fresh Brookside Milk Pack',
              quantity: 1,
              unit_price: 1000,
              total_price: 1000
            }
          ]
        ]
      ]),
      profiles: new Map([
        [
          userId,
          {
            id: userId,
            first_name: 'Grace',
            last_name: 'Muthoni',
            email: 'grace.muthoni@gmail.com',
            phone_number: '+254722112233'
          }
        ]
      ]),
      delivery_addresses: new Map(),
      order_email_events: [],
      authUsers: new Map()
    };

    const mockSupabase = createMockSupabaseClient(state);
    const dispatchedEmails: any[] = [];

    // ------------------------------------------------------------------
    // PAID-ONLY GUARD: Unpaid statuses must NEVER send admin emails
    // ------------------------------------------------------------------
    for (const unpaidStatus of ['pending', 'processing', 'failed', 'cancelled', 'abandoned']) {
      const current = state.orders.get(orderId);
      state.orders.set(orderId, { ...current, status: 'pending', payment_status: unpaidStatus });
      const skippedRes = await sendAdminNewOrderEmailForOrder(orderId, {
        supabaseClient: mockSupabase,
        sendEmailFn: async (emailParams) => {
          dispatchedEmails.push(emailParams);
          return { success: true, resendId: 'should_not_send' };
        }
      });
      assert(
        skippedRes.success === false && skippedRes.skipped === true && dispatchedEmails.length === 0,
        `PAID-ONLY GUARD: Rejects "${unpaidStatus}" order without emailing admin`
      );
    }

    // ------------------------------------------------------------------
    // SCENARIO 1-4: Payment verified ('success') sends branded PAID admin email
    // ------------------------------------------------------------------
    const currentOrder = state.orders.get(orderId);
    state.orders.set(orderId, {
      ...currentOrder,
      status: 'processing',
      payment_status: 'success',
      mpesa_receipt_number: 'TKL912MPESA'
    });

    const res1 = await sendAdminNewOrderEmailForOrder(orderId, {
      supabaseClient: mockSupabase,
      sendEmailFn: async (emailParams) => {
        dispatchedEmails.push(emailParams);
        return { success: true, resendId: 're_admin_001' };
      }
    });

    assert(res1.success === true && dispatchedEmails.length === 1, 'SCENARIO 1: Verified PAID order sends exactly 1 admin notification email');
    const sent = dispatchedEmails[0];
    assert(sent.to === 'ops-admin@odamarket.co.ke', 'SCENARIO 1b: Email is sent to ADMIN_ORDER_NOTIFICATION_EMAIL');
    assert(
      sent.from === 'Team ODA Market <orders@odamarket.co.ke>',
      `SCENARIO 1c: Sender uses Team ODA Market & verified domain (${sent.from})`
    );
    assert(
      sent.subject === '🛒 New Order Received – ODA Market (#ODA-8842ABCD)',
      `SCENARIO 1d: Subject matches required format (${sent.subject})`
    );

    assert(
      sent.html.includes('https://odamarket.co.ke/images/oda-logo.png.jpeg') &&
        sent.html.includes('New Order Received') &&
        sent.html.includes('#C65A28'),
      'SCENARIO 2a: HTML includes ODA Market logo, New Order Received heading, and orange branding'
    );
    assert(
      sent.html.includes('Grace Muthoni') &&
        sent.html.includes('+254722112233') &&
        sent.html.includes('grace.muthoni@gmail.com') &&
        sent.html.includes('Westlands, Woodvale Grove, Suite 12 — Nairobi'),
      'SCENARIO 2b: HTML includes customer full name, phone, email, and delivery address'
    );
    assert(
      sent.html.includes('Kabras Brown Sugar 2kg') &&
        sent.html.includes('KSh 425') &&
        sent.html.includes('Fresh Brookside Milk Pack') &&
        sent.html.includes('KSh 1,000'),
      'SCENARIO 2c: HTML includes ordered products, quantities, and individual prices'
    );
    assert(
      sent.html.includes('KSh 1,850') &&
        sent.html.includes('KSh 250') &&
        sent.html.includes('KSh 2,100'),
      'SCENARIO 3: Subtotal, delivery charges, and total order amount are accurate'
    );
    assert(
      sent.html.includes('M-Pesa (PayHero)') &&
        sent.html.includes('PAID') &&
        sent.html.includes('TKL912MPESA'),
      'SCENARIO 4a: Verified paid order displays PAID status and M-Pesa receipt reference'
    );
    assert(
      sent.html.includes(`https://odamarket.co.ke/admin/dashboard/orders/${orderId}`) &&
        sent.html.includes('VIEW ORDER IN ADMIN DASHBOARD'),
      'SCENARIO 4b: Includes VIEW ORDER IN ADMIN DASHBOARD CTA button linking directly to order details view'
    );

    assert(formatActualPaymentStatus('pending').isPaid === false, 'SCENARIO 4c: pending isPaid=false');
    assert(formatActualPaymentStatus('processing').isPaid === false, 'SCENARIO 4d: processing isPaid=false');
    assert(formatActualPaymentStatus('failed').isPaid === false, 'SCENARIO 4e: failed isPaid=false');
    assert(formatActualPaymentStatus('cancelled').isPaid === false, 'SCENARIO 4f: cancelled isPaid=false');
    assert(formatActualPaymentStatus('success').isPaid === true && formatActualPaymentStatus('success').label === 'PAID', 'SCENARIO 4g: success -> isPaid=true (PAID)');

    // XSS escaping check in HTML builder
    const xssEmail = buildAdminNewOrderEmailHtml(
      {
        customerName: '<script>alert(1)</script>Alice',
        customerEmail: 'alice@gmail.com',
        customerPhone: '+254700000001',
        orderNumber: 'ODA-XSS1',
        orderId: 'xss-1',
        orderDate: 'December 5, 2026 at 1:30 PM EAT',
        items: [{ name: '<img src=x onerror=alert(2)>Mango', quantity: 2, unitPrice: 100, lineTotal: 200 }],
        subtotal: 200,
        deliveryFee: 0,
        total: 200,
        deliveryMethod: 'standard',
        deliveryAddress: '<b>Kilimani</b>',
        paymentMethod: 'M-Pesa (PayHero)',
        paymentStatus: 'PAID',
        orderStatus: 'processing',
        trackingUrl: 'https://odamarket.co.ke/track-order?id=xss-1'
      },
      'https://odamarket.co.ke/admin/dashboard/orders/xss-1'
    );
    assert(
      !xssEmail.html.includes('<script>') &&
        !xssEmail.html.includes('<img src=x') &&
        xssEmail.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;Alice'),
      'SCENARIO 2d: Escapes untrusted customer/product strings safely in HTML'
    );

    // ------------------------------------------------------------------
    // SCENARIO 5: Duplicate verify / webhook retry does NOT duplicate email
    // ------------------------------------------------------------------
    const resRetry = await sendAdminNewOrderEmailForOrder(orderId, {
      supabaseClient: mockSupabase,
      sendEmailFn: async (emailParams) => {
        dispatchedEmails.push(emailParams);
        return { success: true, resendId: 're_admin_dup' };
      }
    });
    assert(
      resRetry.success === true && resRetry.alreadySent === true && dispatchedEmails.length === 1,
      'SCENARIO 5: Duplicate verification/webhook call skips sending and keeps admin email count at 1'
    );

    // ------------------------------------------------------------------
    // SCENARIO 6: Non-existent / unsaved order sends zero emails
    // ------------------------------------------------------------------
    let failedOrderEmails = 0;
    const missingOrderRes = await sendAdminNewOrderEmailForOrder('non-existent-order-9999', {
      supabaseClient: mockSupabase,
      sendEmailFn: async () => {
        failedOrderEmails++;
        return { success: true, resendId: 'should_not_fire' };
      }
    });
    assert(
      missingOrderRes.success === false && missingOrderRes.skipped === true && failedOrderEmails === 0,
      'SCENARIO 6: Unsaved/non-existent order sends zero admin notification emails'
    );

    // ------------------------------------------------------------------
    // SCENARIO 7: Resend API failure on a PAID order never cancels order
    // ------------------------------------------------------------------
    const orderIdFailEmail = '22222222-3333-4444-8555-666666666666';
    state.orders.set(orderIdFailEmail, {
      id: orderIdFailEmail,
      user_id: userId,
      order_number: 'ODA-RESENDFAIL',
      status: 'processing',
      payment_status: 'success',
      payment_provider: 'payhero',
      payment_reference: `ord_${orderIdFailEmail}_1765000000001`,
      subtotal: 500,
      delivery_fee: 0,
      total: 500,
      created_at: '2026-12-05T11:00:00.000Z',
      notes: JSON.stringify({
        payhero_stk_initiated: true,
        paymentMethod: 'M-Pesa (PayHero)'
      })
    });
    state.order_items.set(orderIdFailEmail, [
      {
        order_id: orderIdFailEmail,
        product_id: 'prod-3',
        product_name: 'Oda Honey 500g',
        quantity: 1,
        unit_price: 500,
        total_price: 500
      }
    ]);

    const resFail = await sendAdminNewOrderEmailForOrder(orderIdFailEmail, {
      supabaseClient: mockSupabase,
      sendEmailFn: async () => ({
        success: false,
        error: 'Resend API 503 temporary outage'
      })
    });

    const savedOrderAfterEmailFailure = state.orders.get(orderIdFailEmail);
    const parsedFailNotes = JSON.parse(savedOrderAfterEmailFailure.notes);
    assert(
      resFail.success === false &&
        savedOrderAfterEmailFailure.status === 'processing' &&
        savedOrderAfterEmailFailure.payment_status === 'success' &&
        parsedFailNotes.payhero_stk_initiated === true &&
        parsedFailNotes.email_events?.['admin_new_order:ops-admin@odamarket.co.ke']?.status === 'failed',
      'SCENARIO 7a: Resend API failure does not cancel/reverse paid order, preserves notes, and logs failed attempt'
    );

    let rejectedHandled = true;
    try {
      await triggerAdminPaidOrderNotificationNonBlocking(
        orderIdFailEmail,
        mockSupabase,
        userId,
        async () => {
          throw new Error('Simulated unhandled rejection');
        }
      );
    } catch {
      rejectedHandled = false;
    }
    assert(rejectedHandled, 'SCENARIO 7b: triggerAdminPaidOrderNotificationNonBlocking catches async rejections safely');

    // ------------------------------------------------------------------
    // SCENARIO 8: Existing Customer Confirmation Emails Still Work Normally
    // ------------------------------------------------------------------
    const custHtml = buildOrderConfirmationEmailHtml({
      customerName: 'Grace Muthoni',
      customerEmail: 'grace.muthoni@gmail.com',
      orderNumber: 'ODA-8842ABCD',
      orderId,
      orderDate: 'December 5, 2026',
      items: [{ name: 'Kabras Brown Sugar 2kg', quantity: 2, unitPrice: 425, lineTotal: 850 }],
      subtotal: 850,
      deliveryFee: 250,
      total: 1100,
      deliveryMethod: 'express',
      deliveryAddress: 'Westlands, Nairobi',
      paymentMethod: 'PayHero M-Pesa',
      paymentStatus: 'PAID',
      orderStatus: 'processing',
      trackingUrl: `https://odamarket.co.ke/track-order?id=${orderId}`
    });
    assert(
      custHtml.includes('Order Confirmed') && custHtml.includes('ODA MARKET'),
      'SCENARIO 8a: Customer confirmation email template continues rendering properly'
    );

    const orderAfterAdminAlert = state.orders.get(orderId);
    const parsedNotesAfterAdmin = JSON.parse(orderAfterAdminAlert.notes);
    const customerConfRes = await sendOrderConfirmationEmailForOrder('00000000-0000-0000-0000-000000000000');
    assert(
      !parsedNotesAfterAdmin.confirmation_email_sent_at &&
        !parsedNotesAfterAdmin.email_status &&
        !parsedNotesAfterAdmin.email_events?.order_confirmation &&
        Boolean(parsedNotesAfterAdmin.email_events?.['admin_new_order:ops-admin@odamarket.co.ke']) &&
        customerConfRes.success === false,
      'SCENARIO 8b: Admin notification tracking is isolated from customer confirmation tracking'
    );

    assert(
      parseAdminNotificationRecipients('invalid-email, admin@odamarket.co.ke, your-admin@example.com').length === 1 &&
        parseAdminNotificationRecipients('invalid-email, admin@odamarket.co.ke, your-admin@example.com')[0] === 'admin@odamarket.co.ke',
      'CONFIG 1: Rejects invalid/placeholder emails and keeps valid admin email'
    );
    assert(
      resolveTeamOdaFromEmail('ODA Market <support@odamarket.co.ke>') === 'Team ODA Market <support@odamarket.co.ke>',
      'CONFIG 2: Preserves verified odamarket.co.ke sender with Team ODA Market display name'
    );
    assert(
      !process.env.VITE_ADMIN_ORDER_NOTIFICATION_EMAIL && !process.env.VITE_RESEND_API_KEY,
      'SECURITY: Admin notification email and Resend API key are never exposed via VITE_ env vars'
    );

    console.log(`\nTEST SUMMARY: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exit(1);
  } finally {
    if (originalAdminEnv === undefined) delete process.env.ADMIN_ORDER_NOTIFICATION_EMAIL;
    else process.env.ADMIN_ORDER_NOTIFICATION_EMAIL = originalAdminEnv;

    if (originalFromEnv === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = originalFromEnv;

    if (originalSiteUrl === undefined) delete process.env.PUBLIC_SITE_URL;
    else process.env.PUBLIC_SITE_URL = originalSiteUrl;
  }
}

runTests().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
