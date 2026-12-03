import { Router } from "express";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import crypto from "crypto";
import {
  processAuthoritativePaymentVerification,
  logPaymentEvent
} from "./paymentVerificationService.js";
import {
  initiatePayHeroPayment,
  queryPayHeroTransactionStatus,
  isMissingPaymentTableError,
  insertPaymentAuditLog,
  FetchLike
} from "./payheroService.js";
import { normalizeKenyanPhone } from "../src/lib/kenyanPhone.js";
import {
  sendOrderConfirmationEmailForOrder,
  sendOrderStatusEmailForOrder,
  sendPendingOrderPaymentReminder,
  getOrderPaymentRemindersForOrder,
  getOrderPaymentReminderSummaries
} from "../emailService.js";

const router = Router();

function getSupabaseAdminClient(): SupabaseClient | null {
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim().replace(/^["']|["']$/g, "");
  const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim().replace(/^["']|["']$/g, "");
  if (!supabaseUrl || !supabaseServiceKey) return null;
  return createClient(supabaseUrl, supabaseServiceKey);
}

function safeParseJson(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === "object") return { ...raw };
  if (typeof raw === "string" && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return {};
}

export async function initiatePayHeroForOrder(params: {
  orderId: string;
  userId: string;
  phoneNumber?: string;
  shippingDetails?: any;
  contactDetails?: any;
  forceNewPrompt?: boolean;
  supabaseClient?: SupabaseClient;
  fetchImpl?: FetchLike;
}): Promise<{
  ok: boolean;
  statusCode: number;
  body: Record<string, any>;
}> {
  const supabase = params.supabaseClient || getSupabaseAdminClient();
  if (!supabase) {
    return {
      ok: false,
      statusCode: 500,
      body: { success: false, error: "Database configuration missing" }
    };
  }

  const { data: order, error: orderErr } = await supabase
    .from("orders")
    .select("*")
    .eq("id", params.orderId)
    .eq("user_id", params.userId)
    .maybeSingle();

  if (orderErr || !order) {
    return {
      ok: false,
      statusCode: 404,
      body: { success: false, error: "Order not found" }
    };
  }

  if (order.payment_status === "success") {
    return {
      ok: true,
      statusCode: 200,
      body: {
        success: true,
        alreadyPaid: true,
        orderId: order.id,
        orderNumber: order.order_number,
        paymentReference: order.payment_reference,
        payheroReference: order.payhero_reference,
        mpesaReceiptNumber: order.mpesa_receipt_number,
        amount: Number(order.total),
        message: "This order has already been confirmed as paid."
      }
    };
  }

  if (String(order.status || "").toLowerCase() === "cancelled") {
    return {
      ok: false,
      statusCode: 400,
      body: { success: false, error: "Cannot complete payment for a cancelled order." }
    };
  }

  const parsedNotes = safeParseJson(order.notes);
  const rawPhone =
    params.phoneNumber ||
    params.contactDetails?.userPhone ||
    params.shippingDetails?.recipientPhone ||
    parsedNotes?.contactDetails?.userPhone ||
    parsedNotes?.shippingDetails?.recipientPhone ||
    order.payment_phone ||
    "";

  const phoneCheck = normalizeKenyanPhone(rawPhone);
  if (!phoneCheck.valid) {
    return {
      ok: false,
      statusCode: 400,
      body: {
        success: false,
        errorCode: "INVALID_PHONE",
        error: phoneCheck.error || "Enter a valid Kenyan M-Pesa phone number (e.g. 0712345678)."
      }
    };
  }

  // Reconcile any active/uncertain payment attempt before sending another STK Push
  try {
    const { data: latestTx, error: txFetchErr } = await supabase
      .from("payment_transactions")
      .select("*")
      .eq("order_id", order.id)
      .in("payment_status", ["pending", "processing", "successful"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!txFetchErr && latestTx) {
      if (latestTx.payment_status === "successful") {
        const reconciled = await processAuthoritativePaymentVerification({
          orderId: order.id,
          reference: latestTx.external_reference,
          payheroReference: latestTx.payhero_reference,
          source: "inline_checkout",
          authenticatedUserId: params.userId,
          supabaseClient: supabase,
          fetchImpl: params.fetchImpl
        });
        if (reconciled.success) {
          return {
            ok: true,
            statusCode: 200,
            body: {
              success: true,
              alreadyPaid: true,
              orderId: order.id,
              orderNumber: order.order_number,
              paymentReference: reconciled.externalReference || latestTx.external_reference,
              payheroReference: reconciled.payheroReference || latestTx.payhero_reference,
              mpesaReceiptNumber: reconciled.mpesaReceiptNumber,
              amount: Number(order.total),
              verificationResult: reconciled,
              message: "This order has already been confirmed as paid."
            }
          };
        }
      }

      const refToCheck = latestTx.payhero_reference;
      if (refToCheck && (latestTx.payment_status === "pending" || latestTx.payment_status === "processing")) {
        const statusCheck = await queryPayHeroTransactionStatus(refToCheck, params.fetchImpl);
        if (statusCheck.outcome === "successful") {
          const reconciled = await processAuthoritativePaymentVerification({
            orderId: order.id,
            reference: latestTx.external_reference,
            payheroReference: latestTx.payhero_reference,
            source: "inline_checkout",
            authenticatedUserId: params.userId,
            supabaseClient: supabase,
            fetchImpl: params.fetchImpl
          });
          if (reconciled.success) {
            return {
              ok: true,
              statusCode: 200,
              body: {
                success: true,
                alreadyPaid: true,
                orderId: order.id,
                orderNumber: order.order_number,
                paymentReference: reconciled.externalReference || latestTx.external_reference,
                payheroReference: reconciled.payheroReference || latestTx.payhero_reference,
                mpesaReceiptNumber: reconciled.mpesaReceiptNumber,
                amount: Number(order.total),
                verificationResult: reconciled,
                message: "Your previous M-Pesa payment was confirmed!"
              }
            };
          }
        } else if (statusCheck.outcome === "cancelled" || statusCheck.outcome === "failed") {
          await supabase
            .from("payment_transactions")
            .update({
              payment_status: statusCheck.outcome,
              result_code: statusCheck.resultCode || null,
              result_description: statusCheck.resultDescription || statusCheck.message,
              raw_status_response: statusCheck.rawResponse || null,
              updated_at: new Date().toISOString()
            })
            .eq("id", latestTx.id)
            .neq("payment_status", "successful");
        } else if (!params.forceNewPrompt) {
          const ageMs = Date.now() - new Date(latestTx.created_at || Date.now()).getTime();
          if (ageMs < 90000) {
            return {
              ok: true,
              statusCode: 200,
              body: {
                success: true,
                inProgress: true,
                orderId: order.id,
                orderNumber: order.order_number,
                paymentReference: latestTx.external_reference,
                payheroReference: latestTx.payhero_reference,
                checkoutRequestId: latestTx.checkout_request_id,
                phoneNumber: latestTx.phone_number || phoneCheck.normalized,
                amount: Number(order.total),
                status: "processing",
                message: "An M-Pesa STK Push is already active on your phone. Please enter your PIN or wait before starting another prompt."
              }
            };
          }
        }
      }
    }
  } catch {
    // Non-fatal if payment_transactions table is not yet created
  }

  // Strictly compute amount from authoritative database order record
  const dbAmountKes = Math.round(Number(order.total || 0) * 100) / 100;
  if (!Number.isFinite(dbAmountKes) || dbAmountKes <= 0) {
    return {
      ok: false,
      statusCode: 400,
      body: { success: false, error: "Invalid order total for payment initiation." }
    };
  }

  const compactOrderId = String(order.id).replace(/-/g, "").slice(0, 12);
  const externalReference = `ord_${compactOrderId}_${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  const customerName = String(
    params.contactDetails?.fullName ||
      params.shippingDetails?.recipientName ||
      parsedNotes?.contactDetails?.fullName ||
      parsedNotes?.shippingDetails?.recipientName ||
      "ODA Market Customer"
  ).trim();

  const initResult = await initiatePayHeroPayment(
    {
      amount: dbAmountKes,
      phoneNumber: phoneCheck.normalized,
      externalReference,
      customerName
    },
    params.fetchImpl
  );

  await insertPaymentAuditLog(supabase, {
    orderId: order.id,
    paymentReference: externalReference,
    payheroReference: initResult.payheroReference || null,
    eventType: initResult.success ? "payhero_stk_queued" : "payhero_stk_failed",
    status: initResult.success ? "processing" : initResult.errorCode || "failed",
    amountKes: dbAmountKes,
    source: "inline_checkout",
    rawPayload: initResult.rawResponse || {
      httpStatus: initResult.httpStatus,
      gatewayError: initResult.gatewayError,
      error: initResult.message
    }
  });

  if (!initResult.success) {
    try {
      await supabase.from("payment_transactions").insert({
        order_id: order.id,
        user_id: params.userId,
        payment_provider: "payhero",
        external_reference: externalReference,
        amount: dbAmountKes,
        currency: "KES",
        phone_number: phoneCheck.normalized,
        customer_name: customerName,
        payment_status: "failed",
        result_code: initResult.httpStatus ? String(initResult.httpStatus) : null,
        result_description: initResult.gatewayError || initResult.message,
        raw_initiation_response: initResult.rawResponse || null
      });
    } catch {
      // Non-fatal if migration hasn't run yet
    }

    logPaymentEvent("error", "PAYHERO_STK_INITIATION_FAILED", {
      orderId: order.id,
      externalReference,
      errorCode: initResult.errorCode,
      httpStatus: initResult.httpStatus,
      gatewayError: initResult.gatewayError,
      message: initResult.message
    });

    return {
      ok: false,
      statusCode: initResult.retryable ? 503 : 400,
      body: {
        success: false,
        errorCode: initResult.errorCode,
        error: initResult.message,
        retryable: Boolean(initResult.retryable),
        orderId: order.id
      }
    };
  }

  // Record initiated payment_transactions row
  try {
    const { error: txInsErr } = await supabase.from("payment_transactions").insert({
      order_id: order.id,
      user_id: params.userId,
      payment_provider: "payhero",
      external_reference: externalReference,
      payhero_reference: initResult.payheroReference || null,
      checkout_request_id: initResult.checkoutRequestId || null,
      amount: dbAmountKes,
      currency: "KES",
      phone_number: phoneCheck.normalized,
      customer_name: customerName,
      payment_status: "processing",
      raw_initiation_response: initResult.rawResponse || null
    });
    if (txInsErr && !isMissingPaymentTableError(txInsErr)) {
      logPaymentEvent("warn", "PAYMENT_TX_INSERT_WARN", {
        orderId: order.id,
        error: txInsErr.message
      });
    }
  } catch {
    // Non-fatal if table not yet migrated
  }

  // Update order with active reference & PayHero tracking fields
  let pastRefs: string[] = Array.isArray(parsedNotes?.payment_references)
    ? [...parsedNotes.payment_references]
    : [];
  if (order.payment_reference && !pastRefs.includes(order.payment_reference)) {
    pastRefs.push(order.payment_reference);
  }
  if (!pastRefs.includes(externalReference)) {
    pastRefs.push(externalReference);
  }

  if (params.shippingDetails && typeof params.shippingDetails === "object") {
    parsedNotes.shippingDetails = params.shippingDetails;
  }
  if (params.contactDetails && typeof params.contactDetails === "object") {
    parsedNotes.contactDetails = params.contactDetails;
  }
  parsedNotes.paymentMethod = "M-Pesa (PayHero)";
  parsedNotes.payment_provider = "payhero";
  parsedNotes.payment_reference = externalReference;
  parsedNotes.payment_references = pastRefs;
  if (initResult.payheroReference) parsedNotes.payhero_reference = initResult.payheroReference;
  if (initResult.checkoutRequestId) parsedNotes.checkout_request_id = initResult.checkoutRequestId;
  parsedNotes.payment_phone = phoneCheck.normalized;

  const primaryOrderUpdate = {
    payment_status: "processing",
    payment_provider: "payhero",
    payment_reference: externalReference,
    payhero_reference: initResult.payheroReference || null,
    checkout_request_id: initResult.checkoutRequestId || null,
    payment_phone: phoneCheck.normalized,
    notes: JSON.stringify(parsedNotes),
    updated_at: new Date().toISOString()
  };

  const fallbackOrderUpdate = {
    payment_status: "processing",
    payment_reference: externalReference,
    notes: JSON.stringify(parsedNotes),
    updated_at: new Date().toISOString()
  };

  const { error: ordUpdErr } = await supabase
    .from("orders")
    .update(primaryOrderUpdate)
    .eq("id", order.id)
    .neq("payment_status", "success");

  if (ordUpdErr && isMissingPaymentTableError(ordUpdErr)) {
    await supabase
      .from("orders")
      .update(fallbackOrderUpdate)
      .eq("id", order.id)
      .neq("payment_status", "success");
  }

  logPaymentEvent("info", "PAYHERO_STK_INITIATED", {
    orderId: order.id,
    externalReference,
    payheroReference: initResult.payheroReference,
    checkoutRequestId: initResult.checkoutRequestId,
    amountKes: dbAmountKes
  });

  return {
    ok: true,
    statusCode: 200,
    body: {
      success: true,
      orderId: order.id,
      orderNumber: order.order_number,
      paymentReference: externalReference,
      payheroReference: initResult.payheroReference || null,
      checkoutRequestId: initResult.checkoutRequestId || null,
      phoneNumber: phoneCheck.normalized,
      amount: dbAmountKes,
      status: "processing",
      message: initResult.message
    }
  };
}

/**
 * POST /api/checkout
 * Creates a new pending order or updates an existing pending order (safe payment retry).
 */
router.post("/", async (req, res) => {
  try {
    const { items, shippingDetails, contactDetails, paymentMethod, deliveryMethod, existingOrderId } = req.body;

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: "Missing authorization header" });
    }
    const token = authHeader.replace("Bearer ", "").trim();

    const supabase = getSupabaseAdminClient();
    if (!supabase) {
      return res.status(500).json({ error: "Supabase configuration missing on server" });
    }

    const { data: { user }, error: userError } = await supabase.auth.getUser(token);
    if (userError || !user) {
      console.error("Auth error:", userError);
      return res.status(401).json({ error: "Invalid or expired token" });
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "Cart items are required" });
    }

    let totalAmount = 0;
    const orderItems = [];

    // 1. Verify stock and calculate total strictly from DB product prices
    for (const item of items) {
      const { data: product, error: productError } = await supabase
        .from("products")
        .select("id, name, price, sale_price, wholesale_price, is_wholesale, wholesale_min_qty, stock, image_url")
        .eq("id", item.product_id)
        .single();

      if (productError || !product) {
        console.error("Error fetching product in checkout:", productError);
        return res.status(400).json({ error: `Product ${item.product_id} not found` });
      }

      if (product.stock < item.quantity) {
        return res.status(400).json({
          error: `Insufficient stock for ${product.name || "product"}. Available: ${product.stock}, Requested: ${item.quantity}`
        });
      }

      let price = Number(product.sale_price || product.price || 0);
      if (product.is_wholesale && item.quantity >= (product.wholesale_min_qty || 1)) {
        price = Number(product.wholesale_price || price);
      }

      totalAmount += price * item.quantity;
      orderItems.push({
        product_id: product.id,
        product_name: product.name || "Unknown Product",
        product_image: product.image_url || "",
        quantity: item.quantity,
        unit_price: price,
        subtotal: price * item.quantity,
        total_price: price * item.quantity
      });
    }

    // 2. Derive delivery fee and total
    const validDeliveryMethod =
      deliveryMethod === "express" || deliveryMethod === "pickup" ? deliveryMethod : "standard";
    const deliveryFee = validDeliveryMethod === "express" ? 250 : 0;
    const finalTotal = totalAmount + deliveryFee;

    // 3. Reuse existing unpaid order for this user if present to prevent duplicate orders
    if (existingOrderId) {
      const { data: existingOrder } = await supabase
        .from("orders")
        .select("*")
        .eq("id", existingOrderId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (existingOrder && existingOrder.payment_status === "success") {
        return res.status(200).json({
          success: true,
          alreadyPaid: true,
          orderId: existingOrder.id,
          orderNumber: existingOrder.order_number,
          paymentReference: existingOrder.payment_reference,
          payheroReference: existingOrder.payhero_reference,
          mpesaReceiptNumber: existingOrder.mpesa_receipt_number,
          amount: existingOrder.total,
          message: "This order has already been confirmed as paid. Your items are being prepared."
        });
      }

      if (existingOrder && existingOrder.status === "pending") {
        let pastRefs: string[] = [];
        try {
          const prevNotes = safeParseJson(existingOrder.notes);
          if (Array.isArray(prevNotes?.payment_references)) {
            pastRefs = prevNotes.payment_references;
          }
        } catch {}
        if (existingOrder.payment_reference && !pastRefs.includes(existingOrder.payment_reference)) {
          pastRefs.push(existingOrder.payment_reference);
        }
        const paymentReference = `ord_${existingOrder.id}_${Date.now()}`;
        if (!pastRefs.includes(paymentReference)) {
          pastRefs.push(paymentReference);
        }

        const notesPayload = JSON.stringify({
          shippingDetails,
          contactDetails,
          paymentMethod: paymentMethod || "M-Pesa (PayHero)",
          payment_provider: "payhero",
          deliveryMethod: validDeliveryMethod,
          deliveryFee,
          orderNumber: existingOrder.order_number,
          payment_reference: paymentReference,
          payment_references: pastRefs
        });

        const { error: reuseErr } = await supabase
          .from("orders")
          .update({
            subtotal: totalAmount,
            delivery_fee: deliveryFee,
            total: finalTotal,
            payment_provider: "payhero",
            payment_reference: paymentReference,
            payment_status: existingOrder.payment_status === "processing" ? "processing" : "pending",
            updated_at: new Date().toISOString(),
            notes: notesPayload
          })
          .eq("id", existingOrder.id);

        if (reuseErr && isMissingPaymentTableError(reuseErr)) {
          await supabase
            .from("orders")
            .update({
              subtotal: totalAmount,
              delivery_fee: deliveryFee,
              total: finalTotal,
              payment_reference: paymentReference,
              payment_status: existingOrder.payment_status === "processing" ? "processing" : "pending",
              updated_at: new Date().toISOString(),
              notes: notesPayload
            })
            .eq("id", existingOrder.id);
        }

        await supabase.from("order_items").delete().eq("order_id", existingOrder.id);
        await supabase.from("order_items").insert(orderItems.map((item) => ({ ...item, order_id: existingOrder.id })));

        logPaymentEvent("info", "EXISTING_PENDING_ORDER_REUSED", {
          orderId: existingOrder.id,
          userId: user.id,
          total: finalTotal,
          paymentReference
        });

        return res.status(200).json({
          success: true,
          orderId: existingOrder.id,
          orderNumber: existingOrder.order_number,
          paymentReference,
          amount: finalTotal,
          isRetry: true
        });
      }
    }

    // 4. Create new pending order with PayHero provider metadata
    const odaNumber = "ODA-" + crypto.randomBytes(4).toString("hex").toUpperCase();
    const orderNumber = odaNumber;
    const orderId = crypto.randomUUID();
    const paymentReference = `ord_${orderId}_${Date.now()}`;

    const initialNotes = JSON.stringify({
      shippingDetails,
      contactDetails,
      paymentMethod: paymentMethod || "M-Pesa (PayHero)",
      payment_provider: "payhero",
      deliveryMethod: validDeliveryMethod,
      deliveryFee,
      orderNumber,
      payment_reference: paymentReference,
      payment_references: [paymentReference]
    });

    let { data: orderData, error: orderError } = await supabase
      .from("orders")
      .insert({
        id: orderId,
        user_id: user.id,
        order_number: odaNumber,
        status: "pending",
        payment_status: "pending",
        payment_provider: "payhero",
        payment_reference: paymentReference,
        subtotal: totalAmount,
        delivery_fee: deliveryFee,
        total: finalTotal,
        notes: initialNotes
      })
      .select()
      .single();

    if (orderError && isMissingPaymentTableError(orderError)) {
      const fallbackInsert = await supabase
        .from("orders")
        .insert({
          id: orderId,
          user_id: user.id,
          order_number: odaNumber,
          status: "pending",
          payment_status: "pending",
          payment_reference: paymentReference,
          subtotal: totalAmount,
          delivery_fee: deliveryFee,
          total: finalTotal,
          notes: initialNotes
        })
        .select()
        .single();
      orderData = fallbackInsert.data;
      orderError = fallbackInsert.error;
    }

    if (orderError || !orderData) {
      console.error("Order creation error:", orderError);
      return res.status(500).json({ error: "Failed to create order", details: orderError });
    }

    // 5. Create order items
    let { error: itemsError } = await supabase
      .from("order_items")
      .insert(orderItems.map((item) => ({ ...item, order_id: orderData.id })));

    if (itemsError && itemsError.code === "PGRST204") {
      const fallbackItems = orderItems.map((item) => ({
        product_id: item.product_id,
        product_name: item.product_name,
        quantity: item.quantity,
        unit_price: item.unit_price,
        total_price: item.total_price,
        order_id: orderData.id
      }));
      const fallbackRes = await supabase.from("order_items").insert(fallbackItems);
      itemsError = fallbackRes.error;
    }

    if (itemsError) {
      console.error("Order items error:", itemsError);
    }

    logPaymentEvent("info", "PENDING_ORDER_CREATED", {
      orderId: orderData.id,
      userId: user.id,
      total: finalTotal,
      paymentReference
    });

    res.status(200).json({
      success: true,
      orderId: orderData.id,
      orderNumber: orderData.order_number,
      paymentReference,
      amount: finalTotal
    });
  } catch (error: any) {
    console.error("Checkout route error:", error);
    res.status(500).json({ error: error.message || "Internal server error" });
  }
});

/**
 * POST /api/checkout/payhero/initiate
 * Initiates a server-side PayHero M-Pesa STK Push for an existing order owned by the buyer.
 */
router.post("/payhero/initiate", async (req, res) => {
  try {
    const { orderId, phoneNumber, shippingDetails, contactDetails, forceNewPrompt } = req.body || {};
    if (!orderId) {
      return res.status(400).json({ success: false, error: "Missing orderId" });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const supabase = getSupabaseAdminClient();
    if (!supabase) {
      return res.status(500).json({ success: false, error: "Database configuration missing" });
    }

    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const outcome = await initiatePayHeroForOrder({
      orderId: String(orderId).trim(),
      userId: user.id,
      phoneNumber,
      shippingDetails,
      contactDetails,
      forceNewPrompt: Boolean(forceNewPrompt),
      supabaseClient: supabase
    });

    return res.status(outcome.statusCode).json(outcome.body);
  } catch (err: any) {
    console.error("PayHero initiate error:", err);
    return res.status(500).json({ success: false, error: err.message || "Internal server error" });
  }
});

/**
 * POST /api/checkout/initialize-payment
 * Compatibility alias that initiates a PayHero STK Push for an existing pending/resumed order.
 */
router.post("/initialize-payment", async (req, res) => {
  try {
    const { orderId, phoneNumber, shippingDetails, contactDetails, forceNewPrompt } = req.body || {};
    if (!orderId) {
      return res.status(400).json({ success: false, error: "Missing orderId" });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const supabase = getSupabaseAdminClient();
    if (!supabase) {
      return res.status(500).json({ success: false, error: "Database configuration missing" });
    }

    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const outcome = await initiatePayHeroForOrder({
      orderId: String(orderId).trim(),
      userId: user.id,
      phoneNumber,
      shippingDetails,
      contactDetails,
      forceNewPrompt: Boolean(forceNewPrompt),
      supabaseClient: supabase
    });

    return res.status(outcome.statusCode).json(outcome.body);
  } catch (err: any) {
    console.error("Initialize payment error:", err);
    return res.status(500).json({ success: false, error: err.message || "Internal server error" });
  }
});

/**
 * GET /api/checkout/payment-status/:orderId
 * Authenticated endpoint for refresh recovery & live status inspection.
 * Pass ?reconcile=true to query PayHero /api/v2/transaction-status if order is still pending/processing.
 */
router.get("/payment-status/:orderId", async (req, res) => {
  try {
    const orderId = String(req.params.orderId || "").trim();
    if (!orderId) {
      return res.status(400).json({ success: false, error: "Missing orderId" });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const supabase = getSupabaseAdminClient();
    if (!supabase) {
      return res.status(500).json({ success: false, error: "Database configuration missing" });
    }

    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
    const isAdmin = Boolean(profile && ["admin", "super_admin", "moderator"].includes(profile.role));

    const { data: order } = await supabase
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();

    if (!order) {
      return res.status(404).json({ success: false, error: "Order not found" });
    }

    if (!isAdmin && order.user_id !== user.id) {
      return res.status(403).json({ success: false, error: "Forbidden" });
    }

    const shouldReconcile = req.query.reconcile === "true" && order.payment_status !== "success";
    if (shouldReconcile) {
      const result = await processAuthoritativePaymentVerification({
        orderId: order.id,
        reference: order.payment_reference,
        payheroReference: order.payhero_reference,
        source: "inline_checkout",
        authenticatedUserId: user.id,
        isAdmin,
        supabaseClient: supabase
      });
      return res.status(200).json(result);
    }

    let latestTx: any = null;
    try {
      const { data: tx } = await supabase
        .from("payment_transactions")
        .select("id, payment_status, external_reference, payhero_reference, mpesa_receipt_number, phone_number, created_at")
        .eq("order_id", order.id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      latestTx = tx || null;
    } catch {
      latestTx = null;
    }

    return res.status(200).json({
      success: order.payment_status === "success",
      orderId: order.id,
      orderNumber: order.order_number,
      paymentStatus: order.payment_status || "pending",
      orderStatus: order.status || "pending",
      paymentReference: latestTx?.external_reference || order.payment_reference || null,
      payheroReference: latestTx?.payhero_reference || order.payhero_reference || null,
      mpesaReceiptNumber: latestTx?.mpesa_receipt_number || order.mpesa_receipt_number || null,
      phoneNumber: latestTx?.phone_number || order.payment_phone || null,
      amount: Number(order.total || 0),
      order: order.payment_status === "success" ? order : undefined
    });
  } catch (err: any) {
    console.error("Payment status route error:", err);
    return res.status(500).json({ success: false, error: err.message || "Internal server error" });
  }
});

/**
 * POST /api/checkout/verify
 * Authoritatively verifies a PayHero transaction on the server via GET /api/v2/transaction-status.
 * Requires valid authenticated user token and enforces order ownership.
 */
router.post("/verify", async (req, res) => {
  try {
    const { orderId, reference, payheroReference } = req.body || {};
    if (!orderId) {
      return res.status(400).json({ error: "Missing orderId" });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const supabase = getSupabaseAdminClient();
    if (!supabase) {
      return res.status(500).json({ error: "Database configuration missing" });
    }

    const { data: { user } } = await supabase.auth.getUser(token);
    if (!user) {
      return res.status(401).json({ error: "Invalid or expired session token" });
    }

    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
    const isAdmin = Boolean(profile && ["admin", "super_admin", "moderator"].includes(profile.role));

    const result = await processAuthoritativePaymentVerification({
      orderId,
      reference,
      payheroReference,
      source: "inline_checkout",
      authenticatedUserId: user.id,
      isAdmin,
      supabaseClient: supabase
    });

    if (!result.success) {
      if (result.retryable) {
        return res.status(200).json({
          success: false,
          retryable: true,
          status: result.status,
          payheroReference: result.payheroReference,
          externalReference: result.externalReference,
          message: result.message,
          orderId
        });
      }
      return res.status(400).json({
        success: false,
        retryable: false,
        status: result.status,
        payheroReference: result.payheroReference,
        externalReference: result.externalReference,
        message: result.message,
        orderId
      });
    }

    return res.status(200).json(result);
  } catch (err: any) {
    console.error("Verification error:", err);
    res.status(500).json({ error: err.message || "Internal server error" });
  }
});

/**
 * Server-side endpoint to dispatch Resend transactional emails when an order status transitions.
 */
router.post("/order-status-email", async (req, res) => {
  try {
    const { orderId, newStatus, forceResend } = req.body;
    if (!orderId) {
      return res.status(400).json({ error: "Missing orderId" });
    }

    const normStatus = String(newStatus || '').toLowerCase().trim();
    const opts = { forceResend: Boolean(forceResend) };
    let result: any = { success: true, skipped: true };

    if (normStatus === 'confirmed') {
      const confirmRes = await sendOrderConfirmationEmailForOrder(orderId, opts);
      if (confirmRes.alreadySent) {
        result = await sendOrderStatusEmailForOrder(orderId, 'order_confirmed', opts);
      } else {
        result = confirmRes;
      }
    } else if (normStatus === 'processing') {
      result = await sendOrderConfirmationEmailForOrder(orderId, opts);
    } else if (['ready_for_pickup', 'packed', 'ready'].includes(normStatus)) {
      result = await sendOrderStatusEmailForOrder(orderId, 'order_ready', opts);
    } else if (['shipped', 'out_for_delivery'].includes(normStatus)) {
      result = await sendOrderStatusEmailForOrder(orderId, 'order_shipped', opts);
    } else if (normStatus === 'delivered') {
      result = await sendOrderStatusEmailForOrder(orderId, 'order_delivered', opts);
    } else if (normStatus === 'cancelled' || normStatus === 'refunded') {
      result = await sendOrderStatusEmailForOrder(orderId, 'order_cancelled', opts);
    }

    return res.status(200).json({
      success: true,
      result
    });
  } catch (err: any) {
    console.error("[Order Status Email] Error:", err);
    return res.status(500).json({ error: err.message || "Failed to process order status email" });
  }
});

/**
 * Customer endpoint to safely request their digital receipt email via Resend
 */
router.post("/resend-receipt-email", async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ error: "Missing orderId" });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim().replace(/^["']|["']$/g, "");
    const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim().replace(/^["']|["']$/g, "");

    if (!supabaseUrl || !supabaseServiceKey) {
      return res.status(500).json({ error: "Database configuration missing" });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);
    const { data: { user }, error: userError } = await supabase.auth.getUser(token);

    if (userError || !user) {
      return res.status(401).json({ error: "Invalid user session" });
    }

    const { data: order } = await supabase
      .from('orders')
      .select('id, user_id, payment_status, total, order_number')
      .eq('id', orderId)
      .maybeSingle();

    if (!order) {
      return res.status(404).json({ error: "Order not found" });
    }

    if (order.user_id !== user.id) {
      return res.status(403).json({ error: "Unauthorized to access this order" });
    }

    if (order.payment_status !== 'success') {
      return res.status(400).json({ error: "Cannot send receipt for unpaid order" });
    }

    const result = await sendOrderConfirmationEmailForOrder(orderId, { forceResend: true });

    return res.status(200).json({
      success: result.success,
      recipient: result.recipient,
      message: result.success ? `Digital receipt sent to ${result.recipient}` : (result.error || "Failed to dispatch email"),
      details: result
    });
  } catch (err: any) {
    console.error("Resend receipt email error:", err);
    return res.status(500).json({ error: err.message || "Failed to dispatch receipt email" });
  }
});

/**
 * Admin endpoint to safely resend or retry an order confirmation email
 */
router.post("/admin/resend-confirmation-email", async (req, res) => {
  try {
    const { orderId } = req.body;
    if (!orderId) {
      return res.status(400).json({ error: "Missing orderId" });
    }

    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const token = authHeader.replace("Bearer ", "");
    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim().replace(/^["']|["']$/g, "");
    const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim().replace(/^["']|["']$/g, "");

    const supabase = createClient(supabaseUrl, supabaseServiceKey);
    const { data: { user }, error: userError } = await supabase.auth.getUser(token);
    
    if (userError || !user) {
      return res.status(401).json({ error: "Invalid admin token" });
    }

    const { data: profile } = await supabase.from('profiles').select('role').eq('id', user.id).single();
    const allowedRoles = ['admin', 'super_admin', 'moderator', 'support_agent'];
    if (!profile || !allowedRoles.includes(profile.role)) {
      return res.status(403).json({ error: "Insufficient permissions" });
    }

    const result = await sendOrderConfirmationEmailForOrder(orderId, { forceResend: true });
    
    if (!result.success) {
      return res.status(400).json({ error: result.error || "Failed to dispatch email", details: result });
    }

    return res.status(200).json({
      success: true,
      message: `Confirmation email dispatched successfully to ${result.recipient}`,
      resendId: result.resendId,
      sentAt: result.sentAt
    });
  } catch (err: any) {
    console.error("Admin resend email error:", err);
    return res.status(500).json({ error: err.message || "Failed to resend confirmation email" });
  }
});

const ADMIN_REMINDER_ALLOWED_ROLES = ['admin', 'super_admin', 'moderator', 'support_agent'];
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function verifyAdminRequest(req: any, res: any): Promise<{
  supabase: any;
  adminUser: { id: string; email: string | null; name: string };
} | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ success: false, error: "Unauthorized: Missing authentication token." });
    return null;
  }

  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    res.status(401).json({ success: false, error: "Unauthorized: Invalid authentication token." });
    return null;
  }

  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim().replace(/^["']|["']$/g, "");
  const supabaseServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim().replace(/^["']|["']$/g, "");

  if (!supabaseUrl || !supabaseServiceKey) {
    res.status(500).json({ success: false, error: "Server database configuration missing." });
    return null;
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey);
  const { data: { user }, error: userError } = await supabase.auth.getUser(token);

  if (userError || !user) {
    res.status(401).json({ success: false, error: "Invalid or expired session token." });
    return null;
  }

  if (user.app_metadata?.is_deleted || user.user_metadata?.is_deleted) {
    res.status(403).json({ success: false, error: "Account is deactivated." });
    return null;
  }

  const { data: profile, error: profileErr } = await supabase
    .from('profiles')
    .select('id, role, first_name, last_name, email')
    .eq('id', user.id)
    .maybeSingle();

  if (profileErr || !profile || !ADMIN_REMINDER_ALLOWED_ROLES.includes(String(profile.role || '').toLowerCase())) {
    res.status(403).json({ success: false, error: "Forbidden: Administrator privileges required." });
    return null;
  }

  const adminName =
    `${profile.first_name || ''} ${profile.last_name || ''}`.trim() ||
    String(user.user_metadata?.full_name || '').trim() ||
    profile.email ||
    user.email ||
    'Administrator';

  return {
    supabase,
    adminUser: {
      id: user.id,
      email: profile.email || user.email || null,
      name: adminName
    }
  };
}

/**
 * GET /api/checkout/admin/order-reminders
 * Admin-only endpoint to retrieve payment reminder summaries and history.
 */
router.get("/admin/order-reminders", async (req, res) => {
  try {
    const adminCtx = await verifyAdminRequest(req, res);
    if (!adminCtx) return;

    const singleOrderId = typeof req.query.orderId === 'string' ? req.query.orderId.trim() : '';
    const orderIdsParam = typeof req.query.orderIds === 'string' ? req.query.orderIds : '';

    if (singleOrderId) {
      if (!UUID_REGEX.test(singleOrderId)) {
        return res.status(400).json({ success: false, error: "Invalid orderId parameter." });
      }
      const summary = await getOrderPaymentRemindersForOrder(singleOrderId, {
        supabaseClient: adminCtx.supabase
      });
      return res.status(200).json({
        success: true,
        orderId: singleOrderId,
        summary
      });
    }

    const orderIds = orderIdsParam
      .split(',')
      .map((s) => s.trim())
      .filter((s) => UUID_REGEX.test(s))
      .slice(0, 250);

    const summaries = await getOrderPaymentReminderSummaries(orderIds, {
      supabaseClient: adminCtx.supabase
    });

    return res.status(200).json({
      success: true,
      summaries
    });
  } catch (err: any) {
    console.error("[Admin Order Reminders GET] Error:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to retrieve reminder history." });
  }
});

/**
 * POST /api/checkout/admin/send-payment-reminder
 * Admin-only endpoint to send a pending order payment reminder email via Resend
 * with 24-hour cooldown and full audit history tracking.
 */
router.post("/admin/send-payment-reminder", async (req, res) => {
  try {
    const adminCtx = await verifyAdminRequest(req, res);
    if (!adminCtx) return;

    const { orderId } = req.body || {};
    if (!orderId || typeof orderId !== 'string' || !UUID_REGEX.test(orderId.trim())) {
      return res.status(400).json({ success: false, error: "A valid orderId is required." });
    }

    const result = await sendPendingOrderPaymentReminder({
      orderId: orderId.trim(),
      adminUser: adminCtx.adminUser,
      supabaseClient: adminCtx.supabase
    });

    if (!result.success) {
      return res.status(result.statusCode || 400).json({
        success: false,
        error: result.error || "Failed to send payment reminder.",
        orderId: result.orderId,
        orderNumber: result.orderNumber,
        cooldownActive: Boolean(result.cooldownActive),
        nextEligibleAt: result.nextEligibleAt || null,
        remainingMs: result.remainingMs || 0,
        record: result.record,
        summary: result.summary
      });
    }

    return res.status(200).json({
      success: true,
      message: `Payment reminder sent to ${result.recipient}`,
      orderId: result.orderId,
      orderNumber: result.orderNumber,
      recipient: result.recipient,
      resendId: result.resendId,
      sentAt: result.sentAt,
      cooldownActive: result.cooldownActive,
      nextEligibleAt: result.nextEligibleAt,
      record: result.record,
      summary: result.summary
    });
  } catch (err: any) {
    console.error("[Admin Send Payment Reminder] Error:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to send payment reminder." });
  }
});

export default router;

