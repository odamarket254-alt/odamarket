import { OptimizedImage } from "../components/ui/OptimizedImage";
import { supabase } from "../lib/supabase";
import {
  CUSTOMER_MESSAGES,
  PAYHERO_CUSTOMER_MESSAGES,
  logClientDeveloperError,
  mapPayHeroStatusToCustomerMessage,
  normalizeError,
  notifyAppError,
} from "../lib/errorHandling";
import { notify } from "../lib/notify";
import { useState, useEffect } from "react";
import { Input } from "../components/ui/Input";
import { Label } from "../components/ui/Label";
import { Button } from "../components/ui/Button";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useCartStore } from "../store/useCartStore";
import { useAuthStore } from "../store/useAuthStore";
import { ThermalPrinter } from "../components/receipt/ThermalPrinter";
import { ReceiptPrinterAnimation } from "../components/receipt/ReceiptPrinterAnimation";
import { OrderReceiptData } from "../components/receipt/OrderReceipt";
import { downloadDigitalReceiptPdf } from "../utils/receiptPdf";
import { generateWhatsAppMessage, getWhatsAppUrl, WhatsAppOrderData } from "../lib/whatsapp";
import { normalizeKenyanPhone } from "../lib/kenyanPhone";
import { FESTIVE_DECORATIONS } from "../lib/constants";
import { SantaHatOverlay } from "../components/ui/SantaHatOverlay";
import { toPng, toBlob } from "html-to-image";
import { 
  Download,
  Printer,
  PackageCheck,
  Mail,
  RefreshCw,
  ExternalLink,
  MessageCircle,
  Share2,
  FileText,
  CheckCircle2, 
  ShieldCheck, 
  MapPin, 
  Clock, 
  Lock,
  Truck,
  RotateCcw,
  Info,
  ChevronRight,
  Headphones,
  Tag,
  X
} from "lucide-react";
import { useTranslation } from "../context/LanguageContext";
import { useStoreSettings } from "../hooks/useStoreSettings";
import { useFlashSales } from "../hooks/useFlashSales";
import { adminApi } from "../lib/adminApi";

