import { SupabaseClient } from '@supabase/supabase-js';

export interface ActiveFlashSaleItem {
  flash_sale_item_id: string;
  flash_sale_id: string;
  flash_sale_title: string;
  badge_text: string;
  starts_at: string;
  ends_at: string;
  product_id: string;
  original_price: number;
  flash_price: number;
  discount_percent: number;
  promo_stock_limit: number;
  promo_sold_count: number;
  remaining_promo_stock: number;
  max_qty_per_order: number;
  product?: any;
}

export interface DeliverySettingsConfig {
  standard_fee: number;
  express_fee: number;
  pickup_fee: number;
  free_delivery_threshold: number;
  enable_standard: boolean;
  enable_express: boolean;
  enable_pickup: boolean;
  estimated_standard_hours: string;
  estimated_express_hours: string;
}

export const DEFAULT_DELIVERY_SETTINGS: DeliverySettingsConfig = {
  standard_fee: 0,
  express_fee: 250,
  pickup_fee: 0,
  free_delivery_threshold: 5000,
  enable_standard: true,
  enable_express: true,
  enable_pickup: true,
  estimated_standard_hours: '24-48 hours',
  estimated_express_hours: '2-4 hours'
};

export async function getDeliverySettings(supabase: SupabaseClient): Promise<DeliverySettingsConfig> {
  try {
    const { data, error } = await supabase
      .from('store_settings')
      .select('config')
      .eq('section', 'delivery')
      .maybeSingle();

    if (!error && data?.config) {
      return {
        ...DEFAULT_DELIVERY_SETTINGS,
        ...data.config,
        standard_fee: Number(data.config.standard_fee ?? DEFAULT_DELIVERY_SETTINGS.standard_fee),
        express_fee: Number(data.config.express_fee ?? DEFAULT_DELIVERY_SETTINGS.express_fee),
        pickup_fee: Number(data.config.pickup_fee ?? DEFAULT_DELIVERY_SETTINGS.pickup_fee),
        free_delivery_threshold: Number(data.config.free_delivery_threshold ?? DEFAULT_DELIVERY_SETTINGS.free_delivery_threshold)
      };
    }
  } catch {
    // Fallback to defaults cleanly
  }
  return DEFAULT_DELIVERY_SETTINGS;
}

export async function getCommissionRate(supabase: SupabaseClient): Promise<number> {
  try {
    const { data, error } = await supabase
      .from('store_settings')
      .select('config')
      .eq('section', 'general')
      .maybeSingle();
    if (!error && data?.config && data.config.default_commission_rate !== undefined) {
      const rate = Number(data.config.default_commission_rate);
      if (Number.isFinite(rate) && rate >= 0 && rate <= 100) return rate;
    }
  } catch {
    // Fallback cleanly
  }
  return 8.5;
}

