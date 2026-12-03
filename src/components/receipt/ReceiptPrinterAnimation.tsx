"use client";

import React, { useState } from "react";
import { format } from "date-fns";
import { motion, useReducedMotion } from "motion/react";
import {
  Download,
  Printer,
  MessageCircle,
  ArrowRight,
  Truck,
  Package,
  Mail,
} from "lucide-react";
import { ReceiptFeedMotion } from "./ReceiptPrinter";
import { OrderReceiptData } from "./OrderReceipt";
import { cn } from "@/helpers/classname-helper";

export interface ReceiptPrinterAnimationProps {
  receiptData: OrderReceiptData;
  onDownloadPdf: () => void;
  onPrintReceipt: () => void;
  onViewOrder: () => void;
  onResendEmail?: () => void;
  onWhatsAppShare?: () => void;
  onContinueShopping: () => void;
  isDownloadingPdf?: boolean;
  isResendingEmail?: boolean;
  emailStatusMessage?: string | null;
  defaultFeedMotion?: ReceiptFeedMotion;
}

const ItemThumbnail: React.FC<{ src?: string; name: string }> = ({
  src,
  name,
}) => {
  const [hasError, setHasError] = useState(false);

  if (!src || hasError) {
    return (
      <div
        className="w-[72px] h-[72px] shrink-0 rounded-xl bg-[#FAF5EC] border border-[#EFE7DA] flex items-center justify-center text-[#BA4D1D]"
        aria-hidden="true"
      >
        <Package className="w-6 h-6 stroke-[1.75]" />
      </div>
    );
  }

  return (
    <div className="w-[72px] h-[72px] shrink-0 rounded-xl bg-[#FAF5EC] border border-[#EFE7DA] overflow-hidden flex items-center justify-center">
      <img
        src={src}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setHasError(true)}
        className="w-full h-full object-cover"
      />
    </div>
  );
};

