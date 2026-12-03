import React, { useState } from 'react';
import { format } from 'date-fns';
import { Package } from 'lucide-react';

export interface OrderReceiptItem {
  product_name: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  product_image?: string;
}

export interface OrderReceiptData {
  order_number: string;
  order_id?: string;
  created_at: string;
  subtotal: number;
  delivery_fee?: number;
  discount?: number;
  grand_total: number;
  payment_method: string;
  payment_status: string;
  status: string;
  customer_name: string;
  customer_phone: string;
  customer_email?: string;
  delivery_location: string;
  delivery_address: string;
  delivery_method?: string;
  items: OrderReceiptItem[];
  transaction_id?: string;
  email_sent?: boolean;
}

export interface OrderReceiptProps {
  order: OrderReceiptData;
  id?: string;
  className?: string;
  showPaidStamp?: boolean;
  isPaymentVerified?: boolean;
}

const ReceiptItemThumb: React.FC<{ src?: string; name: string }> = ({ src, name }) => {
  const [hasError, setHasError] = useState(false);

  if (!src || hasError) {
    return (
      <div
        className="w-14 h-14 shrink-0 rounded-xl bg-[#FAF5EC] border border-[#EFE7DA] flex items-center justify-center text-[#BA4D1D]"
        aria-hidden="true"
      >
        <Package className="w-5 h-5" />
      </div>
    );
  }

  return (
    <div className="w-14 h-14 shrink-0 rounded-xl bg-[#FAF5EC] border border-[#EFE7DA] overflow-hidden">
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

export const OrderReceipt: React.FC<OrderReceiptProps> = ({
  order,
  id = 'receipt-printable-container',
  className = '',
  isPaymentVerified = true
}) => {
  const formattedDate = React.useMemo(() => {
    if (!order.created_at) return format(new Date(), 'dd/MM/yyyy');
    try {
      return format(new Date(order.created_at), 'dd/MM/yyyy');
    } catch {
      return format(new Date(), 'dd/MM/yyyy');
    }
  }, [order.created_at]);

  const deliveryFee = Number(order.delivery_fee || 0);
  const discount = Number(order.discount || 0);
  const itemsList = order.items || [];
  const hasMultipleItems = itemsList.length > 1;
  const deliveryWindowLabel =
    order.delivery_method === 'express'
      ? 'Same day (30–60 min)'
      : order.delivery_method === 'pickup'
        ? 'Ready for pickup today'
        : '1–2 business days';

  return (
    <div
      id={id}
      className={`receipt-print-area receipt-ticket-card bg-white text-[#3A2418] w-full max-w-[420px] mx-auto rounded-[20px] px-6 sm:px-8 pt-7 pb-9 shadow-[0_20px_40px_-16px_rgba(58,36,24,0.12)] select-text ${className}`}
    >
      {/* Header Brand & Order Number */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <img
            src="/oda-logo.png.jpeg"
            alt="ODA Market"
            referrerPolicy="no-referrer"
            className="h-5 w-auto object-contain max-w-[110px]"
            onError={(e) => {
              const target = e.currentTarget;
              target.style.display = 'none';
              const sibling = target.nextElementSibling as HTMLElement;
              if (sibling) sibling.style.display = 'inline-flex';
            }}
          />
          <span className="hidden items-baseline font-heading font-bold text-sm tracking-tight" aria-label="ODA Market">
            <span className="text-[#3A2418]">ODA</span>
            <span className="text-[#BA4D1D]">Market</span>
          </span>
        </div>
        <span className="text-xs font-medium text-[#6E665E] tabular-nums">
          #{order.order_number}
        </span>
      </div>

      {/* Centered Title */}
      <div className="mt-5 text-center">
        <h1 className="font-heading text-2xl font-bold leading-tight text-[#3A2418] text-balance">
          Thank you
          <br />
          for your order!
        </h1>
        <p className="mt-2 text-xs text-[#6E665E]">
          {isPaymentVerified ? (
            <>
              <span>Paid via {order.payment_method || 'M-Pesa'}</span>
              {order.transaction_id ? (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="tabular-nums font-medium text-[#3A2418]">
                    Ref {order.transaction_id}
                  </span>
                </>
              ) : null}
            </>
          ) : (
            'Order recorded · Awaiting M-Pesa confirmation'
          )}
        </p>
      </div>

      {/* Dates */}
      <div className="mt-6 space-y-2 text-[13px]">
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-[#6E665E]">Order date</span>
          <span className="font-medium text-[#3A2418] tabular-nums">{formattedDate}</span>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-[#6E665E]">Delivery day</span>
          <span className="font-medium text-[#3A2418]">{deliveryWindowLabel}</span>
        </div>
      </div>

      <div className="border-t border-[#EAE2D6] my-5" />

      {/* Customer & Address */}
      <div className="space-y-2 text-[13px]">
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-[#6E665E]">Name</span>
          <span className="font-medium text-[#3A2418] text-right">{order.customer_name}</span>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-[#6E665E]">Phone</span>
          <span className="font-medium text-[#3A2418] tabular-nums text-right">{order.customer_phone}</span>
        </div>
        <div className="flex items-start justify-between gap-6">
          <span className="text-[#6E665E] shrink-0">Delivery address</span>
          <div className="font-medium text-[#3A2418] text-right leading-snug break-words max-w-[200px]">
            {order.delivery_location ? <div>{order.delivery_location}</div> : null}
            {order.delivery_address ? <div className="text-[#4F433C]">{order.delivery_address}</div> : null}
          </div>
        </div>
      </div>

      <div className="border-t border-[#EAE2D6] my-5" />

      {/* Items */}
      <div className="space-y-3.5">
        {itemsList.length > 0 ? (
          itemsList.map((it, idx) => {
            const lineTotal = it.total_price || (it.unit_price * it.quantity);
            const showDeliveryInline = !hasMultipleItems && idx === itemsList.length - 1;
            return (
              <div key={idx} className={`flex items-start gap-3.5 ${idx > 0 ? 'pt-3 border-t border-[#F3ECE1]' : ''}`}>
                <ReceiptItemThumb src={it.product_image} name={it.product_name} />
                <div className="flex-1 min-w-0 space-y-1 text-[13px]">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[#6E665E] shrink-0">Item</span>
                    <span className="font-semibold text-[#3A2418] text-right break-words">{it.product_name}</span>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[#6E665E] shrink-0">Quantity</span>
                    <span className="font-medium text-[#3A2418] tabular-nums">{it.quantity}</span>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-[#6E665E] shrink-0">Price</span>
                    <span className="font-medium text-[#3A2418] tabular-nums">
                      KSh {Number(lineTotal).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  {showDeliveryInline && (
                    <>
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="text-[#6E665E] shrink-0">Service &amp; delivery</span>
                        <span className="font-medium text-[#3A2418] tabular-nums">
                          {deliveryFee > 0
                            ? `KSh ${deliveryFee.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : 'Free'}
                        </span>
                      </div>
                      {discount > 0 && (
                        <div className="flex items-baseline justify-between gap-3 text-[#3E7D44]">
                          <span className="shrink-0">Discount</span>
                          <span className="font-medium tabular-nums">
                            -KSh {discount.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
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
          <div className="py-2 text-center text-xs text-[#6E665E]">No items recorded</div>
        )}

        {hasMultipleItems && (
          <div className="pt-2 space-y-1.5 text-[13px] border-t border-[#F3ECE1]">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#6E665E]">Subtotal</span>
              <span className="font-medium text-[#3A2418] tabular-nums">
                KSh {Number(order.subtotal).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#6E665E]">Service &amp; delivery</span>
              <span className="font-medium text-[#3A2418] tabular-nums">
                {deliveryFee > 0
                  ? `KSh ${deliveryFee.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : 'Free'}
              </span>
            </div>
            {discount > 0 && (
              <div className="flex items-baseline justify-between gap-3 text-[#3E7D44]">
                <span>Discount</span>
                <span className="font-medium tabular-nums">
                  -KSh {discount.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="border-t border-[#EAE2D6] my-5" />

      {/* Total */}
      <div className="flex items-baseline justify-between gap-4">
        <span className="text-[15px] font-medium text-[#6E665E]">Total</span>
        <span className="text-[19px] font-bold text-[#3A2418] tabular-nums">
          KSh {Number(order.grand_total).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      </div>
    </div>
  );
};