export async function getActiveFlashSalesMap(
  supabase: SupabaseClient
): Promise<{
  sales: any[];
  upcomingSales: any[];
  nextTransitionAt: string | null;
  itemsByProductId: Map<string, ActiveFlashSaleItem>;
  items: ActiveFlashSaleItem[];
}> {
  const itemsByProductId = new Map<string, ActiveFlashSaleItem>();
  const items: ActiveFlashSaleItem[] = [];

  try {
    let candidateSales: any[] | null = null;
    const { data: joinedSales, error: salesErr } = await supabase
      .from('flash_sales')
      .select(`
        *,
        items:flash_sale_items(
          *,
          product:products(*)
        )
      `)
      .eq('is_active', true);

    if (!salesErr && Array.isArray(joinedSales)) {
      candidateSales = joinedSales;
    } else {
      if (salesErr) {
        console.warn('[promotionsService] Nested flash_sales query failed, falling back:', salesErr.message);
      }
      const { data: plainSales, error: plainErr } = await supabase
        .from('flash_sales')
        .select('*')
        .eq('is_active', true);

      if (plainErr || !Array.isArray(plainSales) || plainSales.length === 0) {
        return { sales: [], upcomingSales: [], nextTransitionAt: null, itemsByProductId, items };
      }

      const saleIds = plainSales.map((s: any) => s.id).filter(Boolean);
      const { data: plainItems } = await supabase
        .from('flash_sale_items')
        .select('*')
        .in('flash_sale_id', saleIds);

      const prodIds = Array.from(new Set((plainItems || []).map((it: any) => it.product_id).filter(Boolean)));
      const { data: plainProds } = prodIds.length > 0
        ? await supabase.from('products').select('*').in('id', prodIds)
        : { data: [] as any[] };

      const prodMap = new Map<string, any>();
      for (const p of plainProds || []) {
        prodMap.set(p.id, p);
      }

      const itemsBySale = new Map<string, any[]>();
      for (const it of plainItems || []) {
        const list = itemsBySale.get(it.flash_sale_id) || [];
        list.push({ ...it, product: prodMap.get(it.product_id) || null });
        itemsBySale.set(it.flash_sale_id, list);
      }

      candidateSales = plainSales.map((s: any) => ({
        ...s,
        items: itemsBySale.get(s.id) || [],
      }));
    }

    const nowMs = Date.now();
    let earliestTransitionMs: number | null = null;
    const considerTransition = (ms: number) => {
      if (Number.isFinite(ms) && ms > nowMs) {
        if (earliestTransitionMs === null || ms < earliestTransitionMs) {
          earliestTransitionMs = ms;
        }
      }
    };

    const upcomingSales: any[] = [];
    const activeSales = candidateSales
      .filter((sale: any) => {
        const startRaw = sale.starts_at || sale.start_time;
        const endRaw = sale.ends_at || sale.end_time;
        if (!startRaw || !endRaw) return false;
        const startMs = new Date(startRaw).getTime();
        const endMs = new Date(endRaw).getTime();
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= nowMs) return false;
        if (startMs > nowMs) {
          considerTransition(startMs);
          upcomingSales.push({
            id: sale.id,
            title: sale.title,
            badge_text: sale.badge_text || 'FLASH SALE',
            starts_at: startRaw,
            ends_at: endRaw,
          });
          return false;
        }
        considerTransition(endMs);
        return true;
      })
      .sort((a: any, b: any) => {
        const endA = new Date(a.ends_at || a.end_time).getTime();
        const endB = new Date(b.ends_at || b.end_time).getTime();
        return endA - endB;
      });

    upcomingSales.sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());

    for (const sale of activeSales) {
      const saleStartsAt = sale.starts_at || sale.start_time;
      const saleEndsAt = sale.ends_at || sale.end_time;
      const saleItems = Array.isArray(sale.items) ? sale.items : [];
      for (const row of saleItems) {
        if (row.is_active === false) continue;
        const prodObj: any = Array.isArray(row.product) ? row.product[0] : row.product;
        if (prodObj && prodObj.is_active === false) continue;

        const orig = Number(row.original_price || prodObj?.price || 0);
        const flashPrice = Number(row.flash_price ?? row.discount_price ?? 0);
        const limit = Number(row.promo_stock_limit ?? row.quantity_limit ?? 0);
        const sold = Number(row.promo_sold_count ?? row.sold_quantity ?? 0);
        const remainingPromo = Math.max(0, limit - sold);
        const productStock = prodObj?.stock != null ? Number(prodObj.stock) : remainingPromo;
        const effectiveRemaining = Math.min(remainingPromo, Math.max(0, productStock));

        if (orig <= 0 || flashPrice >= orig) continue;

        const mapped: ActiveFlashSaleItem = {
          flash_sale_item_id: row.id,
          flash_sale_id: sale.id,
          flash_sale_title: sale.title,
          badge_text: sale.badge_text || 'FLASH SALE',
          starts_at: saleStartsAt,
          ends_at: saleEndsAt,
          product_id: row.product_id,
          original_price: orig,
          flash_price: flashPrice,
          discount_percent: Math.round(((orig - flashPrice) / orig) * 100),
          promo_stock_limit: limit,
          promo_sold_count: sold,
          remaining_promo_stock: effectiveRemaining,
          max_qty_per_order: Number(row.max_qty_per_order || 5),
          product: prodObj || null
        };

        items.push(mapped);
        // Keep the lowest flash price (or earliest expiring active item) per product
        const existing = itemsByProductId.get(row.product_id);
        if (!existing || (mapped.remaining_promo_stock > 0 && (existing.remaining_promo_stock <= 0 || mapped.flash_price < existing.flash_price))) {
          itemsByProductId.set(row.product_id, mapped);
        }
      }
    }

    return {
      sales: activeSales,
      upcomingSales,
      nextTransitionAt: earliestTransitionMs !== null ? new Date(earliestTransitionMs).toISOString() : null,
      itemsByProductId,
      items
    };
  } catch {
    return { sales: [], upcomingSales: [], nextTransitionAt: null, itemsByProductId, items };
  }
}

