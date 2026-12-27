import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_STAFF_ROLES,
  assertCanModifyStaffTarget,
  getDefaultPermissionsForRole,
  hasModulePermission,
  isStaffRole,
  RBAC_MODULES,
  type StaffUserContext
} from '../routes/adminRbacService';
import { computeAuditDiff, sanitizeAuditPayload } from '../routes/adminAuditService';
import {
  resolveCartPricingWithPromotions,
  validateCouponForOrder
} from '../routes/promotionsService';

function createMockSupabase(fixtures: {
  products?: Record<string, any>;
  flashSales?: any[];
  flashSaleItems?: any[];
  coupons?: any[];
  storeSettings?: Record<string, any>;
  redemptionCount?: number;
  paidOrdersCount?: number;
}) {
  const from = (table: string) => {
    const state: any = {
      filters: {} as Record<string, any>,
      ilikeFilters: {} as Record<string, any>,
      lteFilters: {} as Record<string, any>,
      gteFilters: {} as Record<string, any>
    };

    const queryBuilder: any = {
      select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
        state.countOnly = Boolean(opts?.head);
        return queryBuilder;
      },
      eq: (col: string, val: any) => {
        state.filters[col] = val;
        return queryBuilder;
      },
      ilike: (col: string, val: any) => {
        state.ilikeFilters[col] = val;
        return queryBuilder;
      },
      lte: (col: string, val: any) => {
        state.lteFilters[col] = val;
        return queryBuilder;
      },
      gte: (col: string, val: any) => {
        state.gteFilters[col] = val;
        return queryBuilder;
      },
      gt: (col: string, val: any) => {
        state.gteFilters[col] = val;
        return queryBuilder;
      },
      lt: (col: string, val: any) => {
        state.lteFilters[col] = val;
        return queryBuilder;
      },
      neq: () => queryBuilder,
      limit: () => queryBuilder,
      in: (_col: string, _vals: any[]) => queryBuilder,
      order: () => queryBuilder,
      single: async () => {
        const res = await queryBuilder.maybeSingle();
        if (!res.data) {
          return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
        }
        return res;
      },
      maybeSingle: async () => {
        if (table === 'store_settings') {
          const val = fixtures.storeSettings?.[state.filters.section || state.filters.category];
          return { data: val ? { config: val } : null, error: null };
        }
        if (table === 'products') {
          const prod = fixtures.products?.[state.filters.id] || null;
          return { data: prod, error: null };
        }
        if (table === 'discount_coupons') {
          const targetCode = String(state.ilikeFilters.code || '').toUpperCase();
          const match = (fixtures.coupons || []).find(
            (c) => String(c.code).toUpperCase() === targetCode && (!('is_archived' in state.filters) || c.is_archived === state.filters.is_archived)
          );
          return { data: match || null, error: null };
        }
        return { data: null, error: null };
      },
      then: (resolve: (val: any) => void) => {
        if (state.countOnly) {
          if (table === 'coupon_redemptions') {
            return resolve({ count: fixtures.redemptionCount ?? 0, error: null });
          }
          if (table === 'orders') {
            return resolve({ count: fixtures.paidOrdersCount ?? 0, error: null });
          }
        }
        if (table === 'flash_sales') {
          const enriched = (fixtures.flashSales || []).map((fs) => ({
            ...fs,
            items: (fixtures.flashSaleItems || []).filter((fsi) => fsi.flash_sale_id === fs.id)
          }));
          return resolve({ data: enriched, error: null });
        }
        if (table === 'flash_sale_items') {
          return resolve({ data: fixtures.flashSaleItems || [], error: null });
        }
        return resolve({ data: [], error: null });
      }
    };
    return queryBuilder;
  };

  return { from } as any;
}