export const ReceiptPrinterAnimation: React.FC<ReceiptPrinterAnimationProps> = ({
  receiptData,
  onDownloadPdf,
  onPrintReceipt,
  onViewOrder,
  onResendEmail,
  onWhatsAppShare,
  onContinueShopping,
  isDownloadingPdf = false,
  isResendingEmail = false,
  emailStatusMessage = null,
}) => {
  const shouldReduceMotion = useReducedMotion();

  const formattedDate = React.useMemo(() => {
    if (!receiptData.created_at) return format(new Date(), "dd/MM/yyyy");
    try {
      return format(new Date(receiptData.created_at), "dd/MM/yyyy");
    } catch {
      return format(new Date(), "dd/MM/yyyy");
    }
  }, [receiptData.created_at]);

  const deliveryFee = Number(receiptData.delivery_fee || 0);
  const discount = Number(receiptData.discount || 0);
  const isPaymentVerified =
    (receiptData.payment_status || "").toUpperCase() === "PAID" ||
    (receiptData.payment_status || "").toLowerCase() === "success";

  const deliveryWindowLabel =
    receiptData.delivery_method === "express"
      ? "Same day (30–60 min)"
      : receiptData.delivery_method === "pickup"
        ? "Ready for pickup today"
        : "1–2 business days";

  const itemsList = receiptData.items || [];
  const hasMultipleItems = itemsList.length > 1;

  return (
    <div className="w-full flex flex-col items-center justify-start pb-14 px-2 sm:px-4">
      {/* Main Notched Receipt Ticket Card */}
      <motion.div
        initial={shouldReduceMotion ? false : { opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
        className="receipt-ticket-shell w-full max-w-[430px] mx-auto"
      >
        <article
          id="receipt-printable-container"
          className="receipt-ticket-card bg-white rounded-[20px] px-6 sm:px-9 pt-8 pb-10 text-[#3A2418]"
        >
          {/* Top Row: Subtle Brand Lockup & Order Reference */}
          <div className="flex items-center justify-between gap-4 pt-1">
            <div className="flex items-center gap-2 min-w-0">
              <img
                src="/oda-logo.png.jpeg"
                alt="ODA Market"
                referrerPolicy="no-referrer"
                className="h-5 w-auto object-contain max-w-[110px]"
                onError={(e) => {
                  const target = e.currentTarget;
                  target.style.display = "none";
                  const sibling = target.nextElementSibling as HTMLElement;
                  if (sibling) sibling.style.display = "inline-flex";
                }}
              />
              <span
                className="hidden items-baseline font-heading font-bold text-sm tracking-tight"
                aria-label="ODA Market"
              >
                <span className="text-[#3A2418]">ODA</span>
                <span className="text-[#BA4D1D]">Market</span>
              </span>
            </div>

            <span className="text-xs font-medium text-[#6E665E] tabular-nums whitespace-nowrap shrink-0">
              #{receiptData.order_number}
            </span>
          </div>

          {/* Hero Receipt Title */}
          <div className="mt-5 text-center">
            <h1 className="font-heading text-[26px] sm:text-[28px] font-bold leading-[1.18] tracking-tight text-[#3A2418] text-balance">
              Thank you
              <br />
              for your order!
            </h1>
            <p className="mt-2 text-xs text-[#6E665E] leading-relaxed">
              {isPaymentVerified ? (
                <>
                  <span>
                    Paid via {receiptData.payment_method || "M-Pesa"}
                  </span>
                  {receiptData.transaction_id ? (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="tabular-nums font-medium text-[#3A2418]">
                        Ref {receiptData.transaction_id}
                      </span>
                    </>
                  ) : null}
                </>
              ) : (
                "Order recorded · Awaiting M-Pesa confirmation"
              )}
            </p>
          </div>

          {/* Section 1: Order & Delivery Dates */}
          <div className="mt-7 space-y-2.5 text-[13.5px]">
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-[#6E665E]">Order date</span>
              <span className="font-medium text-[#3A2418] tabular-nums text-right">
                {formattedDate}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-[#6E665E]">Delivery day</span>
              <span className="font-medium text-[#3A2418] text-right">
                {deliveryWindowLabel}
              </span>
            </div>
          </div>

          <div className="border-t border-[#EAE2D6] my-5" />

          {/* Section 2: Customer & Delivery Address */}
          <div className="space-y-2.5 text-[13.5px]">
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-[#6E665E] shrink-0">Name</span>
              <span className="font-medium text-[#3A2418] text-right">
                {receiptData.customer_name}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-[#6E665E] shrink-0">Phone</span>
              <span className="font-medium text-[#3A2418] tabular-nums text-right">
                {receiptData.customer_phone}
              </span>
            </div>
            <div className="flex items-start justify-between gap-6">
              <span className="text-[#6E665E] shrink-0">Delivery address</span>
              <div className="font-medium text-[#3A2418] text-right leading-snug break-words max-w-[210px]">
                {receiptData.delivery_location ? (
                  <div>{receiptData.delivery_location}</div>
                ) : null}
                {receiptData.delivery_address ? (
                  <div className="text-[#4F433C]">
                    {receiptData.delivery_address}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <div className="border-t border-[#EAE2D6] my-5" />

          {/* Section 3: Itemized Product List + Service & Delivery */}
          <div className="space-y-4">
            {itemsList.length > 0 ? (
              itemsList.map((it, idx) => {
                const lineTotal =
                  it.total_price || it.unit_price * it.quantity;
                const showDeliveryInline =
                  !hasMultipleItems && idx === itemsList.length - 1;

                return (
                  <div
                    key={idx}
                    className={cn(
                      "flex items-start gap-4",
                      idx > 0 && "pt-3 border-t border-[#F3ECE1]",
                    )}
                  >
                    <ItemThumbnail
                      src={it.product_image}
                      name={it.product_name}
                    />

                    <div className="flex-1 min-w-0 space-y-1.5 text-[13.5px]">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[#6E665E] shrink-0">Item</span>
                        <span className="font-semibold text-[#3A2418] text-right leading-snug break-words">
                          {it.product_name}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[#6E665E] shrink-0">
                          Quantity
                        </span>
                        <span className="font-medium text-[#3A2418] tabular-nums text-right">
                          {it.quantity}
                        </span>
                      </div>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[#6E665E] shrink-0">Price</span>
                        <span className="font-medium text-[#3A2418] tabular-nums text-right">
                          KSh{" "}
                          {Number(lineTotal).toLocaleString("en-KE", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>

                      {showDeliveryInline && (
                        <>
                          <div className="flex items-baseline justify-between gap-3">
                            <span className="text-[#6E665E] shrink-0">
                              Service &amp; delivery
                            </span>
                            <span className="font-medium text-[#3A2418] tabular-nums text-right">
                              {deliveryFee > 0
                                ? `KSh ${deliveryFee.toLocaleString("en-KE", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}`
                                : "Free"}
                            </span>
                          </div>
                          {discount > 0 && (
                            <div className="flex items-baseline justify-between gap-3 text-[#3E7D44]">
                              <span className="shrink-0">Discount</span>
                              <span className="font-medium tabular-nums text-right">
                                -KSh{" "}
                                {discount.toLocaleString("en-KE", {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </span>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="py-2 text-center text-xs text-[#6E665E]">
                No items recorded
              </div>
            )}

            {/* Summary lines underneath when order has multiple items */}
            {hasMultipleItems && (
              <div className="pt-2 space-y-1.5 text-[13.5px] border-t border-[#F3ECE1]">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[#6E665E]">Subtotal</span>
                  <span className="font-medium text-[#3A2418] tabular-nums">
                    KSh{" "}
                    {Number(receiptData.subtotal).toLocaleString("en-KE", {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[#6E665E]">Service &amp; delivery</span>
                  <span className="font-medium text-[#3A2418] tabular-nums">
                    {deliveryFee > 0
                      ? `KSh ${deliveryFee.toLocaleString("en-KE", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}`
                      : "Free"}
                  </span>
                </div>
                {discount > 0 && (
                  <div className="flex items-baseline justify-between gap-3 text-[#3E7D44]">
                    <span>Discount</span>
                    <span className="font-medium tabular-nums">
                      -KSh{" "}
                      {discount.toLocaleString("en-KE", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="border-t border-[#EAE2D6] my-5" />

          {/* Section 4: Grand Total */}
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-[15px] font-medium text-[#6E665E]">
              Total
            </span>
            <span className="text-[20px] font-bold text-[#3A2418] tabular-nums">
              KSh{" "}
              {Number(receiptData.grand_total).toLocaleString("en-KE", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
          </div>

          {/* Section 5: Primary Pill CTA inside Ticket Card */}
          <div className="no-print mt-7 flex justify-center">
            <button
              type="button"
              onClick={onViewOrder}
              className="inline-flex items-center justify-center gap-2.5 rounded-full bg-[#BA4D1D] hover:bg-[#9F3F15] text-white text-sm font-semibold px-7 py-3 min-h-[44px] shadow-[0_10px_22px_-8px_rgba(186,77,29,0.55)] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Track your order</span>
              <Truck className="w-4 h-4 shrink-0" />
            </button>
          </div>
        </article>
      </motion.div>

      {/* Quiet Secondary Utility Actions Below Ticket Card */}
      <div className="no-print w-full max-w-[430px] mt-6 space-y-3">
        <div
          className={cn(
            "grid gap-2.5",
            onWhatsAppShare ? "grid-cols-3" : "grid-cols-2",
          )}
        >
          <button
            type="button"
            onClick={onDownloadPdf}
            disabled={isDownloadingPdf}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 min-h-[42px] rounded-xl bg-white border border-[#E8DCC9] text-[#3A2418] text-xs font-semibold hover:border-[#BA4D1D]/50 hover:bg-[#FFFDF8] active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-[#BA4D1D] shrink-0" />
            <span>{isDownloadingPdf ? "Saving..." : "Download PDF"}</span>
          </button>

          <button
            type="button"
            onClick={onPrintReceipt}
            className="flex items-center justify-center gap-1.5 px-3 py-2.5 min-h-[42px] rounded-xl bg-white border border-[#E8DCC9] text-[#3A2418] text-xs font-semibold hover:border-[#BA4D1D]/50 hover:bg-[#FFFDF8] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5 text-[#BA4D1D] shrink-0" />
            <span>Print</span>
          </button>

          {onWhatsAppShare && (
            <button
              type="button"
              onClick={onWhatsAppShare}
              className="flex items-center justify-center gap-1.5 px-3 py-2.5 min-h-[42px] rounded-xl bg-white border border-[#E8DCC9] text-[#3A2418] text-xs font-semibold hover:border-[#BA4D1D]/50 hover:bg-[#FFFDF8] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
            >
              <MessageCircle className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span>Share</span>
            </button>
          )}
        </div>

        {onResendEmail && (
          <div className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs text-[#6E665E]">
            <span className="inline-flex items-center gap-1.5 truncate">
              <Mail className="w-3.5 h-3.5 text-[#BA4D1D] shrink-0" />
              <span className="truncate">
                {emailStatusMessage ||
                  `Receipt sent to ${receiptData.customer_email || "your email"}`}
              </span>
            </span>
            <button
              type="button"
              onClick={onResendEmail}
              disabled={isResendingEmail}
              className="font-semibold text-[#BA4D1D] hover:underline whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {isResendingEmail ? "Sending..." : "Resend"}
            </button>
          </div>
        )}

        <div className="pt-1 text-center">
          <button
            type="button"
            onClick={onContinueShopping}
            className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-[#BA4D1D] hover:text-[#9F3F15] py-2 px-3 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>Continue shopping</span>
            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>
      </div>
    </div>
  );
};