export interface CouponValidationResult {
  valid: boolean;
  error?: string;
  errorCode?: string;
  coupon?: any;
  discountAmount: number;
  freeShipping: boolean;
}

export async function validateCouponForOrder(
  supabase: SupabaseClient,
  params: {
    code: string;
    subtotal: number;
    deliveryFee: number;
    userId?: string | null;
    hasWholesaleItems?: boolean;
  }
): Promise<CouponValidationResult> {
  const cleanCode = String(params.code || '').trim().toUpperCase();
  if (!cleanCode) {
    return { valid: false, error: 'Please enter a coupon code.', errorCode: 'COUPON_EMPTY', discountAmount: 0, freeShipping: false };
  }

  try {
    const { data: coupon, error } = await supabase
      .from('discount_coupons')
      .select('*')
      .ilike('code', cleanCode)
      .eq('is_archived', false)
      .maybeSingle();

    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') {
        return { valid: false, error: 'Coupons are not enabled yet.', errorCode: 'COUPONS_UNAVAILABLE', discountAmount: 0, freeShipping: false };
      }
      throw error;
    }

    if (!coupon) {
      return { valid: false, error: `Coupon code "${cleanCode}" is not valid.`, errorCode: 'COUPON_INVALID', discountAmount: 0, freeShipping: false };
    }

    if (!coupon.is_active) {
      return { valid: false, error: `Coupon "${cleanCode}" is currently inactive.`, errorCode: 'COUPON_INACTIVE', discountAmount: 0, freeShipping: false };
    }

    const nowMs = Date.now();
    if (coupon.starts_at && new Date(coupon.starts_at).getTime() > nowMs) {
      return { valid: false, error: `Coupon "${cleanCode}" is not active yet.`, errorCode: 'COUPON_NOT_STARTED', discountAmount: 0, freeShipping: false };
    }

    if (coupon.expires_at && new Date(coupon.expires_at).getTime() < nowMs) {
      return { valid: false, error: `Coupon "${cleanCode}" has expired.`, errorCode: 'COUPON_EXPIRED', discountAmount: 0, freeShipping: false };
    }

    if (coupon.usage_limit !== null && coupon.usage_limit !== undefined && Number(coupon.used_count || 0) >= Number(coupon.usage_limit)) {
      return { valid: false, error: `Coupon "${cleanCode}" has reached its redemption limit.`, errorCode: 'COUPON_LIMIT_REACHED', discountAmount: 0, freeShipping: false };
    }

    const minOrder = Number(coupon.min_order_amount || 0);
    if (params.subtotal < minOrder) {
      return {
        valid: false,
        error: `Minimum order of KSh ${minOrder.toLocaleString()} required for coupon "${cleanCode}".`,
        errorCode: 'COUPON_MIN_ORDER',
        discountAmount: 0,
        freeShipping: false
      };
    }

    // Check per-user redemption limit & buyer segment targeting
    if (params.userId) {
      if (coupon.per_user_limit !== null && coupon.per_user_limit !== undefined) {
        const { count: userRedemptions } = await supabase
          .from('coupon_redemptions')
          .select('id', { count: 'exact', head: true })
          .eq('coupon_id', coupon.id)
          .eq('user_id', params.userId);

        if ((userRedemptions || 0) >= Number(coupon.per_user_limit)) {
          return {
            valid: false,
            error: `You have already used coupon "${cleanCode}" the maximum number of times.`,
            errorCode: 'COUPON_USER_LIMIT',
            discountAmount: 0,
            freeShipping: false
          };
        }
      }

      if (coupon.target_segment === 'new_buyers' || coupon.target_segment === 'returning_buyers') {
        const { count: paidOrdersCount } = await supabase
          .from('orders')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', params.userId)
          .eq('payment_status', 'success');

        if (coupon.target_segment === 'new_buyers' && (paidOrdersCount || 0) > 0) {
          return {
            valid: false,
            error: `Coupon "${cleanCode}" is reserved for first-time buyers.`,
            errorCode: 'COUPON_SEGMENT_MISMATCH',
            discountAmount: 0,
            freeShipping: false
          };
        }
        if (coupon.target_segment === 'returning_buyers' && (paidOrdersCount || 0) === 0) {
          return {
            valid: false,
            error: `Coupon "${cleanCode}" is for returning customers.`,
            errorCode: 'COUPON_SEGMENT_MISMATCH',
            discountAmount: 0,
            freeShipping: false
          };
        }
      }
    }

    if (coupon.target_segment === 'wholesale' && !params.hasWholesaleItems) {
      return {
        valid: false,
        error: `Coupon "${cleanCode}" applies only to wholesale orders.`,
        errorCode: 'COUPON_SEGMENT_MISMATCH',
        discountAmount: 0,
        freeShipping: false
      };
    }

    let discountAmount = 0;
    let freeShipping = false;

    if (coupon.discount_type === 'percentage') {
      discountAmount = Math.round((params.subtotal * Number(coupon.discount_value || 0)) / 100);
      if (coupon.max_discount_amount !== null && coupon.max_discount_amount !== undefined) {
        discountAmount = Math.min(discountAmount, Number(coupon.max_discount_amount));
      }
      discountAmount = Math.min(discountAmount, params.subtotal);
    } else if (coupon.discount_type === 'fixed') {
      discountAmount = Math.min(Number(coupon.discount_value || 0), params.subtotal);
    } else if (coupon.discount_type === 'free_shipping') {
      freeShipping = true;
      discountAmount = Math.max(0, Number(params.deliveryFee || 0));
    }

    return {
      valid: true,
      coupon,
      discountAmount: Math.max(0, Math.round(discountAmount * 100) / 100),
      freeShipping
    };
  } catch (err: any) {
    return {
      valid: false,
      error: 'Unable to verify coupon right now.',
      errorCode: 'COUPON_CHECK_ERROR',
      discountAmount: 0,
      freeShipping: false
    };
  }
}