async function runTests() {
  console.log('Running ODA Market Admin Panel & Promotions Activation Tests...');

  // 1. RBAC matrix covers all 8 staff roles and 14 modules
  assert.equal(ADMIN_STAFF_ROLES.length, 8, 'Expected 8 staff roles');
  assert.equal(RBAC_MODULES.length, 14, 'Expected 14 RBAC modules');
  assert.equal(isStaffRole('cashier'), true);
  assert.equal(isStaffRole('warehouse_staff'), true);
  assert.equal(isStaffRole('buyer'), false);
  assert.equal(isStaffRole('delivery_personnel'), false);

  const superAdminCtx: StaffUserContext = {
    userId: 'u-super',
    email: 'odamarket254@gmail.com',
    name: 'Super Admin',
    role: 'super_admin',
    status: 'active',
    isDeleted: false,
    permissions: getDefaultPermissionsForRole('super_admin'),
    hasUserOverrides: false
  };
  assert.equal(hasModulePermission(superAdminCtx, 'security', 'manage_sensitive'), true);

  const cashierCtx: StaffUserContext = {
    userId: 'u-cashier',
    email: 'cashier@odamarket.co.ke',
    name: 'Cashier',
    role: 'cashier',
    status: 'active',
    isDeleted: false,
    permissions: getDefaultPermissionsForRole('cashier'),
    hasUserOverrides: false
  };
  assert.equal(hasModulePermission(cashierCtx, 'finance', 'view'), true);
  assert.equal(hasModulePermission(cashierCtx, 'audit', 'view'), false);
  assert.equal(hasModulePermission(cashierCtx, 'staff', 'delete'), false);

  const suspendedCtx: StaffUserContext = { ...superAdminCtx, status: 'suspended' };
  assert.equal(hasModulePermission(suspendedCtx, 'orders', 'view'), false, 'Suspended account must lose all permissions');

  // 2. Staff privilege escalation prevention
  const adminCtx: StaffUserContext = {
    userId: 'u-admin',
    email: 'admin@odamarket.co.ke',
    name: 'Admin',
    role: 'admin',
    status: 'active',
    isDeleted: false,
    permissions: getDefaultPermissionsForRole('admin'),
    hasUserOverrides: false
  };
  assert.equal(
    assertCanModifyStaffTarget(adminCtx, 'super_admin', 'u-super').allowed,
    false,
    'Admin must not modify super_admin'
  );
  assert.equal(
    assertCanModifyStaffTarget(adminCtx, 'cashier', 'u-cashier', 'super_admin').allowed,
    false,
    'Admin must not promote to super_admin'
  );
  assert.equal(
    assertCanModifyStaffTarget(adminCtx, 'cashier', 'u-cashier', 'manager').allowed,
    true,
    'Admin should be able to promote cashier to manager'
  );
  assert.equal(
    assertCanModifyStaffTarget(superAdminCtx, 'super_admin', 'u-super', 'cashier').allowed,
    false,
    'Super Admin must not self-demote'
  );

  // 3. Audit sanitization and diff tracking
  const sanitized = sanitizeAuditPayload({
    commission_rate: 12,
    payhero_api_key: 'secret_abc',
    service_role_key: 'jwt_xyz',
    password: 'my-password',
    safe_label: 'General Store'
  });
  assert.equal(sanitized?.payhero_api_key, '[REDACTED]');
  assert.equal(sanitized?.service_role_key, '[REDACTED]');
  assert.equal(sanitized?.password, '[REDACTED]');
  assert.equal(sanitized?.commission_rate, 12);

  const diff = computeAuditDiff(
    { commission_rate: 10, currency: 'KES', updated_at: '2026-01-01' },
    { commission_rate: 15, currency: 'KES', updated_at: '2026-01-02' }
  );
  assert.deepEqual(diff.changedFields, ['commission_rate']);
  assert.deepEqual(diff.prevDiff, { commission_rate: 10 });
  assert.deepEqual(diff.nextDiff, { commission_rate: 15 });

  // 4. Coupon validation rules
  const now = Date.now();
  const futureIso = new Date(now + 3600_000).toISOString();
  const pastIso = new Date(now - 3600_000).toISOString();
  const couponDb = createMockSupabase({
    coupons: [
      {
        id: 'c-pct',
        code: 'ODA20',
        discount_type: 'percentage',
        discount_value: 20,
        max_discount_amount: 500,
        min_order_amount: 1000,
        usage_limit: 50,
        used_count: 5,
        per_user_limit: 1,
        target_segment: 'all',
        is_active: true,
        is_archived: false,
        starts_at: pastIso,
        expires_at: futureIso
      },
      {
        id: 'c-exp',
        code: 'EXPIRED10',
        discount_type: 'fixed',
        discount_value: 200,
        min_order_amount: 0,
        is_active: true,
        is_archived: false,
        starts_at: pastIso,
        expires_at: pastIso
      },
      {
        id: 'c-new',
        code: 'WELCOME150',
        discount_type: 'fixed',
        discount_value: 150,
        min_order_amount: 500,
        target_segment: 'new_buyers',
        is_active: true,
        is_archived: false,
        starts_at: pastIso,
        expires_at: futureIso
      }
    ],
    redemptionCount: 0,
    paidOrdersCount: 2
  });

  const pctOk = await validateCouponForOrder(couponDb, {
    code: 'oda20',
    subtotal: 4000,
    deliveryFee: 250,
    userId: 'buyer-1'
  });
  assert.equal(pctOk.valid, true);
  assert.equal(pctOk.discountAmount, 500, 'Percentage discount should respect max_discount_amount cap');

  const belowMin = await validateCouponForOrder(couponDb, {
    code: 'ODA20',
    subtotal: 800,
    deliveryFee: 0,
    userId: 'buyer-1'
  });
  assert.equal(belowMin.valid, false);
  assert.equal(belowMin.errorCode, 'COUPON_MIN_ORDER');

  const expiredRes = await validateCouponForOrder(couponDb, {
    code: 'EXPIRED10',
    subtotal: 2000,
    deliveryFee: 0
  });
  assert.equal(expiredRes.valid, false);
  assert.equal(expiredRes.errorCode, 'COUPON_EXPIRED');

  const segmentMismatch = await validateCouponForOrder(couponDb, {
    code: 'WELCOME150',
    subtotal: 2000,
    deliveryFee: 0,
    userId: 'returning-buyer-1'
  });
  assert.equal(segmentMismatch.valid, false);
  assert.equal(segmentMismatch.errorCode, 'COUPON_SEGMENT_MISMATCH');

  // 5. Flash Sale Server Pricing & Promo Stock Guard
  const checkoutDb = createMockSupabase({
    storeSettings: {
      delivery: { standard_fee: 0, express_fee: 300, pickup_fee: 0, free_delivery_threshold: 5000 },
      general: { default_commission_rate: 12 }
    },
    products: {
      'prod-flash': {
        id: 'prod-flash',
        name: 'Organic Honey 500g',
        price: 1200,
        sale_price: null,
        stock: 20,
        is_active: true,
        is_wholesale: false
      }
    },
    flashSales: [
      {
        id: 'fs-1',
        title: 'Weekend Flash',
        badge_text: 'FLASH',
        starts_at: pastIso,
        ends_at: futureIso,
        is_active: true
      }
    ],
    flashSaleItems: [
      {
        id: 'fsi-1',
        flash_sale_id: 'fs-1',
        product_id: 'prod-flash',
        original_price: 1200,
        flash_price: 800,
        promo_stock_limit: 5,
        promo_sold_count: 2,
        max_qty_per_order: 2,
        is_active: true,
        product: { id: 'prod-flash', name: 'Organic Honey 500g', stock: 20, is_active: true }
      }
    ],
    coupons: [
      {
        id: 'c-100',
        code: 'SAVE100',
        discount_type: 'fixed',
        discount_value: 100,
        min_order_amount: 500,
        target_segment: 'all',
        is_active: true,
        is_archived: false,
        starts_at: pastIso,
        expires_at: futureIso
      }
    ]
  });

  const validPricing = await resolveCartPricingWithPromotions(checkoutDb, {
    items: [{ product_id: 'prod-flash', quantity: 2 }],
    deliveryMethod: 'express',
    couponCode: 'SAVE100',
    userId: 'buyer-2'
  });
  assert.equal(validPricing.ok, true);
  assert.equal(validPricing.subtotal, 1600, 'Should charge flash_price (800 x 2 = 1600)');
  assert.equal(validPricing.deliveryFee, 300, 'Should apply dynamic express_fee from store_settings');
  assert.equal(validPricing.discountAmount, 100);
  assert.equal(validPricing.finalTotal, 1800, '1600 + 300 - 100 = 1800');
  assert.equal(validPricing.commissionRate, 12);

  const exceededMaxQty = await resolveCartPricingWithPromotions(checkoutDb, {
    items: [{ product_id: 'prod-flash', quantity: 3 }],
    deliveryMethod: 'standard',
    userId: 'buyer-2'
  });
  assert.equal(exceededMaxQty.ok, false);
  assert.equal(exceededMaxQty.errorCode, 'FLASH_MAX_QTY_EXCEEDED');

  // 6. Security scan: ensure zero secret keys or service role env reads exist in admin/storefront UI files
  const scanDirs = [
    path.resolve(process.cwd(), 'src/pages/admin'),
    path.resolve(process.cwd(), 'src/hooks'),
    path.resolve(process.cwd(), 'src/components/admin'),
    path.resolve(process.cwd(), 'src/pages/dashboard/AdminDiscountsPage.tsx'),
    path.resolve(process.cwd(), 'src/pages/CheckoutPage.tsx')
  ];
  const suspicious: string[] = [];
  const checkFile = (filePath: string) => {
    const content = fs.readFileSync(filePath, 'utf8');
    if (
      /SUPABASE_SERVICE_ROLE_KEY|RESEND_API_KEY|PAYHERO_API_PASSWORD|PAYHERO_API_USERNAME/.test(content)
    ) {
      suspicious.push(filePath);
    }
  };
  const walk = (target: string) => {
    const stat = fs.statSync(target);
    if (stat.isFile()) {
      checkFile(target);
      return;
    }
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      const full = path.join(target, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) checkFile(full);
    }
  };
  for (const target of scanDirs) walk(target);
  assert.deepEqual(suspicious, [], `Admin/Storefront UI must never reference backend secret env vars: ${suspicious.join(', ')}`);

  console.log('ALL ADMIN PANEL & PROMOTIONS ACTIVATION TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
