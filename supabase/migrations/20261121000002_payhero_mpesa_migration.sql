-- Migration: 20261121000002_payhero_mpesa_migration.sql
-- Migrates ODA Market payment tracking from Paystack to PayHero M-Pesa STK Push
-- Preserves all historical orders and existing payment records cleanly.

-- 1. Extend public.orders with PayHero & M-Pesa tracking columns (nullable so historical rows remain intact)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_provider TEXT,
  ADD COLUMN IF NOT EXISTS payhero_reference TEXT,
  ADD COLUMN IF NOT EXISTS checkout_request_id TEXT,
  ADD COLUMN IF NOT EXISTS mpesa_receipt_number TEXT,
  ADD COLUMN IF NOT EXISTS payment_phone TEXT,
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_orders_payhero_reference
  ON public.orders (payhero_reference)
  WHERE payhero_reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_checkout_request_id
  ON public.orders (checkout_request_id)
  WHERE checkout_request_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_unique_mpesa_receipt
  ON public.orders (mpesa_receipt_number)
  WHERE mpesa_receipt_number IS NOT NULL;

-- 2. Dedicated payment_transactions ledger for PayHero STK Push attempts, callbacks, and verification
CREATE TABLE IF NOT EXISTS public.payment_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  payment_provider TEXT NOT NULL DEFAULT 'payhero',
  external_reference TEXT NOT NULL,
  payhero_reference TEXT,
  checkout_request_id TEXT,
  mpesa_receipt_number TEXT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'KES',
  phone_number TEXT NOT NULL,
  customer_name TEXT,
  payment_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'processing', 'successful', 'failed', 'cancelled')),
  result_code TEXT,
  result_description TEXT,
  transaction_date TIMESTAMPTZ,
  raw_initiation_response JSONB,
  raw_callback_payload JSONB,
  raw_status_response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Uniqueness & Idempotency Safeguards
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_tx_external_reference
  ON public.payment_transactions (external_reference);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_tx_payhero_reference
  ON public.payment_transactions (payhero_reference)
  WHERE payhero_reference IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_tx_mpesa_receipt
  ON public.payment_transactions (mpesa_receipt_number)
  WHERE mpesa_receipt_number IS NOT NULL;

-- Prevents more than one verified successful payment transaction per order
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_tx_one_success_per_order
  ON public.payment_transactions (order_id)
  WHERE payment_status = 'successful';

CREATE INDEX IF NOT EXISTS idx_payment_tx_order_created
  ON public.payment_transactions (order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_tx_checkout_request_id
  ON public.payment_transactions (checkout_request_id)
  WHERE checkout_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_tx_status_created
  ON public.payment_transactions (payment_status, created_at DESC);

-- Enable Row Level Security on payment_transactions
ALTER TABLE public.payment_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Buyers can view own payment transactions" ON public.payment_transactions;
CREATE POLICY "Buyers can view own payment transactions"
  ON public.payment_transactions
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = user_id
    OR EXISTS (
      SELECT 1 FROM public.orders
      WHERE orders.id = payment_transactions.order_id
        AND orders.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Admins can view all payment transactions" ON public.payment_transactions;
CREATE POLICY "Admins can view all payment transactions"
  ON public.payment_transactions
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role IN ('admin', 'super_admin', 'moderator', 'support_agent')
    )
  );

-- 3. Create or extend payment_verification_logs for PayHero audit records
CREATE TABLE IF NOT EXISTS public.payment_verification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES public.orders(id) ON DELETE CASCADE,
  payment_reference TEXT,
  payment_provider TEXT DEFAULT 'payhero',
  payhero_reference TEXT,
  mpesa_receipt_number TEXT,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL,
  amount_kobo BIGINT,
  currency TEXT DEFAULT 'KES',
  source TEXT NOT NULL,
  raw_payload JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.payment_verification_logs
  ADD COLUMN IF NOT EXISTS payment_provider TEXT DEFAULT 'payhero',
  ADD COLUMN IF NOT EXISTS payhero_reference TEXT,
  ADD COLUMN IF NOT EXISTS mpesa_receipt_number TEXT;

CREATE INDEX IF NOT EXISTS idx_payment_logs_order_id
  ON public.payment_verification_logs (order_id);

CREATE INDEX IF NOT EXISTS idx_payment_logs_reference
  ON public.payment_verification_logs (payment_reference);

CREATE INDEX IF NOT EXISTS idx_payment_logs_payhero_reference
  ON public.payment_verification_logs (payhero_reference)
  WHERE payhero_reference IS NOT NULL;

ALTER TABLE public.payment_verification_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view payment verification logs" ON public.payment_verification_logs;
CREATE POLICY "Admins can view payment verification logs"
  ON public.payment_verification_logs
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role IN ('admin', 'super_admin', 'moderator', 'support_agent')
    )
  );