export async function resolveCartPricingWithPromotions(
  supabase: SupabaseClient,
  params: {
    items: Array<{ product_id: string; quantity: number }>;
    deliveryMethod: 'standard' | 'express' | 'pickup';
    couponCode?: string | null;
    userId?: string | null;
  }
): Promise<{
  ok: boolean;
  error?: string;
  errorCode?: string;
  orderItems: any[];
  subtotal: number;
  deliveryFee: number;
  discountAmount: number;
  finalTotal: number;
  appliedCoupon: any | null;
  commissionRate: number;
  commissionAmount: number;
  appliedFlashSaleIds: string[];
}> {
  const [{ itemsByProductId }, deliveryCfg, commissionRate] = await Promise.all([
    getActiveFlashSalesMap(supabase),
    getDeliverySettings(supabase),
    getCommissionRate(supabase)
  ]);

  let subtotal = 0;
  let hasWholesaleItems = false;
  const orderItems: any[] = [];
  const appliedFlashSaleIds = new Set<string>();

  for (const reqItem of params.items) {
    const qty = Math.max(1, Math.floor(Number(reqItem.quantity || 1)));
    const { data: product, error: productErr } = await supabase
      .from('products')
      .select('id, name, price, sale_price, wholesale_price, is_wholesale, wholesale_min_qty, stock, image_url, is_active')
      .eq('id', reqItem.product_id)
      .single();

    if (productErr || !product || product.is_active === false) {
      return {
        ok: false,
        error: 'One of the selected products is no longer available.',
        errorCode: 'PRODUCT_UNAVAILABLE',
        orderItems: [],
        subtotal: 0,
        deliveryFee: 0,
        discountAmount: 0,
        finalTotal: 0,
        appliedCoupon: null,
        commissionRate,
        commissionAmount: 0,
        appliedFlashSaleIds: []
      };
    }

    if (Number(product.stock || 0) < qty) {
      return {
        ok: false,
        error: `Only ${Math.max(0, Number(product.stock || 0))} unit(s) of ${product.name || 'this item'} remain in stock.`,
        errorCode: 'INSUFFICIENT_STOCK',
        orderItems: [],
        subtotal: 0,
        deliveryFee: 0,
        discountAmount: 0,
        finalTotal: 0,
        appliedCoupon: null,
        commissionRate,
        commissionAmount: 0,
        appliedFlashSaleIds: []
      };
    }

    let unitPrice = Number(product.sale_price || product.price || 0);
    const originalUnitPrice = Number(product.price || unitPrice);

    if (product.is_wholesale && qty >= (product.wholesale_min_qty || 1)) {
      unitPrice = Number(product.wholesale_price || unitPrice);
      hasWholesaleItems = true;
    }

    // Apply active flash sale strictly from server state
    let flashSaleId: string | null = null;
    let flashSaleItemId: string | null = null;
    const flashDeal = itemsByProductId.get(product.id);

    if (flashDeal && flashDeal.remaining_promo_stock > 0) {
      if (qty > flashDeal.remaining_promo_stock) {
        return {
          ok: false,
          error: `Only ${flashDeal.remaining_promo_stock} unit(s) of ${product.name} remain at the flash sale price.`,
          errorCode: 'FLASH_STOCK_EXCEEDED',
          orderItems: [],
          subtotal: 0,
          deliveryFee: 0,
          discountAmount: 0,
          finalTotal: 0,
          appliedCoupon: null,
          commissionRate,
          commissionAmount: 0,
          appliedFlashSaleIds: []
        };
      }
      if (qty > flashDeal.max_qty_per_order) {
        return {
          ok: false,
          error: `Flash sale limit for ${product.name} is ${flashDeal.max_qty_per_order} unit(s) per order.`,
          errorCode: 'FLASH_MAX_QTY_EXCEEDED',
          orderItems: [],
          subtotal: 0,
          deliveryFee: 0,
          discountAmount: 0,
          finalTotal: 0,
          appliedCoupon: null,
          commissionRate,
          commissionAmount: 0,
          appliedFlashSaleIds: []
        };
      }

      if (flashDeal.flash_price < unitPrice) {
        unitPrice = flashDeal.flash_price;
        flashSaleId = flashDeal.flash_sale_id;
        flashSaleItemId = flashDeal.flash_sale_item_id;
        appliedFlashSaleIds.add(flashDeal.flash_sale_id);
      }
    }

    const lineSubtotal = Math.round(unitPrice * qty * 100) / 100;
    subtotal += lineSubtotal;

    orderItems.push({
      product_id: product.id,
      product_name: product.name || 'Unknown Product',
      product_image: product.image_url || '',
      quantity: qty,
      unit_price: unitPrice,
      original_unit_price: originalUnitPrice,
      flash_sale_id: flashSaleId,
      flash_sale_item_id: flashSaleItemId,
      subtotal: lineSubtotal,
      total_price: lineSubtotal
    });
  }

  let baseDeliveryFee =
    params.deliveryMethod === 'express'
      ? deliveryCfg.express_fee
      : params.deliveryMethod === 'pickup'
      ? deliveryCfg.pickup_fee
      : deliveryCfg.standard_fee;

  if (
    params.deliveryMethod === 'standard' &&
    deliveryCfg.free_delivery_threshold > 0 &&
    subtotal >= deliveryCfg.free_delivery_threshold
  ) {
    baseDeliveryFee = 0;
  }

  let discountAmount = 0;
  let deliveryFee = baseDeliveryFee;
  let appliedCoupon: any = null;

  if (params.couponCode && String(params.couponCode).trim()) {
    const couponCheck = await validateCouponForOrder(supabase, {
      code: String(params.couponCode).trim(),
      subtotal,
      deliveryFee: baseDeliveryFee,
      userId: params.userId,
      hasWholesaleItems
    });

    if (!couponCheck.valid) {
      return {
        ok: false,
        error: couponCheck.error || 'Coupon code is not valid.',
        errorCode: couponCheck.errorCode || 'COUPON_INVALID',
        orderItems: [],
        subtotal: 0,
        deliveryFee: 0,
        discountAmount: 0,
        finalTotal: 0,
        appliedCoupon: null,
        commissionRate,
        commissionAmount: 0,
        appliedFlashSaleIds: []
      };
    }

    appliedCoupon = couponCheck.coupon;
    if (couponCheck.freeShipping) {
      deliveryFee = 0;
      discountAmount = 0;
    } else {
      discountAmount = couponCheck.discountAmount;
    }
  }

  const finalTotal = Math.max(1, Math.round((subtotal + deliveryFee - discountAmount) * 100) / 100);
  const commissionAmount = Math.round(((subtotal - discountAmount) * (commissionRate / 100)) * 100) / 100;

  return {
    ok: true,
    orderItems,
    subtotal: Math.round(subtotal * 100) / 100,
    deliveryFee: Math.round(deliveryFee * 100) / 100,
    discountAmount: Math.round(discountAmount * 100) / 100,
    finalTotal,
    appliedCoupon,
    commissionRate,
    commissionAmount: Math.max(0, commissionAmount),
    appliedFlashSaleIds: Array.from(appliedFlashSaleIds)
  };
}

