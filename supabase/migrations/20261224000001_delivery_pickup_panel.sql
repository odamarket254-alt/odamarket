-- Migration: 20261224000001_delivery_pickup_panel.sql
-- ODA Market — Parcel Pickup & Delivery Personnel Management Panel
-- Adds pickup_points, delivery_personnel, parcel_collection_audits, pickup_verification_attempts,
-- and extends public.orders with nullable parcel pickup verification & handover tracking columns.

-- 1. Safely extend user_role enum if it exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
    BEGIN
      ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'delivery_personnel';
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END IF;
END $$;

-- 2. Pickup Points (Hubs / Collection Counters)
CREATE TABLE IF NOT EXISTS public.pickup_points (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  city TEXT NOT NULL DEFAULT 'Nairobi',
  address TEXT NOT NULL,
  phone TEXT,
  operating_hours TEXT NOT NULL DEFAULT 'Mon-Sat 8:00 AM - 6:00 PM',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pickup_points_active
  ON public.pickup_points (is_active, city, name);

-- Seed initial default ODA Market Pickup Points (idempotent)
INSERT INTO public.pickup_points (name, code, city, address, phone, operating_hours, is_active)
VALUES
  ('ODA Market Nairobi CBD Hub', 'NRB-CBD-01', 'Nairobi', 'Kimathi Street, Ground Floor Collection Desk, Nairobi', '+254 792 867386', 'Mon-Sat 8:00 AM - 7:00 PM', true),
  ('ODA Market Westlands Pickup Point', 'NRB-WST-02', 'Nairobi', 'Waiyaki Way, Sarit Centre Side Wing, Westlands, Nairobi', '+254 792 867386', 'Mon-Sat 8:30 AM - 6:30 PM', true),
  ('ODA Market Kilimani Collection Desk', 'NRB-KLM-03', 'Nairobi', 'Argwings Kodhek Road, Yaya Arcade Gate B, Kilimani', '+254 792 867386', 'Mon-Sat 8:30 AM - 6:30 PM', true)
ON CONFLICT (code) DO NOTHING;

-- 3. Delivery Personnel & Pickup Point Attendants
CREATE TABLE IF NOT EXISTS public.delivery_personnel (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  employee_code TEXT UNIQUE,
  pickup_point_id UUID REFERENCES public.pickup_points(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'active', 'inactive', 'suspended')),
  is_approved BOOLEAN NOT NULL DEFAULT false,
  suspension_reason TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  last_active_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delivery_personnel_user_id
  ON public.delivery_personnel (user_id);

CREATE INDEX IF NOT EXISTS idx_delivery_personnel_pickup_point
  ON public.delivery_personnel (pickup_point_id, status, is_approved);

-- 4. Extend public.orders with nullable parcel pickup & verification columns
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pickup_point_id UUID REFERENCES public.pickup_points(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pickup_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS pickup_code_salt TEXT,
  ADD COLUMN IF NOT EXISTS pickup_code_ciphertext TEXT,
  ADD COLUMN IF NOT EXISTS pickup_code_issued_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pickup_code_used_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pickup_code_invalidated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pickup_collection_status TEXT DEFAULT 'not_ready'
    CHECK (pickup_collection_status IN ('not_ready', 'ready_for_collection', 'collected', 'cancelled')),
  ADD COLUMN IF NOT EXISTS collected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS collected_by_personnel_id UUID REFERENCES public.delivery_personnel(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS collection_pickup_point_id UUID REFERENCES public.pickup_points(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_unique_pickup_code_hash
  ON public.orders (pickup_code_hash)
  WHERE pickup_code_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_pickup_point_collection
  ON public.orders (pickup_point_id, pickup_collection_status, created_at DESC)
  WHERE pickup_point_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_collected_at
  ON public.orders (collected_at DESC)
  WHERE collected_at IS NOT NULL;

-- 5. Immutable Parcel Collection Audit Log (one collection per order enforced by UNIQUE constraint)
CREATE TABLE IF NOT EXISTS public.parcel_collection_audits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_reference TEXT NOT NULL,
  delivery_personnel_id UUID NOT NULL REFERENCES public.delivery_personnel(id) ON DELETE RESTRICT,
  attendant_name TEXT NOT NULL,
  pickup_point_id UUID NOT NULL REFERENCES public.pickup_points(id) ON DELETE RESTRICT,
  pickup_point_name TEXT NOT NULL,
  verification_method TEXT NOT NULL DEFAULT 'email_pickup_code',
  receiver_name TEXT NOT NULL,
  masked_phone TEXT NOT NULL,
  receiver_identity_confirmed BOOLEAN NOT NULL DEFAULT true,
  notes TEXT,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_parcel_collection_audits_order UNIQUE (order_id)
);

CREATE INDEX IF NOT EXISTS idx_parcel_collection_audits_personnel
  ON public.parcel_collection_audits (delivery_personnel_id, collected_at DESC);

CREATE INDEX IF NOT EXISTS idx_parcel_collection_audits_pickup_point
  ON public.parcel_collection_audits (pickup_point_id, collected_at DESC);

-- Prevent updates or deletes to maintain strict audit immutability
CREATE OR REPLACE FUNCTION public.prevent_parcel_collection_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'parcel_collection_audits records are immutable and cannot be updated or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_parcel_collection_audits_immutable ON public.parcel_collection_audits;
CREATE TRIGGER trg_parcel_collection_audits_immutable
  BEFORE UPDATE OR DELETE ON public.parcel_collection_audits
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_parcel_collection_audit_mutation();

-- 6. Verification Attempt Audit Log (tracks both successful and failed checks)
CREATE TABLE IF NOT EXISTS public.pickup_verification_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_personnel_id UUID REFERENCES public.delivery_personnel(id) ON DELETE SET NULL,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  pickup_point_id UUID REFERENCES public.pickup_points(id) ON DELETE SET NULL,
  submitted_order_ref TEXT,
  submitted_code_masked TEXT,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  outcome TEXT NOT NULL,
  reason TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pickup_verification_attempts_personnel
  ON public.pickup_verification_attempts (delivery_personnel_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pickup_verification_attempts_outcome
  ON public.pickup_verification_attempts (outcome, created_at DESC);

-- 7. Row Level Security Policies (service role bypasses RLS; user-scoped policies restrict browser access)
ALTER TABLE public.pickup_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_personnel ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parcel_collection_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pickup_verification_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active pickup points" ON public.pickup_points;
CREATE POLICY "Public can view active pickup points"
  ON public.pickup_points FOR SELECT
  USING (is_active = true);

DROP POLICY IF EXISTS "Admins can manage pickup points" ON public.pickup_points;
CREATE POLICY "Admins can manage pickup points"
  ON public.pickup_points FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role::text IN ('admin', 'super_admin', 'manager', 'moderator', 'support_agent')
    )
  );

DROP POLICY IF EXISTS "Delivery personnel can view own profile" ON public.delivery_personnel;
CREATE POLICY "Delivery personnel can view own profile"
  ON public.delivery_personnel FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS "Admins can manage delivery personnel" ON public.delivery_personnel;
CREATE POLICY "Admins can manage delivery personnel"
  ON public.delivery_personnel FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role::text IN ('admin', 'super_admin', 'manager', 'moderator', 'support_agent')
    )
  );

DROP POLICY IF EXISTS "Authorized personnel and admins view collection audits" ON public.parcel_collection_audits;
CREATE POLICY "Authorized personnel and admins view collection audits"
  ON public.parcel_collection_audits FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.delivery_personnel dp
      WHERE dp.user_id = auth.uid()
        AND dp.is_approved = true
        AND dp.status = 'active'
        AND dp.pickup_point_id = parcel_collection_audits.pickup_point_id
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role::text IN ('admin', 'super_admin', 'manager', 'moderator', 'support_agent')
    )
  );

DROP POLICY IF EXISTS "Authorized personnel and admins view verification attempts" ON public.pickup_verification_attempts;
CREATE POLICY "Authorized personnel and admins view verification attempts"
  ON public.pickup_verification_attempts FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role::text IN ('admin', 'super_admin', 'manager', 'moderator', 'support_agent')
    )
  );