export default function CheckoutPage() {
  const { t, language } = useTranslation();
  const { 
    items, 
    deliveryMethod, 
    setDeliveryMethod, 
    getCartSubtotal, 
    getDeliveryFee, 
    getCartTotal, 
    clearCart 
  } = useCartStore();
  const { user, profile, isLoading: isAuthLoading } = useAuthStore();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const resumeOrderId = searchParams.get("orderId")?.trim() || null;

  const profileName = [profile?.first_name, profile?.last_name].filter(Boolean).join(" ").trim() || profile?.full_name || "";
  const fullName = profileName || user?.user_metadata?.full_name || user?.user_metadata?.first_name || "";
  const userEmail = user?.email || profile?.email || "";
  const userPhone = profile?.phone_number || profile?.phone || user?.phone || user?.user_metadata?.phone || "";

  const [coupon, setCoupon] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    discountType: string;
    discountValue: number;
    discountAmount: number;
    freeShipping: boolean;
    description?: string;
  } | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [isValidatingCoupon, setIsValidatingCoupon] = useState(false);
  const { config: storeConfig } = useStoreSettings();
  const { itemsByProductId } = useFlashSales();
  const [isGeneratingWA, setIsGeneratingWA] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isResendingEmail, setIsResendingEmail] = useState(false);
  const [emailStatusMessage, setEmailStatusMessage] = useState<string | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<any>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [loadingText, setLoadingText] = useState("");
  const [isEditingDeliveryMethod, setIsEditingDeliveryMethod] = useState(false);
  const [activePendingOrderId, setActivePendingOrderId] = useState<string | null>(null);
  const [activePaymentReference, setActivePaymentReference] = useState<string | null>(null);
  const [activePayheroReference, setActivePayheroReference] = useState<string | null>(null);
  const [mpesaPhone, setMpesaPhone] = useState<string>(userPhone || "");
  const [mpesaPhoneError, setMpesaPhoneError] = useState<string | null>(null);
  const [stkPushSentPhone, setStkPushSentPhone] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentPendingNotice, setPaymentPendingNotice] = useState<string | null>(null);
  const [isVerificationDelayed, setIsVerificationDelayed] = useState<boolean>(false);
  const [resumedOrder, setResumedOrder] = useState<any | null>(null);
  const [resumedOrderItems, setResumedOrderItems] = useState<any[]>([]);
  const [isLoadingResumedOrder, setIsLoadingResumedOrder] = useState<boolean>(Boolean(resumeOrderId));
  const [resumedOrderError, setResumedOrderError] = useState<string | null>(null);
  const [pickupPoints, setPickupPoints] = useState<Array<{ id: string; name: string; code: string; city: string; address: string; operating_hours?: string }>>([]);
  const [selectedPickupPointId, setSelectedPickupPointId] = useState<string>("");

  useEffect(() => {
    let active = true;
    fetch("/api/delivery/pickup-points/public")
      .then((res) => res.json())
      .then((data) => {
        if (!active || !data?.success || !Array.isArray(data.pickupPoints)) return;
        setPickupPoints(data.pickupPoints);
        if (data.pickupPoints.length > 0) {
          setSelectedPickupPointId((prev) => prev || data.pickupPoints[0].id);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Sync activePendingOrderId with sessionStorage for browser refresh recovery
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isSuccess) {
      window.sessionStorage.removeItem("oda_active_checkout_orderId");
      return;
    }
    if (activePendingOrderId) {
      window.sessionStorage.setItem("oda_active_checkout_orderId", activePendingOrderId);
    }
  }, [activePendingOrderId, isSuccess]);

  // Recover an in-progress checkout order after accidental browser refresh
  useEffect(() => {
    if (resumeOrderId || isAuthLoading || !user || isSuccess || activePendingOrderId) return;
    if (typeof window === "undefined") return;
    const savedOrderId = window.sessionStorage.getItem("oda_active_checkout_orderId");
    if (!savedOrderId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(savedOrderId)) {
      return;
    }

    let cancelled = false;
    const recoverOrderState = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.access_token || cancelled) return;
        const res = await fetch(`/api/checkout/payment-status/${encodeURIComponent(savedOrderId)}?reconcile=true`, {
          headers: { Authorization: `Bearer ${session.access_token}` }
        });
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => null);
        if (!data || cancelled) return;

        if (data.success && data.status === "paid") {
          setConfirmedOrder(data);
          setIsSuccess(true);
          setPaymentError(null);
          setPaymentPendingNotice(null);
          setIsVerificationDelayed(false);
          clearCart();
          window.sessionStorage.removeItem("oda_active_checkout_orderId");
          notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
        } else if (data.orderId) {
          setActivePendingOrderId(data.orderId);
          if (data.externalReference || data.paymentReference) {
            setActivePaymentReference(data.externalReference || data.paymentReference);
          }
          if (data.payheroReference) {
            setActivePayheroReference(data.payheroReference);
          }
          if (data.verificationDelayed) {
            setIsVerificationDelayed(true);
            setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
          } else if (data.status === "processing" || data.paymentStatus === "processing") {
            setIsVerificationDelayed(false);
            setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.processing);
          } else if (data.status === "pending" || data.paymentStatus === "pending") {
            setIsVerificationDelayed(false);
            setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.pending);
          } else if (data.status === "cancelled" || data.status === "failed") {
            setIsVerificationDelayed(false);
            setPaymentError(mapPayHeroStatusToCustomerMessage(data.status, data.errorCode));
          }
        }
      } catch {
        // Non-fatal recovery check
      }
    };

    recoverOrderState();
    return () => {
      cancelled = true;
    };
  }, [resumeOrderId, isAuthLoading, user, isSuccess, activePendingOrderId, clearCart]);

  // Real-time listener for authoritative order status transitions (e.g. background PayHero callbacks)
  useEffect(() => {
    if (!activePendingOrderId || isSuccess) return;

    const channel = supabase
      .channel(`checkout-order-${activePendingOrderId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'orders',
          filter: `id=eq.${activePendingOrderId}`
        },
        async (payload: any) => {
          if (payload.new && payload.new.payment_status === 'success') {
            const { data: items } = await supabase.from('order_items').select('*').eq('order_id', activePendingOrderId);
            setConfirmedOrder({
              success: true,
              status: 'paid',
              orderId: activePendingOrderId,
              order: payload.new,
              mpesaReceiptNumber: payload.new.mpesa_receipt_number || undefined,
              payheroReference: payload.new.payhero_reference || undefined,
              items: items || []
            });
            setIsProcessing(false);
            setIsSuccess(true);
            setPaymentError(null);
            setPaymentPendingNotice(null);
            setIsVerificationDelayed(false);
            if (!resumedOrder) clearCart();
            notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
          } else if (payload.new && (payload.new.payment_status === 'cancelled' || payload.new.payment_status === 'failed')) {
            setIsProcessing(false);
            setPaymentPendingNotice(null);
            setIsVerificationDelayed(false);
            setPaymentError(mapPayHeroStatusToCustomerMessage(payload.new.payment_status));
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [activePendingOrderId, isSuccess, clearCart, resumedOrder]);
  
  const [shippingDetails, setShippingDetails] = useState({
    recipientName: fullName,
    recipientPhone: userPhone,
    location: profile?.address || "Nairobi, Westlands",
    fullAddress: profile?.address || "Spring Valley Estate, Peponi Road, Building A, Opposite Mall"
  });
  
  const [contactDetails, setContactDetails] = useState({
    fullName: fullName,
    userPhone: userPhone,
    userEmail: userEmail
  });
  
  const [isEditingAddress, setIsEditingAddress] = useState(false);
  useEffect(() => {
    const fetchDefaultAddress = async () => {
      if (!user) return;
      try {
        const { data, error } = await supabase
          .from('delivery_addresses')
          .select('*')
          .eq('user_id', user.id)
          .eq('is_default', true)
          .single();
          
        if (data && !error) {
          const addrRecipient =
            data.full_name ||
            [data.first_name, data.last_name].filter(Boolean).join(' ').trim() ||
            fullName;
          const addrPhone = data.phone_number || data.phone || userPhone;
          const locParts = [data.county, data.city_town || data.town_city].filter(Boolean).join(', ');
          const streetParts = [
            data.area_estate || data.area_location,
            data.street_building,
            data.house_apartment,
            data.landmark
          ].filter(Boolean).join(', ');

          setShippingDetails(prev => ({
            recipientName: addrRecipient || prev.recipientName,
            recipientPhone: addrPhone || prev.recipientPhone,
            location: locParts || prev.location,
            fullAddress: streetParts || prev.fullAddress
          }));
        }
      } catch(err) {
        // ignore
      }
    };
    fetchDefaultAddress();
  }, [user, fullName, userPhone]);

  const [editAddressData, setEditAddressData] = useState(shippingDetails);
  
  const [isEditingContact, setIsEditingContact] = useState(false);
  const [editContactData, setEditContactData] = useState(contactDetails);

  // Sync when user/profile loads
  useEffect(() => {
    const resolvedName = profile?.full_name || user?.user_metadata?.full_name || user?.user_metadata?.first_name || "";
    const resolvedPhone = profile?.phone || user?.phone || user?.user_metadata?.phone || "";
    const resolvedEmail = user?.email || profile?.email || "";

    setShippingDetails(prev => ({
      ...prev,
      recipientName: !prev.recipientName ? resolvedName : prev.recipientName,
      recipientPhone: !prev.recipientPhone ? resolvedPhone : prev.recipientPhone
    }));
    
    setContactDetails(prev => ({
      ...prev,
      fullName: !prev.fullName ? resolvedName : prev.fullName,
      userPhone: !prev.userPhone ? resolvedPhone : prev.userPhone,
      userEmail: !prev.userEmail ? resolvedEmail : prev.userEmail
    }));

    if (resolvedPhone) {
      setMpesaPhone(prev => prev || resolvedPhone);
    }
  }, [user, profile]);

  // Hydrate an existing pending order when navigated via ?orderId=<uuid> (e.g. from payment reminder email)
  useEffect(() => {
    if (!resumeOrderId) {
      setResumedOrder(null);
      setResumedOrderItems([]);
      setResumedOrderError(null);
      setIsLoadingResumedOrder(false);
      return;
    }

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resumeOrderId)) {
      setResumedOrderError("This order payment link is invalid.");
      setIsLoadingResumedOrder(false);
      return;
    }

    if (isAuthLoading || !user) return;

    let cancelled = false;
    const loadPendingOrder = async () => {
      setIsLoadingResumedOrder(true);
      setResumedOrderError(null);
      try {
        const { data: orderData, error: orderErr } = await supabase
          .from("orders")
          .select("*")
          .eq("id", resumeOrderId)
          .eq("user_id", user.id)
          .maybeSingle();

        if (cancelled) return;

        if (orderErr || !orderData) {
          setResumedOrderError("We could not find this order in your ODA Market account.");
          setIsLoadingResumedOrder(false);
          return;
        }

        const { data: orderItemsData } = await supabase
          .from("order_items")
          .select("*")
          .eq("order_id", orderData.id);

        if (cancelled) return;

        if (orderData.payment_status === "success") {
          setConfirmedOrder({
            success: true,
            status: "paid",
            orderId: orderData.id,
            order: orderData,
            items: orderItemsData || []
          });
          setIsSuccess(true);
          setIsLoadingResumedOrder(false);
          return;
        }

        if (String(orderData.status || "").toLowerCase() === "cancelled") {
          setResumedOrderError("This order has been cancelled and can no longer be paid.");
          setIsLoadingResumedOrder(false);
          return;
        }

        let parsedNotes: any = {};
        try {
          parsedNotes = typeof orderData.notes === "string" ? JSON.parse(orderData.notes) : (orderData.notes || {});
        } catch {
          parsedNotes = {};
        }

        if (parsedNotes?.shippingDetails) {
          setShippingDetails(prev => ({
            recipientName: parsedNotes.shippingDetails.recipientName || prev.recipientName,
            recipientPhone: parsedNotes.shippingDetails.recipientPhone || prev.recipientPhone,
            location: parsedNotes.shippingDetails.location || prev.location,
            fullAddress: parsedNotes.shippingDetails.fullAddress || prev.fullAddress,
          }));
        }

        if (parsedNotes?.contactDetails) {
          setContactDetails(prev => ({
            fullName: parsedNotes.contactDetails.fullName || prev.fullName,
            userPhone: parsedNotes.contactDetails.userPhone || prev.userPhone,
            userEmail: parsedNotes.contactDetails.userEmail || prev.userEmail,
          }));
        }

        setResumedOrder(orderData);
        setResumedOrderItems(orderItemsData || []);
        setActivePendingOrderId(orderData.id);
        setActivePaymentReference(orderData.payment_reference || null);
        setActivePayheroReference(orderData.payhero_reference || parsedNotes?.payhero_reference || null);
        const resumedPhone =
          orderData.payment_phone ||
          parsedNotes?.contactDetails?.userPhone ||
          parsedNotes?.shippingDetails?.recipientPhone ||
          "";
        if (resumedPhone) {
          setMpesaPhone(prev => prev || resumedPhone);
        }
        if (orderData.payment_status === "processing") {
          setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.processing);
        } else if (orderData.payment_status === "pending" && orderData.payhero_reference) {
          setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.pending);
        }
      } catch (err) {
        logClientDeveloperError(err, { operation: "order_load", orderId: resumeOrderId || undefined });
        if (!cancelled) {
          setResumedOrderError(CUSTOMER_MESSAGES.orderNotFound);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingResumedOrder(false);
        }
      }
    };

    loadPendingOrder();
    return () => {
      cancelled = true;
    };
  }, [resumeOrderId, isAuthLoading, user]);

  const getEffectiveUnitPrice = (item: { id: string; price: string | number }) => {
    const flashDeal = itemsByProductId[item.id];
    if (flashDeal && flashDeal.remaining_promo_stock > 0) {
      return Number(flashDeal.flash_price);
    }
    return parseFloat(String(item.price).replace(/[^0-9.]/g, '')) || 0;
  };

  const subtotal = items.reduce(
    (sum, item) => sum + getEffectiveUnitPrice(item) * (Number(item.quantity) || 1),
    0
  );

  const deliveryCfg = storeConfig?.delivery || {
    standard_fee: 0,
    express_fee: 250,
    pickup_fee: 0,
    free_delivery_threshold: 0,
  };
  const computeDynamicDeliveryFee = (method: string, currentSubtotal: number) => {
    let base =
      method === 'express'
        ? Number(deliveryCfg.express_fee ?? 250)
        : method === 'pickup'
        ? Number(deliveryCfg.pickup_fee ?? 0)
        : Number(deliveryCfg.standard_fee ?? 0);
    const threshold = Number(deliveryCfg.free_delivery_threshold ?? 0);
    if (method === 'standard' && threshold > 0 && currentSubtotal >= threshold) {
      base = 0;
    }
    return Math.max(0, base);
  };

  const deliveryFee = computeDynamicDeliveryFee(deliveryMethod, subtotal);
  const couponDiscountAmount = appliedCoupon ? Number(appliedCoupon.discountAmount || 0) : 0;
  const freeShippingFromCoupon = Boolean(appliedCoupon?.freeShipping);
  const finalCartDeliveryFee = freeShippingFromCoupon ? 0 : deliveryFee;
  const cartTotal = Math.max(
    0,
    subtotal + finalCartDeliveryFee - (freeShippingFromCoupon ? 0 : couponDiscountAmount)
  );

  const resumedNotes = (() => {
    if (!resumedOrder?.notes) return null;
    try {
      return typeof resumedOrder.notes === "string" ? JSON.parse(resumedOrder.notes) : resumedOrder.notes;
    } catch {
      return null;
    }
  })();

  const displayItems = resumedOrder
    ? resumedOrderItems.map((oi) => ({
        id: oi.product_id || oi.id,
        name: oi.product_name || "Product",
        price: String(oi.unit_price ?? 0),
        image_url: oi.product_image || "",
        quantity: Number(oi.quantity) || 1
      }))
    : items.map((item) => ({
        ...item,
        price: String(getEffectiveUnitPrice(item))
      }));

  const resumedItemsSubtotal = resumedOrderItems.reduce(
    (sum, oi) => sum + Number(oi.subtotal ?? oi.total_price ?? (Number(oi.unit_price || 0) * Number(oi.quantity || 1))),
    0
  );
  const effectiveSubtotal = resumedOrder ? Number(resumedOrder.subtotal ?? resumedItemsSubtotal) : subtotal;
  const effectiveDeliveryFee = resumedOrder ? Number(resumedOrder.delivery_fee ?? 0) : finalCartDeliveryFee;
  const effectiveDiscount = resumedOrder ? Number(resumedOrder.discount_amount ?? 0) : (freeShippingFromCoupon ? 0 : couponDiscountAmount);
  const effectiveTotal = resumedOrder
    ? Number(resumedOrder.total ?? Math.max(0, effectiveSubtotal + effectiveDeliveryFee - effectiveDiscount))
    : cartTotal;
  const effectiveDeliveryMethod = resumedOrder ? (resumedNotes?.deliveryMethod || "standard") : deliveryMethod;

  const validateAndApplyCoupon = async (rawCode: string, silent = false) => {
    const clean = rawCode.trim().toUpperCase();
    if (!clean) {
      if (!silent) setCouponError("Please enter a coupon code.");
      return;
    }
    setIsValidatingCoupon(true);
    setCouponError(null);
    try {
      const hasWholesaleItems = items.some((i) => String(i.id).endsWith('_wholesale'));
      const data = await adminApi.post('/public/validate-coupon', {
        code: clean,
        subtotal,
        deliveryMethod,
        hasWholesaleItems,
      });
      setAppliedCoupon({
        code: data.coupon?.code || clean,
        discountType: data.coupon?.discount_type || 'fixed',
        discountValue: Number(data.coupon?.discount_value || 0),
        discountAmount: Number(data.discountAmount || 0),
        freeShipping: Boolean(data.freeShipping),
        description: data.coupon?.description || '',
      });
      setCoupon(data.coupon?.code || clean);
      if (!silent) {
        notify.success(`Coupon ${data.coupon?.code || clean} applied!`);
      }
    } catch (err: any) {
      setAppliedCoupon(null);
      const msg = err?.message || "Invalid or expired coupon code.";
      setCouponError(msg);
      if (!silent) {
        notify.error(msg);
      }
    } finally {
      setIsValidatingCoupon(false);
    }
  };

  useEffect(() => {
    if (appliedCoupon?.code && !resumedOrder) {
      void validateAndApplyCoupon(appliedCoupon.code, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deliveryMethod, subtotal]);

  // Redirect to cart if empty (skip when resuming an existing order via ?orderId=)
  useEffect(() => {
    if (!resumeOrderId && items.length === 0 && !isSuccess && !isProcessing) {
      navigate("/cart");
    }
  }, [resumeOrderId, items, navigate, isSuccess, isProcessing]);

  const handlePlaceOrder = async (forceNewPrompt = false) => {
    setPaymentError(null);
    setPaymentPendingNotice(null);
    setMpesaPhoneError(null);

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setPaymentError(CUSTOMER_MESSAGES.network);
      notify.warning(CUSTOMER_MESSAGES.network);
      return;
    }

    if (forceNewPrompt && isVerificationDelayed) {
      setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
      notify.info(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
      return;
    }

    const candidatePhone =
      mpesaPhone.trim() ||
      contactDetails.userPhone.trim() ||
      shippingDetails.recipientPhone.trim();
    const phoneCheck = normalizeKenyanPhone(candidatePhone);
    if (!phoneCheck.valid) {
      const phoneMsg = PAYHERO_CUSTOMER_MESSAGES.invalidPhone;
      setMpesaPhoneError(phoneMsg);
      notify.error(phoneMsg);
      return;
    }

    setIsProcessing(true);
    setLoadingText("Preparing your ODA Market order...");

    try {
      const { data: { session }, error: sessionErr } = await supabase.auth.getSession();

      if (sessionErr || !session?.access_token) {
        if (sessionErr) {
          logClientDeveloperError(sessionErr, { operation: "session" });
        }
        setPaymentError(CUSTOMER_MESSAGES.sessionExpired);
        notify.warning(CUSTOMER_MESSAGES.sessionExpired);
        setIsProcessing(false);
        return;
      }

      if (!resumedOrder && (!items || items.length === 0)) {
        notify.error("Your cart is empty. Please add items before placing an order.");
        setIsProcessing(false);
        return;
      }

      const cleanExistingOrderId =
        activePendingOrderId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(activePendingOrderId.trim())
          ? activePendingOrderId.trim()
          : null;

      let currentOrderId = resumedOrder ? resumedOrder.id : null;

      // 1. Create or reuse pending order on server when placing from cart
      if (!currentOrderId) {
        setLoadingText("Validating inventory and securing your order...");
        const orderRes = await fetch('/api/checkout', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`
          },
          body: JSON.stringify({
            items: items.map(item => ({
              product_id: item.id,
              quantity: item.quantity
            })),
            shippingDetails,
            contactDetails,
            paymentMethod: 'M-Pesa (PayHero)',
            deliveryMethod,
            deliveryFee: effectiveDeliveryFee,
            couponCode: appliedCoupon?.code || undefined,
            pickupPointId: deliveryMethod === 'pickup' && selectedPickupPointId ? selectedPickupPointId : undefined,
            existingOrderId: cleanExistingOrderId
          })
        });

        const orderData = await orderRes.json().catch(() => null);
        if (!orderRes.ok || !orderData?.orderId) {
          const normalizedOrderErr = normalizeError(
            {
              message: orderData?.error || orderData?.message || `HTTP ${orderRes.status}`,
              code: orderData?.errorCode || `HTTP_${orderRes.status}`,
              status: orderRes.status
            },
            { operation: 'order_create', httpStatus: orderRes.status }
          );
          logClientDeveloperError(orderData || new Error(`Checkout failed (${orderRes.status})`), {
            operation: 'order_create',
            httpStatus: orderRes.status,
            requestId: orderData?.requestId,
          });
          setPaymentError(normalizedOrderErr.customerMessage);
          notify.error(normalizedOrderErr.customerMessage);
          setIsProcessing(false);
          return;
        }

        if (orderData.alreadyPaid) {
          const { data: dbOrder } = await supabase.from('orders').select('*').eq('id', orderData.orderId).maybeSingle();
          const { data: orderItems } = await supabase.from('order_items').select('*').eq('order_id', orderData.orderId);
          setConfirmedOrder({
            success: true,
            status: 'paid',
            orderId: orderData.orderId,
            order: dbOrder,
            mpesaReceiptNumber: dbOrder?.mpesa_receipt_number || orderData.mpesaReceiptNumber,
            payheroReference: dbOrder?.payhero_reference || orderData.payheroReference,
            items: orderItems || []
          });
          setIsProcessing(false);
          setIsSuccess(true);
          setIsVerificationDelayed(false);
          clearCart();
          notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
          return;
        }

        currentOrderId = orderData.orderId;
        setActivePendingOrderId(currentOrderId);
        if (orderData.paymentReference) {
          setActivePaymentReference(orderData.paymentReference);
        }
      }

      // 2. Initiate PayHero M-Pesa STK Push on the server
      setLoadingText(`Sending M-Pesa STK Push to ${phoneCheck.localFormat}...`);
      const initRes = await fetch('/api/checkout/payhero/initiate', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`
        },
        body: JSON.stringify({
          orderId: currentOrderId,
          phoneNumber: phoneCheck.normalized,
          shippingDetails,
          contactDetails,
          forceNewPrompt
        })
      });

      const initData = await initRes.json().catch(() => null);
      if (!initRes.ok || !initData?.success) {
        logClientDeveloperError(initData || new Error(`PayHero initiate failed (${initRes.status})`), {
          operation: 'payment_initiate',
          httpStatus: initRes.status,
          orderId: currentOrderId || undefined,
          requestId: initData?.requestId,
        });

        if (initRes.status === 401 || initData?.errorCode === 'SESSION_EXPIRED') {
          setPaymentError(CUSTOMER_MESSAGES.sessionExpired);
          notify.warning(CUSTOMER_MESSAGES.sessionExpired);
          setIsProcessing(false);
          return;
        }

        if (initData?.verificationDelayed) {
          setIsVerificationDelayed(true);
          setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
          notify.info(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
          setIsProcessing(false);
          return;
        }

        const safeInitErr = initData?.errorCode
          ? mapPayHeroStatusToCustomerMessage('failed', initData.errorCode)
          : normalizeError(
              { message: initData?.error || initData?.message, status: initRes.status },
              { operation: 'payment_initiate', httpStatus: initRes.status }
            ).customerMessage;
        setPaymentError(safeInitErr);
        notify.error(safeInitErr);
        setIsProcessing(false);
        return;
      }

      if (initData.alreadyPaid) {
        const { data: dbOrder } = await supabase.from('orders').select('*').eq('id', currentOrderId).maybeSingle();
        const { data: orderItems } = await supabase.from('order_items').select('*').eq('order_id', currentOrderId);
        setConfirmedOrder(initData.verificationResult || {
          success: true,
          status: 'paid',
          orderId: currentOrderId,
          order: dbOrder,
          mpesaReceiptNumber: initData.mpesaReceiptNumber || dbOrder?.mpesa_receipt_number,
          payheroReference: initData.payheroReference || dbOrder?.payhero_reference,
          items: orderItems || []
        });
        setIsProcessing(false);
        setIsSuccess(true);
        setIsVerificationDelayed(false);
        if (!resumedOrder) clearCart();
        notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
        return;
      }

      const authoritativeExtRef = initData.paymentReference || activePaymentReference || '';
      const authoritativeHeroRef = initData.payheroReference || activePayheroReference || '';
      const targetPhoneDisplay = initData.phoneNumber || phoneCheck.normalized;

      setActivePendingOrderId(currentOrderId);
      setActivePaymentReference(authoritativeExtRef);
      setActivePayheroReference(authoritativeHeroRef);
      setStkPushSentPhone(targetPhoneDisplay);
      setIsVerificationDelayed(false);

      notify.info(PAYHERO_CUSTOMER_MESSAGES.pending);
      setLoadingText(PAYHERO_CUSTOMER_MESSAGES.pending);

      // 3. Poll server-side authoritative verification (/api/checkout/verify -> PayHero /api/v2/transaction-status)
      const maxAttempts = 15;
      let attempt = 0;

      const pollVerify = async (): Promise<void> => {
        attempt++;
        try {
          if (typeof navigator !== "undefined" && navigator.onLine === false) {
            setIsProcessing(false);
            setIsVerificationDelayed(true);
            setPaymentPendingNotice(CUSTOMER_MESSAGES.network);
            notify.warning(CUSTOMER_MESSAGES.network);
            return;
          }

          const { data: dbOrder } = await supabase
            .from('orders')
            .select('*')
            .eq('id', currentOrderId)
            .maybeSingle();

          if (dbOrder?.payment_status === 'success') {
            const { data: orderItems } = await supabase.from('order_items').select('*').eq('order_id', currentOrderId);
            setConfirmedOrder({
              success: true,
              status: 'paid',
              orderId: currentOrderId,
              order: dbOrder,
              mpesaReceiptNumber: dbOrder.mpesa_receipt_number || undefined,
              payheroReference: dbOrder.payhero_reference || authoritativeHeroRef || undefined,
              items: orderItems || []
            });
            setIsProcessing(false);
            setIsSuccess(true);
            setPaymentError(null);
            setPaymentPendingNotice(null);
            setIsVerificationDelayed(false);
            if (!resumedOrder) clearCart();
            notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
            return;
          }

          const verifyResponse = await fetch('/api/checkout/verify', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${session.access_token}`
            },
            body: JSON.stringify({
              orderId: currentOrderId,
              reference: authoritativeExtRef,
              payheroReference: authoritativeHeroRef
            })
          });

          const verifyData = await verifyResponse.json().catch(() => null);

          if (verifyResponse.status === 401 || verifyData?.errorCode === 'SESSION_EXPIRED') {
            setIsProcessing(false);
            setPaymentError(CUSTOMER_MESSAGES.sessionExpired);
            notify.warning(CUSTOMER_MESSAGES.sessionExpired);
            return;
          }

          if (verifyData?.success && verifyData?.status === 'paid') {
            setConfirmedOrder(verifyData);
            setIsProcessing(false);
            setIsSuccess(true);
            setPaymentError(null);
            setPaymentPendingNotice(null);
            setIsVerificationDelayed(false);
            if (!resumedOrder) clearCart();
            notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
            return;
          }

          if (verifyData?.status === 'cancelled') {
            const cancelMsg = PAYHERO_CUSTOMER_MESSAGES.cancelled;
            setPaymentError(cancelMsg);
            setPaymentPendingNotice(null);
            setIsVerificationDelayed(false);
            setIsProcessing(false);
            setIsSuccess(false);
            notify.error(cancelMsg);
            return;
          }

          if (verifyData?.verificationDelayed) {
            if (attempt < maxAttempts) {
              setLoadingText(PAYHERO_CUSTOMER_MESSAGES.processing);
              await new Promise((resolve) => setTimeout(resolve, 3000));
              return pollVerify();
            }
            setIsProcessing(false);
            setIsSuccess(false);
            setIsVerificationDelayed(true);
            setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
            return;
          }

          if (verifyData?.retryable || verifyData?.status === 'processing' || verifyData?.status === 'pending') {
            if (attempt < maxAttempts) {
              setLoadingText(
                verifyData?.status === 'processing'
                  ? PAYHERO_CUSTOMER_MESSAGES.processing
                  : PAYHERO_CUSTOMER_MESSAGES.pending
              );
              await new Promise((resolve) => setTimeout(resolve, 3000));
              return pollVerify();
            }
            setIsProcessing(false);
            setIsSuccess(false);
            setIsVerificationDelayed(true);
            setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
            return;
          }

          const failMsg = mapPayHeroStatusToCustomerMessage(verifyData?.status || 'failed', verifyData?.errorCode);
          setPaymentError(failMsg);
          setIsVerificationDelayed(false);
          setIsProcessing(false);
          setIsSuccess(false);
          notify.error(failMsg);
        } catch (pollErr: any) {
          logClientDeveloperError(pollErr, {
            operation: 'payment_verify',
            orderId: currentOrderId || undefined,
            transactionRef: authoritativeHeroRef || authoritativeExtRef || undefined,
          });
          if (attempt < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 3000));
            return pollVerify();
          }
          setIsProcessing(false);
          setIsSuccess(false);
          setIsVerificationDelayed(true);
          setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
        }
      };

      // Give buyer 3.5 seconds to receive the STK prompt before the first status check
      await new Promise((resolve) => setTimeout(resolve, 3500));
      await pollVerify();
    } catch (err: any) {
      const normalized = logClientDeveloperError(err, {
        operation: 'order_create',
        orderId: activePendingOrderId || undefined,
      });
      setPaymentError(normalized.customerMessage);
      notify.error(normalized.customerMessage);
      setIsProcessing(false);
    }
  };

  const handleCheckPendingStatus = async () => {
    if (!activePendingOrderId) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      notify.warning(CUSTOMER_MESSAGES.network);
      return;
    }

    setIsProcessing(true);
    setLoadingText(CUSTOMER_MESSAGES.paymentPending);
    try {
      const { data: { session }, error: sessionErr } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (sessionErr || !token) {
        notify.warning(CUSTOMER_MESSAGES.sessionExpired);
        setIsProcessing(false);
        return;
      }

      const { data: dbOrder } = await supabase
        .from('orders')
        .select('*')
        .eq('id', activePendingOrderId)
        .maybeSingle();

      if (dbOrder?.payment_status === 'success') {
        const { data: orderItems } = await supabase.from('order_items').select('*').eq('order_id', activePendingOrderId);
        setConfirmedOrder({
          success: true,
          status: 'paid',
          orderId: activePendingOrderId,
          order: dbOrder,
          mpesaReceiptNumber: dbOrder.mpesa_receipt_number || undefined,
          payheroReference: dbOrder.payhero_reference || undefined,
          items: orderItems || []
        });
        setIsProcessing(false);
        setIsSuccess(true);
        setPaymentError(null);
        setPaymentPendingNotice(null);
        setIsVerificationDelayed(false);
        if (!resumedOrder) clearCart();
        notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
        return;
      }

      const verifyRes = await fetch('/api/checkout/verify', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          orderId: activePendingOrderId,
          reference: activePaymentReference || dbOrder?.payment_reference || '',
          payheroReference: activePayheroReference || dbOrder?.payhero_reference || ''
        })
      });

      const verifyData = await verifyRes.json().catch(() => ({}));
      if (verifyRes.status === 401 || verifyData?.errorCode === 'SESSION_EXPIRED') {
        setIsProcessing(false);
        notify.warning(CUSTOMER_MESSAGES.sessionExpired);
        return;
      }

      if (verifyData?.success && verifyData?.status === 'paid') {
        setConfirmedOrder(verifyData);
        setIsProcessing(false);
        setIsSuccess(true);
        setPaymentError(null);
        setPaymentPendingNotice(null);
        setIsVerificationDelayed(false);
        if (!resumedOrder) clearCart();
        notify.success(PAYHERO_CUSTOMER_MESSAGES.successful);
        return;
      }

      if (verifyData?.verificationDelayed) {
        setIsProcessing(false);
        setIsVerificationDelayed(true);
        setPaymentPendingNotice(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
        notify.info(PAYHERO_CUSTOMER_MESSAGES.verificationDelayed);
        return;
      }

      if (verifyData?.retryable || verifyData?.status === 'processing' || verifyData?.status === 'pending') {
        setIsProcessing(false);
        setIsVerificationDelayed(false);
        const msg = mapPayHeroStatusToCustomerMessage(verifyData?.status || 'pending');
        setPaymentPendingNotice(msg);
        notify.info(msg);
        return;
      }

      setPaymentPendingNotice(null);
      setIsVerificationDelayed(false);
      setPaymentError(mapPayHeroStatusToCustomerMessage(verifyData?.status || 'failed', verifyData?.errorCode));
      setIsProcessing(false);
    } catch (e: any) {
      setIsProcessing(false);
      notifyAppError(e, {
        operation: 'payment_verify',
        orderId: activePendingOrderId,
        fallbackMessage: PAYHERO_CUSTOMER_MESSAGES.verificationDelayed,
      });
    }
  };

  const getSubtotal = (priceStr: string, qty: number) => {
    const numPrice = parseFloat(String(priceStr).replace(/[^0-9.]/g, '')) || 0;
    return (numPrice * qty).toLocaleString();
  };


  const getReceiptData = (): OrderReceiptData | null => {
    if (!confirmedOrder) return null;
    const { order, profile, items: orderItems } = confirmedOrder;
    if (!order) return null;
    
    // Attempt to parse notes for delivery info
    let location = shippingDetails.location || "Nairobi, Westlands";
    let address = shippingDetails.fullAddress || "Spring Valley Estate, Peponi Road";
    let orderNumberFromNotes = "";
    let deliveryMethodVal = deliveryMethod || 'standard';
    let parsedContact: any = null;
    let parsedShipping: any = null;
    
    try {
      if (order.notes) {
        const parsed = typeof order.notes === 'string' ? JSON.parse(order.notes) : order.notes;
        if (parsed.shippingDetails) {
          parsedShipping = parsed.shippingDetails;
          location = parsedShipping.location || location;
          address = parsedShipping.fullAddress || address;
          if (parsedShipping.deliveryMethod) {
            deliveryMethodVal = parsedShipping.deliveryMethod;
          }
        }
        if (parsed.deliveryMethod) {
          deliveryMethodVal = parsed.deliveryMethod;
        }
        if (parsed.contactDetails) {
          parsedContact = parsed.contactDetails;
        }
        if (parsed.orderNumber) {
          orderNumberFromNotes = parsed.orderNumber;
        }
      }
    } catch(e){}

    const cName =
      parsedContact?.fullName ||
      parsedShipping?.recipientName ||
      shippingDetails.recipientName ||
      contactDetails.fullName ||
      (profile ? `${profile.first_name || ''} ${profile.last_name || ''}`.trim() : '') ||
      profile?.full_name ||
      "Valued Customer";

    const cPhone =
      parsedContact?.userPhone ||
      parsedShipping?.recipientPhone ||
      shippingDetails.recipientPhone ||
      contactDetails.userPhone ||
      profile?.phone ||
      profile?.phone_number ||
      userPhone ||
      "N/A";

    const cEmail =
      parsedContact?.userEmail ||
      contactDetails.userEmail ||
      user?.email ||
      profile?.email ||
      userEmail ||
      "";

    // Products list from Supabase order_items or in-memory items
    const itemsList = (orderItems && Array.isArray(orderItems) && orderItems.length > 0)
      ? orderItems.map((i: any) => {
          const cartMatch = items.find(
            (c) =>
              (i.product_id && c.id === i.product_id) ||
              (i.product_name && c.name?.toLowerCase() === String(i.product_name).toLowerCase())
          );
          return {
            product_name: i.product_name || i.name || 'Product',
            quantity: Number(i.quantity) || 1,
            unit_price: Number(i.unit_price) || 0,
            total_price: Number(i.total_price || (i.unit_price * i.quantity)) || 0,
            product_image: i.product_image || i.image_url || cartMatch?.image_url || ''
          };
        })
      : items.map(i => ({
          product_name: i.name || 'Product',
          quantity: i.quantity || 1,
          unit_price: Number(i.price) || 0,
          total_price: (Number(i.price) || 0) * (i.quantity || 1),
          product_image: i.image_url || ''
        }));

    const finalSubtotal = Number(order.subtotal ?? subtotal);
    const finalDeliveryFee = Number(order.delivery_fee ?? deliveryFee);
    const finalDiscount = Number(order.discount || order.discount_amount || 0);
    const finalTotal = Number(order.total || order.grand_total || (finalSubtotal + finalDeliveryFee - finalDiscount));

    const authoritativeTxn =
      confirmedOrder.mpesaReceiptNumber ||
      order.mpesa_receipt_number ||
      order.payhero_reference ||
      confirmedOrder.payheroReference ||
      order.payment_reference ||
      confirmedOrder.externalReference ||
      confirmedOrder.reference ||
      `ord_${order.id}`;

    return {
      order_number: order.order_number || orderNumberFromNotes || `ODA-${order.id.split('-')[0].toUpperCase()}`,
      order_id: order.id,
      created_at: order.created_at || new Date().toISOString(),
      customer_name: cName,
      customer_phone: cPhone,
      customer_email: cEmail,
      items: itemsList,
      subtotal: finalSubtotal,
      delivery_fee: finalDeliveryFee,
      discount: finalDiscount,
      grand_total: finalTotal,
      payment_method: order.payment_method || 'M-Pesa (PayHero)',
      payment_status: (confirmedOrder?.success || order.payment_status === 'paid' || order.payment_status === 'PAID' || order.payment_status === 'success') ? "PAID" : (order.payment_status || "PENDING"),
      delivery_location: location,
      delivery_address: address,
      delivery_method: deliveryMethodVal,
      status: order.status || 'processing',
      transaction_id: authoritativeTxn,
      email_sent: true
    };
  };

  const handleDownloadPdf = async () => {
    const receiptData = getReceiptData();
    if (!receiptData) return;
    setIsDownloadingPdf(true);
    try {
      notify.loading("Generating digital receipt PDF...", { id: "pdf-gen" });
      const success = await downloadDigitalReceiptPdf(
        "receipt-printable-container",
        receiptData,
        `ODA-Market-Receipt-${receiptData.order_number}.pdf`
      );
      if (success) {
        notify.success("Digital receipt downloaded.", { id: "pdf-gen" });
      } else {
        notify.error("We couldn't generate your PDF receipt. Please try again or use Print.", { id: "pdf-gen" });
      }
    } catch (err) {
      notifyAppError(err, {
        operation: "general",
        toastId: "pdf-gen",
        fallbackMessage: "We couldn't download your PDF receipt. Please try again.",
      });
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const handlePrintReceipt = () => {
    try {
      notify.info("Preparing your receipt for printing...");
      setTimeout(() => {
        window.print();
      }, 250);
    } catch (err) {
      notifyAppError(err, {
        operation: "general",
        fallbackMessage: "We couldn't start printing. Please check your print settings.",
      });
    }
  };

  const handleViewOrder = () => {
    const receiptData = getReceiptData();
    if (receiptData?.order_number || receiptData?.order_id) {
      const targetId = receiptData.order_number || receiptData.order_id;
      navigate(`/track-order?id=${encodeURIComponent(targetId)}`);
    } else {
      navigate("/dashboard/orders");
    }
  };

  const handleResendReceiptEmail = async () => {
    if (!confirmedOrder?.order?.id) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      notify.warning(CUSTOMER_MESSAGES.network);
      return;
    }
    setIsResendingEmail(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (!token) {
        notify.warning(CUSTOMER_MESSAGES.sessionExpired);
        return;
      }
      notify.loading("Sending your digital receipt...", { id: "email-resend" });
      const res = await fetch("/api/checkout/resend-receipt-email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ orderId: confirmedOrder.order.id })
      });
      let data: any = null;
      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        try {
          data = await res.json();
        } catch {
          // Fallback handled below
        }
      }
      if (res.ok && data?.success) {
        setEmailStatusMessage(`Receipt sent to ${data.recipient || "your email"}`);
        notify.success(`Digital receipt sent to ${data.recipient || "your email"}.`, { id: "email-resend" });
      } else {
        const normalized = normalizeError(
          { message: data?.error, code: data?.errorCode, status: res.status },
          { operation: "notification", httpStatus: res.status }
        );
        notify.error(normalized.customerMessage, { id: "email-resend" });
      }
    } catch (err: any) {
      notifyAppError(err, {
        operation: "notification",
        toastId: "email-resend",
        fallbackMessage: CUSTOMER_MESSAGES.general,
      });
    } finally {
      setIsResendingEmail(false);
    }
  };

  const handleWhatsAppImage = async () => {
    setIsGeneratingWA(true);
    try {
      const el = document.getElementById('receipt-printable-container');
      const orderNumber = confirmedOrder?.order?.order_number || 'Order';
      if (el) {
        try {
          const url = await toPng(el, { pixelRatio: 2, backgroundColor: '#FFFDF8' });
          const a = document.createElement('a');
          a.href = url;
          a.download = `ODA-Market-Receipt-${orderNumber}.png`;
          a.click();
        } catch (imgErr) {
          logClientDeveloperError(imgErr, { operation: "general" });
        }
      }

      notify.success("Opening WhatsApp with your receipt...", { duration: 3000 });
      setTimeout(() => {
        const text = `Hello ODA Market, I have completed payment for Order ${orderNumber}. Please find my order receipt details.`;
        const waUrl = getWhatsAppUrl(text);
        const a = document.createElement('a');
        a.href = waUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }, 1000);
    } catch (e) {
      notifyAppError(e, {
        operation: "general",
        fallbackMessage: "We couldn't open WhatsApp right now. Please try again.",
      });
    } finally {
      setIsGeneratingWA(false);
    }
  };

  if (isSuccess) {
    const receiptData = getReceiptData();

    return (
      <div className="min-h-screen bg-[#FAF5EC] py-8 sm:py-12 px-3 sm:px-4 flex flex-col items-center justify-start">
        {receiptData ? (
          <ReceiptPrinterAnimation
            receiptData={receiptData}
            onDownloadPdf={handleDownloadPdf}
            onPrintReceipt={handlePrintReceipt}
            onViewOrder={handleViewOrder}
            onResendEmail={handleResendReceiptEmail}
            onWhatsAppShare={handleWhatsAppImage}
            onContinueShopping={() => navigate("/products")}
            isDownloadingPdf={isDownloadingPdf}
            isResendingEmail={isResendingEmail}
            emailStatusMessage={emailStatusMessage}
          />
        ) : (
          <div className="w-full max-w-[390px] mx-auto p-8 bg-white border border-[#E8DCC9] rounded-2xl shadow-sm text-center font-mono text-xs text-[#6B7280]">
            <div className="w-5 h-5 border-2 border-[#C65A28] border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            Loading receipt data...
          </div>
        )}
      </div>
    );
  }

  if (resumeOrderId && isAuthLoading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-6">
        <div className="w-14 h-14 border-4 border-[#E5E7EB] border-t-[#C65A28] rounded-full animate-spin mb-4" />
        <p className="text-slate-700 font-semibold text-sm">Verifying your ODA Market session...</p>
      </div>
    );
  }

  if (resumeOrderId && !isAuthLoading && !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (resumeOrderId && isLoadingResumedOrder && !isSuccess) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center p-6">
        <div className="w-14 h-14 border-4 border-[#E5E7EB] border-t-[#C65A28] rounded-full animate-spin mb-4" />
        <p className="text-slate-700 font-semibold text-sm">Loading your pending order details...</p>
      </div>
    );
  }

  if (resumeOrderId && resumedOrderError && !isSuccess) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#FFFDF8] border border-[#E5E7EB] rounded-[20px] p-8 text-center shadow-sm">
          <div className="w-12 h-12 rounded-full bg-orange-50 border border-orange-200 text-[#C65A28] flex items-center justify-center mx-auto mb-4">
            <Info className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-bold text-slate-900 mb-2">Order Unavailable</h2>
          <p className="text-sm text-[#6B7280] mb-6">{resumedOrderError}</p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Button onClick={() => navigate("/buyer/dashboard/orders")} className="bg-[#C65A28] hover:bg-[#A0451C] text-white">
              View My Orders
            </Button>
            <Button variant="outline" onClick={() => navigate("/products")}>
              Browse Products
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] pt-8 pb-24 relative">
      
      {/* Loading Overlay */}
      {isProcessing && (
        <div className="fixed inset-0 bg-[#FFFDF8]/90 backdrop-blur-sm z-50 flex flex-col items-center justify-center px-4 text-center">
          <div className="w-20 h-20 border-4 border-[#E5E7EB] border-t-[#C65A28] rounded-full animate-spin mb-6" />
          <h2 className="text-slate-900 font-bold text-[22px] sm:text-[24px] max-w-md mb-2">{loadingText}</h2>
          {(loadingText.includes("PIN") || loadingText.includes("STK") || loadingText.includes("Safaricom")) && (
             <p className="text-[#6B7280] text-[15px] max-w-sm text-center animate-pulse">
               {stkPushSentPhone
                 ? `Look at your phone (${stkPushSentPhone}) for the M-Pesa STK Push popup and enter your M-Pesa PIN.`
                 : "Check your phone for the M-Pesa prompt and enter your PIN to confirm payment."}
             </p>
          )}
        </div>
      )}

      <div className="max-w-[1400px] mx-auto px-4 md:px-6 lg:px-8">
        
        {/* Breadcrumb */}
        <div className="text-[13px] text-[#6B7280] mb-6 flex items-center gap-2">
          <Link to="/" className="hover:text-[slate-900]">{t('nav.home', 'Home')}</Link>
          <span>&gt;</span>
          <Link to="/cart" className="hover:text-[slate-900]">{t('nav.cart', 'Cart')}</Link>
          <span>&gt;</span>
          <span className="text-[slate-900] font-medium">{t('checkout.title', 'Checkout')}</span>
        </div>

        {/* Checkout Progress */}
        <div className="flex flex-col md:flex-row justify-between items-center mb-10 gap-6">
          <div className="flex items-center gap-2 sm:gap-4 w-full md:w-auto overflow-x-auto pb-2 md:pb-0">
            <div className="flex items-center gap-2 shrink-0">
              <div className="w-8 h-8 rounded-full bg-[#C65A28] text-white flex items-center justify-center font-bold text-[14px]">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <span className="text-[slate-900] font-bold text-[15px]">{t('nav.cart', 'Cart')}</span>
            </div>
            <div className="w-8 sm:w-12 h-[2px] bg-[#C65A28] shrink-0" />
            <div className="flex items-center gap-2 shrink-0">
              <div className="w-8 h-8 rounded-full bg-[slate-900] text-white flex items-center justify-center font-bold text-[14px]">
                2
              </div>
              <span className="text-[slate-900] font-bold text-[15px]">{t('checkout.title', 'Checkout')}</span>
            </div>
            <div className="w-8 sm:w-12 h-[2px] bg-[#E5E7EB] shrink-0" />
            <div className="flex items-center gap-2 shrink-0 opacity-50">
              <div className="w-8 h-8 rounded-full bg-[#FFFDF8] border-2 border-[#E5E7EB] text-[#6B7280] flex items-center justify-center font-bold text-[14px]">
                3
              </div>
              <span className="text-[#6B7280] font-bold text-[15px]">{language === 'sw' ? 'Agizo Limekamilika' : 'Order Complete'}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[#C65A28] bg-[#ECFDF5] px-4 py-2 rounded-full border border-[#A7F3D0] shrink-0 self-start md:self-auto">
            <ShieldCheck className="w-5 h-5" />
            <span className="font-bold text-[13px]">{t('cart.secure_checkout', 'Secure Checkout')}</span>
          </div>
        </div>

        <div className="flex flex-col lg:flex-row gap-8">
          {/* Left Column (70%) */}
          <div className="w-full lg:w-[70%] space-y-6">
            
            {resumedOrder && (
              <div className="bg-orange-50 border border-orange-200 rounded-[16px] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-[#C65A28]">Pending Order Payment Reminder</p>
                  <p className="text-slate-900 font-bold text-base mt-0.5">
                    Order {resumedOrder.order_number || resumedOrder.id} &bull; Amount Due: Ksh {effectiveTotal.toLocaleString()}
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Review your details below and click Complete Payment with M-Pesa to finalize your order.
                  </p>
                </div>
                <Link
                  to={`/buyer/dashboard/orders?orderId=${encodeURIComponent(resumedOrder.id)}`}
                  className="text-xs font-semibold text-[#C65A28] hover:underline shrink-0"
                >
                  View in My Orders
                </Link>
              </div>
            )}

            {/* Section 1: Contact Information */}
            <div className="bg-[#FFFDF8] rounded-[20px] shadow-sm border border-[#E5E7EB] p-6 md:p-8">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-[slate-900] font-bold text-[20px]">1. Contact Information</h2>
                {!isEditingContact && (
                  <button 
                    onClick={() => {
                      setEditContactData(contactDetails);
                      setIsEditingContact(true);
                    }}
                    className="text-[#C65A28] font-bold text-[14px] hover:underline"
                  >
                    Edit
                  </button>
                )}
              </div>
              
              {isEditingContact ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="contactFullName">Full Name</Label>
                      <Input 
                        id="contactFullName" 
                        value={editContactData.fullName} 
                        onChange={(e) => setEditContactData({...editContactData, fullName: e.target.value})}
                      />
                    </div>
                    <div>
                      <Label htmlFor="contactPhone">Phone Number</Label>
                      <Input 
                        id="contactPhone" 
                        value={editContactData.userPhone} 
                        onChange={(e) => setEditContactData({...editContactData, userPhone: e.target.value})}
                      />
                    </div>
                    <div className="md:col-span-2">
                      <Label htmlFor="contactEmail">Email (Optional)</Label>
                      <Input 
                        id="contactEmail" 
                        type="email"
                        value={editContactData.userEmail} 
                        onChange={(e) => setEditContactData({...editContactData, userEmail: e.target.value})}
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-3 pt-2">
                    <Button variant="outline" onClick={() => setIsEditingContact(false)}>Cancel</Button>
                    <Button onClick={() => {
                      setContactDetails(editContactData);
                      setIsEditingContact(false);
                    }} className="bg-[#C65A28] hover:bg-[#A0451C] text-white">Save Contact</Button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[#6B7280] text-[13px] font-medium mb-1">Full Name</label>
                    <div className="text-[slate-900] font-semibold text-[15px]">{contactDetails.fullName}</div>
                  </div>
                  <div>
                    <label className="block text-[#6B7280] text-[13px] font-medium mb-1">Phone Number</label>
                    <div className="text-[slate-900] font-semibold text-[15px]">{contactDetails.userPhone}</div>
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-[#6B7280] text-[13px] font-medium mb-1">Email (Optional)</label>
                    <div className="text-[slate-900] font-semibold text-[15px]">{contactDetails.userEmail}</div>
                  </div>
                </div>
              )}
            </div>

            {/* Section 2: Delivery Address */}
            <div className="bg-[#FFFDF8] rounded-[20px] shadow-sm border border-[#E5E7EB] p-6 md:p-8">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-[slate-900] font-bold text-[20px]">2. Delivery Address</h2>
                {!isEditingAddress && (
                  <button 
                    onClick={() => {
                      setEditAddressData(shippingDetails);
                      setIsEditingAddress(true);
                    }}
                    className="text-[#C65A28] font-bold text-[14px] hover:underline"
                  >
                    Change Address
                  </button>
                )}
              </div>
              
              {isEditingAddress ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="recipientName">Recipient Name</Label>
                      <Input 
                        id="recipientName" 
                        value={editAddressData.recipientName} 
                        onChange={(e) => setEditAddressData({...editAddressData, recipientName: e.target.value})}
                      />
                    </div>
                    <div>
                      <Label htmlFor="recipientPhone">Phone Number</Label>
                      <Input 
                        id="recipientPhone" 
                        value={editAddressData.recipientPhone} 
                        onChange={(e) => setEditAddressData({...editAddressData, recipientPhone: e.target.value})}
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="location">Location (City, Area)</Label>
                    <Input 
                      id="location" 
                      value={editAddressData.location} 
                      onChange={(e) => setEditAddressData({...editAddressData, location: e.target.value})}
                    />
                  </div>
                  <div>
                    <Label htmlFor="fullAddress">Full Address (Building, Street)</Label>
                    <Input 
                      id="fullAddress" 
                      value={editAddressData.fullAddress} 
                      onChange={(e) => setEditAddressData({...editAddressData, fullAddress: e.target.value})}
                    />
                  </div>
                  <div className="flex justify-end gap-3 pt-2">
                    <Button variant="outline" onClick={() => setIsEditingAddress(false)}>Cancel</Button>
                    <Button onClick={() => {
                      setShippingDetails(editAddressData);
                      setIsEditingAddress(false);
                    }} className="bg-[#C65A28] hover:bg-[#A0451C] text-white">Save Address</Button>
                  </div>
                </div>
              ) : (
                <div className="bg-[#F8FAFC] rounded-[16px] p-5 border border-[#E5E7EB] flex items-start gap-4">
                  <MapPin className="w-6 h-6 text-[#C65A28] shrink-0 mt-1" />
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3 w-full">
                    <div>
                      <span className="text-[#6B7280] text-[13px] block">Recipient</span>
                      <span className="text-[slate-900] font-semibold text-[15px]">{shippingDetails.recipientName} ({shippingDetails.recipientPhone})</span>
                    </div>
                    <div>
                      <span className="text-[#6B7280] text-[13px] block">Location</span>
                      <span className="text-[slate-900] font-semibold text-[15px]">{shippingDetails.location}</span>
                    </div>
                    <div className="md:col-span-2">
                      <span className="text-[#6B7280] text-[13px] block">Full Address</span>
                      <span className="text-[slate-900] font-semibold text-[15px]">{shippingDetails.fullAddress}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Section 3: Delivery Details */}
            <div className="bg-[#FFFDF8] rounded-[20px] shadow-sm border border-[#E5E7EB] p-6 md:p-8">
              <h2 className="text-[slate-900] font-bold text-[20px] mb-6">3. Delivery Details</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="flex justify-between items-start border-b md:border-b-0 md:border-r border-[#E5E7EB] pb-6 md:pb-0 md:pr-6">
                  <div>
                    <div className="flex items-center gap-2 text-[#6B7280] text-[14px] font-medium mb-2">
                      <Clock className="w-5 h-5" /> Delivery Time
                    </div>
                    <p className="text-[slate-900] font-bold text-[16px]">Tomorrow</p>
                    <p className="text-[#6B7280] text-[14px] mt-1">8:00 AM - 10:00 AM</p>
                  </div>
                  <button className="text-[slate-900] font-bold text-[14px] hover:underline">Change</button>
                </div>
                <div className="flex justify-between items-start">
                  {!isEditingDeliveryMethod ? (
                    <>
                      <div>
                        <div className="flex items-center gap-2 text-[#6B7280] text-[14px] font-medium mb-2">
                          <Truck className="w-5 h-5" /> Delivery Method
                        </div>
                        <p className="text-[slate-900] font-bold text-[16px]">
                          {effectiveDeliveryMethod === 'express' ? 'Express' : effectiveDeliveryMethod === 'pickup' ? 'Pickup' : 'Standard Delivery'}
                        </p>
                        <p className="text-[#6B7280] text-[14px] mt-1">
                          {effectiveDeliveryMethod === 'express' ? 'Estimated Today' : effectiveDeliveryMethod === 'pickup' ? 'Pickup at store' : 'Estimated Tomorrow'}
                        </p>
                      </div>
                      <div className="text-right flex flex-col items-end">
                        <span className={effectiveDeliveryFee > 0 ? "text-[slate-900] font-bold text-[16px] mb-1" : "text-[#C65A28] font-bold text-[16px] mb-1"}>
                          {effectiveDeliveryFee > 0 ? `Ksh ${effectiveDeliveryFee.toLocaleString()}` : "FREE"}
                        </span>
                        {!resumedOrder && (
                          <button 
                            onClick={() => setIsEditingDeliveryMethod(true)}
                            className="text-[slate-900] font-bold text-[14px] hover:underline"
                          >
                            Change
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="w-full space-y-3">
                      <div className="flex justify-between items-center mb-1">
                        <div className="flex items-center gap-2 text-[#6B7280] text-[14px] font-medium">
                          <Truck className="w-5 h-5" /> Select Delivery Method
                        </div>
                        <button 
                          onClick={() => setIsEditingDeliveryMethod(false)}
                          className="text-[#C65A28] font-bold text-[13px] hover:underline"
                        >
                          Done
                        </button>
                      </div>
                      <label className="flex items-start gap-3 cursor-pointer group p-1.5 rounded-lg hover:bg-[#F8FAFC]">
                        <input 
                          type="radio" 
                          name="checkoutDeliveryMethod" 
                          value="standard"
                          checked={deliveryMethod === 'standard'}
                          onChange={() => {
                            setDeliveryMethod('standard');
                            setIsEditingDeliveryMethod(false);
                          }}
                          className="mt-1 text-[#3A2418] dark:text-[#3A2418] placeholder:text-[#8B857D] caret-slate-900" 
                        />
                        <div className="flex-1">
                          <div className="flex justify-between items-center">
                            <span className="text-[slate-900] font-bold text-[14px]">Standard Delivery</span>
                            <span className="text-[#C65A28] font-bold text-[14px]">
                              {computeDynamicDeliveryFee('standard', subtotal) > 0
                                ? `Ksh ${computeDynamicDeliveryFee('standard', subtotal).toLocaleString()}`
                                : 'FREE'}
                            </span>
                          </div>
                          <span className="text-[#6B7280] text-[12px]">Estimated Tomorrow</span>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 cursor-pointer group p-1.5 rounded-lg hover:bg-[#F8FAFC]">
                        <input 
                          type="radio" 
                          name="checkoutDeliveryMethod" 
                          value="express"
                          checked={deliveryMethod === 'express'}
                          onChange={() => {
                            setDeliveryMethod('express');
                            setIsEditingDeliveryMethod(false);
                          }}
                          className="mt-1 text-[#3A2418] dark:text-[#3A2418] placeholder:text-[#8B857D] caret-slate-900" 
                        />
                        <div className="flex-1">
                          <div className="flex justify-between items-center">
                            <span className="text-[slate-900] font-bold text-[14px]">Express</span>
                            <span className="text-[slate-900] font-bold text-[14px]">
                              {computeDynamicDeliveryFee('express', subtotal) > 0
                                ? `Ksh ${computeDynamicDeliveryFee('express', subtotal).toLocaleString()}`
                                : 'FREE'}
                            </span>
                          </div>
                        </div>
                      </label>
                      <label className="flex items-start gap-3 cursor-pointer group p-1.5 rounded-lg hover:bg-[#F8FAFC]">
                        <input 
                          type="radio" 
                          name="checkoutDeliveryMethod" 
                          value="pickup"
                          checked={deliveryMethod === 'pickup'}
                          onChange={() => {
                            setDeliveryMethod('pickup');
                            setIsEditingDeliveryMethod(false);
                          }}
                          className="mt-1 text-[#3A2418] dark:text-[#3A2418] placeholder:text-[#8B857D] caret-slate-900" 
                        />
                        <div className="flex-1">
                          <div className="flex justify-between items-center">
                            <span className="text-[slate-900] font-bold text-[14px]">Pickup</span>
                            <span className="text-[#C65A28] font-bold text-[14px]">
                              {computeDynamicDeliveryFee('pickup', subtotal) > 0
                                ? `Ksh ${computeDynamicDeliveryFee('pickup', subtotal).toLocaleString()}`
                                : 'FREE'}
                            </span>
                          </div>
                        </div>
                      </label>
                    </div>
                  )}
                </div>
                {effectiveDeliveryMethod === 'pickup' && !resumedOrder && pickupPoints.length > 0 && (
                  <div className="pt-4 border-t border-[#E5E7EB]">
                    <label htmlFor="checkout-pickup-hub" className="block text-[13px] font-bold text-[#3A2418] mb-1.5">
                      Select Pickup Point
                    </label>
                    <select
                      id="checkout-pickup-hub"
                      value={selectedPickupPointId}
                      onChange={(e) => setSelectedPickupPointId(e.target.value)}
                      className="w-full h-11 rounded-xl border border-[#E5E7EB] bg-white px-3 text-[14px] text-[#3A2418] focus:outline-none focus:border-[#C65A28]"
                    >
                      {pickupPoints.map((hub) => (
                        <option key={hub.id} value={hub.id}>
                          {hub.name} — {hub.city} ({hub.address})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </div>

            {/* Section 4: Payment Method */}
            <div className="bg-[#FFFDF8] rounded-[20px] shadow-sm border border-[#E5E7EB] p-6 md:p-8">
              <h2 className="text-slate-900 font-bold text-[20px] mb-6">4. Payment Method</h2>
              
              {/* Payment Methods */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
                {/* Premium M-Pesa Card */}
                <div className="border-2 border-[#C65A28] bg-[#ECFDF5] rounded-[16px] p-6 relative cursor-pointer overflow-hidden">
                  <div className="absolute top-0 right-0 bg-[#C65A28] text-white px-3 py-1 rounded-bl-[12px] font-bold text-[12px] flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" /> Selected
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="relative w-14 h-14 shrink-0">
                      <div className="w-full h-full bg-white rounded-[12px] shadow-sm flex items-center justify-center p-1 overflow-hidden">
                        <img
                          src="/assets/aistudio/image_7405f166.png"
                          alt="Safaricom M-Pesa"
                          className="w-full h-full object-contain brightness-[1.11] contrast-[1.06] select-none pointer-events-none"
                        />
                      </div>
                      {FESTIVE_DECORATIONS.enableChristmasLogoHats && (
                        <SantaHatOverlay
                          className="absolute -top-3 -left-2 w-7 h-auto -rotate-[22deg] pointer-events-none select-none z-10 drop-shadow-xs"
                        />
                      )}
                    </div>
                    <div>
                      <h3 className="text-slate-900 font-bold text-[18px]">M-Pesa STK Push</h3>
                      <p className="text-slate-900/70 text-[13px] leading-tight mt-1">Instant Safaricom M-Pesa prompt powered by PayHero</p>
                    </div>
                  </div>
                </div>

                {/* Credit / Debit Card (Coming Soon) */}
                <div className="border border-[#E5E7EB] bg-[#F8FAFC] opacity-75 rounded-[16px] p-6 relative cursor-not-allowed select-none">
                  <div className="absolute top-0 right-0 bg-[#E5E7EB] text-[#6B7280] px-3 py-1 rounded-bl-[12px] font-bold text-[11px] uppercase tracking-wider">
                    Coming Soon
                  </div>
                  <div className="flex items-center gap-4">
                    <div className="w-14 h-14 bg-white rounded-[12px] shadow-sm flex items-center justify-center shrink-0 p-1 overflow-hidden">
                      <img
                        src="/assets/aistudio/image_4d7b2276.png"
                        alt="Mastercard and Visa"
                        className="w-full h-full object-contain select-none pointer-events-none"
                      />
                    </div>
                    <div>
                      <h3 className="text-slate-700 font-bold text-[18px]">Credit / Debit Card</h3>
                      <p className="text-[#6B7280] text-[13px] leading-tight mt-1">Visa, Mastercard &amp; Verve</p>
                    </div>
                  </div>
                </div>
              </div>

              {/* M-Pesa Phone Number Input */}
              <div className="mb-5 bg-[#F8FAFC] border border-[#E5E7EB] rounded-[14px] p-4 sm:p-5">
                <Label htmlFor="mpesaPhoneInput" className="text-slate-900 font-semibold text-[14px] mb-1.5 block">
                  M-Pesa Phone Number (for STK Push)
                </Label>
                <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
                  <Input
                    id="mpesaPhoneInput"
                    type="tel"
                    inputMode="tel"
                    placeholder="e.g. 0712345678 or 254712345678"
                    value={mpesaPhone}
                    onChange={(e) => {
                      setMpesaPhone(e.target.value);
                      if (mpesaPhoneError) setMpesaPhoneError(null);
                    }}
                    className={`bg-white text-slate-900 font-medium ${mpesaPhoneError ? "border-rose-500 focus:border-rose-600" : ""}`}
                  />
                  {(() => {
                    const check = mpesaPhone.trim() ? normalizeKenyanPhone(mpesaPhone) : null;
                    if (check?.valid) {
                      return (
                        <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-lg shrink-0">
                          Ready: +{check.normalized}
                        </span>
                      );
                    }
                    return null;
                  })()}
                </div>
                {mpesaPhoneError ? (
                  <p className="text-xs text-rose-600 font-medium mt-1.5">{mpesaPhoneError}</p>
                ) : (
                  <p className="text-xs text-[#6B7280] mt-1.5">
                    Enter the Safaricom M-Pesa number that should receive the payment prompt (supports 07..., 01..., +254..., or 254...).
                  </p>
                )}
              </div>

              {/* Blue Info Box */}
              <div className="bg-[#EFF6FF] border border-[#BFDBFE] rounded-[12px] p-4 flex items-start gap-3">
                <Info className="w-5 h-5 text-[#3B82F6] shrink-0 mt-0.5" />
                <p className="text-[#1E3A8A] text-[14px] leading-relaxed">
                  You will receive an M-Pesa STK Push notification directly on your phone after clicking Pay. Enter your M-Pesa PIN to complete the transaction securely.
                </p>
              </div>
            </div>

            {/* Section 5: Optional Notes */}
            <div className="bg-[#FFFDF8] rounded-[20px] shadow-sm border border-[#E5E7EB] p-6 md:p-8">
              <h2 className="text-[slate-900] font-bold text-[18px] mb-4">5. Optional Notes</h2>
              <textarea 
                placeholder="Delivery Instructions (e.g., Leave at the door, call before arriving...)" 
                className="w-full h-[120px] p-4 bg-[#F8FAFC] border border-[#E5E7EB] rounded-[12px] outline-none focus:border-[slate-900] transition-colors resize-none text-[14px] text-[#3A2418] dark:text-[#3A2418] placeholder:text-[#8B857D] caret-slate-900"
              />
            </div>

            {/* Payment Pending Notice Banner for Asynchronous M-Pesa clearance */}
            {paymentPendingNotice && (
              <div className="bg-amber-50 border border-amber-200 rounded-[16px] p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-amber-900 shadow-sm">
                <div className="flex items-start gap-3">
                  <Clock className="w-5 h-5 text-amber-600 shrink-0 mt-0.5 animate-spin" />
                  <div className="text-sm">
                    <p className="font-semibold text-amber-950 mb-1">M-Pesa Authorization Pending</p>
                    <p className="text-amber-800 leading-relaxed">{paymentPendingNotice}</p>
                    <p className="text-xs text-amber-700 font-medium mt-1">
                      ⚠️ Do NOT pay again if your M-Pesa balance was already deducted. Your order will confirm automatically.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCheckPendingStatus}
                  disabled={isProcessing}
                  className="shrink-0 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-semibold text-xs rounded-lg transition-colors flex items-center gap-1.5 shadow-sm"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isProcessing ? 'animate-spin' : ''}`} />
                  Check Status
                </button>
              </div>
            )}

            {/* Payment Error Banner if verification definitely failed */}
            {paymentError && !paymentPendingNotice && (
              <div className="bg-rose-50 border border-rose-200 rounded-[16px] p-4 flex items-start gap-3 text-rose-800">
                <Info className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div className="flex-1 text-sm">
                  <p className="font-semibold mb-1">Payment Unsuccessful</p>
                  <p className="text-rose-700">{paymentError}</p>
                  <p className="text-xs text-rose-600 mt-2">
                    Your items are safely retained. Click below to retry payment securely.
                  </p>
                </div>
              </div>
            )}

            {/* Place Order or Check Status Button */}
            {paymentPendingNotice ? (
              <div className="space-y-3">
                <button
                  onClick={handleCheckPendingStatus}
                  disabled={isProcessing}
                  className="w-full h-[64px] bg-amber-600 hover:bg-amber-700 text-white rounded-[16px] font-bold text-[18px] flex items-center justify-center gap-3 transition-colors shadow-lg shadow-amber-600/20 hover:scale-[1.01] transform duration-300 disabled:opacity-70 disabled:hover:scale-100"
                >
                  <RefreshCw className={`w-6 h-6 ${isProcessing ? 'animate-spin' : ''}`} /> Check M-Pesa Payment Status
                </button>
                {!isVerificationDelayed && (
                  <div className="text-center">
                    <button
                      onClick={() => {
                        setPaymentPendingNotice(null);
                        setPaymentError(null);
                        handlePlaceOrder(true);
                      }}
                      className="text-xs text-[#6B7280] hover:text-[#C65A28] underline transition-colors"
                    >
                      Didn&apos;t receive STK prompt? Start a fresh M-Pesa payment
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button 
                onClick={() => handlePlaceOrder(false)}
                disabled={displayItems.length === 0 || isProcessing}
                className="w-full h-[64px] bg-[#C65A28] hover:bg-[#A0451C] text-white rounded-[16px] font-bold text-[20px] flex items-center justify-center gap-3 transition-colors shadow-lg shadow-[#C65A28]/20 hover:scale-[1.01] transform duration-300 disabled:opacity-70 disabled:hover:scale-100"
              >
                <Lock className="w-6 h-6" /> {resumedOrder ? "Complete Payment with M-Pesa" : activePendingOrderId ? "Retry Payment with M-Pesa" : "Place Order with M-Pesa"}
              </button>
            )}

          </div>

          {/* Right Column (30%) - Order Summary */}
          <div className="w-full lg:w-[30%] shrink-0">
            <div className="space-y-6 sticky top-[120px]">
              
              {/* Order Summary Card */}
              <div className="bg-[#FFFDF8] rounded-[20px] shadow-sm border border-[#E5E7EB] p-6">
                <h2 className="text-[slate-900] font-bold text-[20px] mb-6">Order Summary</h2>
                
                {/* Product List Mini */}
                <div className="space-y-4 mb-6 max-h-[300px] overflow-y-auto pr-2 custom-scrollbar">
                  {displayItems.map(item => (
                    <div key={item.id} className="flex gap-4">
                      <div className="w-16 h-16 bg-[#F8FAFC] border border-[#E5E7EB] rounded-[12px] shrink-0 p-1 flex items-center justify-center overflow-hidden">
                        <OptimizedImage src={item.image_url} alt={item.name} imgClassName="max-w-full max-h-full object-contain" className="w-full h-full flex items-center justify-center bg-transparent" />
                      </div>
                      <div className="flex-1 min-w-0 flex flex-col justify-center">
                        <h4 className="text-[slate-900] font-semibold text-[13px] line-clamp-2 leading-snug mb-1">{item.name}</h4>
                        <div className="flex justify-between items-center">
                          <span className="text-[#6B7280] text-[12px]">Qty: {item.quantity}</span>
                          <span className="text-[slate-900] font-bold text-[14px]">
                             Ksh {getSubtotal(item.price, item.quantity)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {!resumedOrder && (
                  <div className="mb-6">
                    {appliedCoupon ? (
                      <div className="flex items-center justify-between bg-[#FAF5EC] border border-[#C65A28]/30 rounded-[10px] px-3 py-2.5">
                        <div className="flex items-center gap-2 text-xs font-bold text-[#3A2418]">
                          <Tag className="w-3.5 h-3.5 text-[#C65A28]" />
                          <span>{appliedCoupon.code}</span>
                          <span className="text-[#C65A28]">
                            ({appliedCoupon.freeShipping
                              ? 'Free Shipping'
                              : `-Ksh ${appliedCoupon.discountAmount.toLocaleString()}`})
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setAppliedCoupon(null);
                            setCoupon('');
                            setCouponError(null);
                          }}
                          className="p-1 text-[#5F5A54] hover:text-[#B94A48]"
                          aria-label="Remove coupon"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex">
                        <input
                          type="text"
                          placeholder="Coupon Code"
                          value={coupon}
                          onChange={(e) => {
                            setCoupon(e.target.value.toUpperCase());
                            if (couponError) setCouponError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void validateAndApplyCoupon(coupon);
                            }
                          }}
                          className="flex-1 h-[44px] px-3 border border-[#E5E7EB] border-r-0 rounded-l-[10px] outline-none focus:border-[#3A2418] transition-colors text-[13px] text-[#3A2418] dark:text-[#3A2418] placeholder:text-[#8B857D] caret-[#3A2418] uppercase"
                        />
                        <button
                          type="button"
                          disabled={isValidatingCoupon || !coupon.trim()}
                          onClick={() => void validateAndApplyCoupon(coupon)}
                          className="h-[44px] px-4 bg-[#3A2418] text-white font-bold text-[13px] rounded-r-[10px] hover:bg-[#3A2418]/90 transition-colors shrink-0 disabled:opacity-60"
                        >
                          {isValidatingCoupon ? '...' : 'Apply'}
                        </button>
                      </div>
                    )}
                    {couponError && (
                      <p className="text-xs text-[#B94A48] font-medium mt-1.5">{couponError}</p>
                    )}
                  </div>
                )}

                <div className="space-y-3 mb-6 border-t border-[#E5E7EB] pt-6">
                  <div className="flex justify-between items-center text-[14px]">
                    <span className="text-[#6B7280]">Subtotal</span>
                    <span className="text-[#3A2418] font-bold tabular-nums">Ksh {effectiveSubtotal.toLocaleString()}</span>
                  </div>
                  {effectiveDiscount > 0 && (
                    <div className="flex justify-between items-center text-[14px]">
                      <span className="text-[#C65A28] font-medium">Discount</span>
                      <span className="text-[#C65A28] font-bold tabular-nums">-Ksh {effectiveDiscount.toLocaleString()}</span>
                    </div>
                  )}
                  <div className="flex justify-between items-center text-[14px]">
                    <span className="text-[#6B7280]">Delivery</span>
                    <span className={effectiveDeliveryFee > 0 ? "text-[#3A2418] font-bold tabular-nums" : "text-[#C65A28] font-bold"}>
                      {effectiveDeliveryFee > 0 ? `Ksh ${effectiveDeliveryFee.toLocaleString()}` : "FREE"}
                    </span>
                  </div>
                  <div className="flex justify-between items-center text-[14px]">
                    <span className="text-[#6B7280]">VAT</span>
                    <span className="text-[#3A2418] font-bold">Included</span>
                  </div>
                </div>

                <div className="border-t border-[#E5E7EB] pt-5 mb-6">
                  <div className="flex justify-between items-end">
                    <span className="text-[#3A2418] font-bold text-[18px]">Total</span>
                    <span className="text-[#C65A28] font-black text-[28px] leading-none tabular-nums">Ksh {effectiveTotal.toLocaleString()}</span>
                  </div>
                </div>

                {effectiveDeliveryFee === 0 ? (
                  <div className="bg-[#ECFDF5] border border-[#A7F3D0] rounded-[12px] p-3 text-center mb-2 flex items-center justify-center gap-2">
                    <PackageCheck className="w-5 h-5 text-[#C65A28]" />
                    <span className="text-[slate-900] font-bold text-[14px]">🎉 You're getting FREE Delivery</span>
                  </div>
                ) : (
                  <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-[12px] p-3 text-center mb-2 flex items-center justify-center gap-2">
                    <Truck className="w-5 h-5 text-[#C65A28]" />
                    <span className="text-[slate-900] font-bold text-[14px]">⚡ Express Delivery (Ksh {effectiveDeliveryFee.toLocaleString()})</span>
                  </div>
                )}
              </div>

              {/* Trust Badges */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-[#FFFDF8] rounded-[12px] border border-[#E5E7EB] p-3 flex flex-col items-center justify-center text-center gap-2">
                  <Lock className="w-6 h-6 text-[#6B7280]" />
                  <span className="text-[slate-900] font-bold text-[12px]">Secure Payments</span>
                </div>
                <div className="bg-[#FFFDF8] rounded-[12px] border border-[#E5E7EB] p-3 flex flex-col items-center justify-center text-center gap-2">
                  <Truck className="w-6 h-6 text-[#6B7280]" />
                  <span className="text-[slate-900] font-bold text-[12px]">Fast Delivery</span>
                </div>
                <div className="bg-[#FFFDF8] rounded-[12px] border border-[#E5E7EB] p-3 flex flex-col items-center justify-center text-center gap-2">
                  <RotateCcw className="w-6 h-6 text-[#6B7280]" />
                  <span className="text-[slate-900] font-bold text-[12px]">Easy Returns</span>
                </div>
                <div className="bg-[#FFFDF8] rounded-[12px] border border-[#E5E7EB] p-3 flex flex-col items-center justify-center text-center gap-2">
                  <Headphones className="w-6 h-6 text-[#6B7280]" />
                  <span className="text-[slate-900] font-bold text-[12px]">24/7 Support</span>
                </div>
              </div>

            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