export async function commitOrderPromotionsOnPaidPayment(
  supabase: SupabaseClient,
  order: any,
  items: any[]
): Promise<void> {
  if (!order?.id) return;

  // 1. Atomically consume Flash Sale promo stock per item
  if (Array.isArray(items)) {
    for (const item of items) {
      if (!item.flash_sale_item_id) continue;
      const qty = Math.max(1, Number(item.quantity || 1));
      try {
        const { error: rpcErr } = await supabase.rpc('consume_flash_sale_promo_stock', {
          p_flash_sale_item_id: item.flash_sale_item_id,
          p_qty: qty
        });

        if (rpcErr) {
          // Fallback non-RPC safe conditional update
          const { data: fsi } = await supabase
            .from('flash_sale_items')
            .select('id, promo_sold_count, promo_stock_limit')
            .eq('id', item.flash_sale_item_id)
            .maybeSingle();

          if (fsi && Number(fsi.promo_sold_count || 0) + qty <= Number(fsi.promo_stock_limit || 0)) {
            await supabase
              .from('flash_sale_items')
              .update({
                promo_sold_count: Number(fsi.promo_sold_count || 0) + qty,
                updated_at: new Date().toISOString()
              })
              .eq('id', fsi.id)
              .eq('promo_sold_count', fsi.promo_sold_count);
          }
        }
      } catch {
        // Non-fatal so verified payment never breaks
      }
    }
  }

  // 2. Idempotently record Coupon redemption & Campaign conversion attribution
  try {
    let parsedNotes: any = {};
    try {
      parsedNotes = typeof order.notes === 'string' ? JSON.parse(order.notes) : (order.notes || {});
    } catch {
      parsedNotes = {};
    }

    const couponId = order.coupon_id || parsedNotes?.couponId || null;
    const discountAmt = Number(order.discount_amount ?? parsedNotes?.discountAmount ?? 0);
    const orderTotal = Number(order.total || 0);

    if (couponId) {
      const { error: redErr } = await supabase.from('coupon_redemptions').insert({
        coupon_id: couponId,
        order_id: order.id,
        user_id: order.user_id || null,
        discount_amount: discountAmt,
        order_total: orderTotal
      });

      // Only increment aggregates on first insertion (uq_coupon_redemption_order prevents double count)
      if (!redErr) {
        const { data: couponRow } = await supabase
          .from('discount_coupons')
          .select('id, used_count, total_discount_given, total_attributed_revenue, campaign_id')
          .eq('id', couponId)
          .maybeSingle();

        if (couponRow) {
          await supabase
            .from('discount_coupons')
            .update({
              used_count: Number(couponRow.used_count || 0) + 1,
              total_discount_given: Number(couponRow.total_discount_given || 0) + discountAmt,
              total_attributed_revenue: Number(couponRow.total_attributed_revenue || 0) + orderTotal,
              updated_at: new Date().toISOString()
            })
            .eq('id', couponRow.id);

          if (couponRow.campaign_id) {
            const { data: camp } = await supabase
              .from('marketing_campaigns')
              .select('id, conversions_count, attributed_revenue')
              .eq('id', couponRow.campaign_id)
              .maybeSingle();

            if (camp) {
              await supabase
                .from('marketing_campaigns')
                .update({
                  conversions_count: Number(camp.conversions_count || 0) + 1,
                  attributed_revenue: Number(camp.attributed_revenue || 0) + orderTotal,
                  updated_at: new Date().toISOString()
                })
                .eq('id', camp.id);
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal
  }
}
