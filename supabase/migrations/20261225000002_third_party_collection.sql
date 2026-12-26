-- Migration: 20261225000002_third_party_collection.sql
-- ODA Market — Third-Party Parcel Collection & Representative Verification
-- Stores original buyer and actual collector as strictly separate identities,
-- enforces buyer email authorization before handover, encrypts optional ID numbers,
-- maintains an access/change audit trail, and defines a 90-day sensitive PII retention policy.

-- 1. Third-Party Collection Authorizations (Buyer Email Approval Workflow)
CREATE TABLE IF NOT EXISTS public.third_party_collection_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_reference TEXT NOT NULL,
  buyer_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  pickup_point_id UUID NOT NULL REFERENCES public.pickup_points(id) ON DELETE RESTRICT,
  requested_by_personnel_id UUID NOT NULL REFERENCES public.delivery_personnel(id) ON DELETE RESTRICT,
  requested_by_attendant_name TEXT NOT NULL,

  -- Representative details captured at pickup point
  representative_full_name TEXT NOT NULL,
  representative_phone TEXT NOT NULL,
  representative_id_type TEXT NOT NULL
    CHECK (representative_id_type IN ('national_id', 'passport', 'driving_license', 'alien_id', 'military_id', 'student_id', 'other')),
  representative_id_ciphertext TEXT,
  representative_id_hash TEXT,
  representative_id_masked TEXT,
  relationship_to_buyer TEXT,

  -- Email confirmation security & lifecycle
  approval_token_hash TEXT NOT NULL UNIQUE,
  authorization_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (authorization_status IN ('pending', 'approved', 'declined', 'expired', 'consumed', 'cancelled')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '2 hours'),
  responded_at TIMESTAMPTZ,
  response_ip TEXT,
  response_user_agent TEXT,
  email_sent_at TIMESTAMPTZ,
  email_resend_id TEXT,
  consumed_at TIMESTAMPTZ,

  -- Retention policy (90 days for sensitive encrypted ID / token data)
  retention_purge_after TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
  id_redacted_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_third_party_auth_order_status
  ON public.third_party_collection_authorizations (order_id, authorization_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_third_party_auth_pickup_point
  ON public.third_party_collection_authorizations (pickup_point_id, authorization_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_third_party_auth_buyer
  ON public.third_party_collection_authorizations (buyer_user_id, created_at DESC);

-- 2. Dedicated Third-Party Collection Records (Admin Investigation & Compliance Ledger)
-- Keeps original buyer and actual collector completely separate; order remains owned by original buyer.
CREATE TABLE IF NOT EXISTS public.third_party_collection_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  order_reference TEXT NOT NULL,
  authorization_id UUID NOT NULL REFERENCES public.third_party_collection_authorizations(id) ON DELETE RESTRICT,
  pickup_point_id UUID NOT NULL REFERENCES public.pickup_points(id) ON DELETE RESTRICT,
  pickup_point_name TEXT NOT NULL,
  delivery_personnel_id UUID NOT NULL REFERENCES public.delivery_personnel(id) ON DELETE RESTRICT,
  attendant_name TEXT NOT NULL,

  -- Original Buyer Identity (Order owner remains unchanged)
  original_buyer_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  original_buyer_name TEXT NOT NULL,
  original_buyer_masked_phone TEXT NOT NULL,

  -- Actual Collector Identity
  representative_full_name TEXT NOT NULL,
  representative_phone TEXT NOT NULL,
  representative_id_type TEXT NOT NULL,
  representative_id_masked TEXT,
  representative_id_ciphertext TEXT,
  representative_id_hash TEXT,
  relationship_to_buyer TEXT,

  -- Authorization & Handover Timestamps
  authorization_status TEXT NOT NULL DEFAULT 'approved'
    CHECK (authorization_status IN ('approved', 'declined', 'expired', 'revoked')),
  authorized_at TIMESTAMPTZ NOT NULL,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes TEXT,

  -- Retention & Deletion Policy (sensitive ID ciphertext automatically eligible for redaction after 90 days)
  retention_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
  sensitive_data_redacted_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_third_party_records_order_ref
  ON public.third_party_collection_records (order_reference, collected_at DESC);

CREATE INDEX IF NOT EXISTS idx_third_party_records_rep_name
  ON public.third_party_collection_records (representative_full_name, collected_at DESC);

CREATE INDEX IF NOT EXISTS idx_third_party_records_rep_phone
  ON public.third_party_collection_records (representative_phone, collected_at DESC);

CREATE INDEX IF NOT EXISTS idx_third_party_records_retention
  ON public.third_party_collection_records (retention_expires_at)
  WHERE sensitive_data_redacted_at IS NULL AND representative_id_ciphertext IS NOT NULL;

-- 3. Access & Change Audit Log for Sensitive Third-Party Identity Records
CREATE TABLE IF NOT EXISTS public.third_party_identity_access_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL
    CHECK (action IN (
      'authorization_requested',
      'buyer_approved',
      'buyer_declined',
      'handover_recorded',
      'admin_viewed_records',
      'admin_revealed_id',
      'retention_redacted'
    )),
  record_id UUID,
  order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
  order_reference TEXT,
  details JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_third_party_access_logs_created
  ON public.third_party_identity_access_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_third_party_access_logs_order
  ON public.third_party_identity_access_logs (order_id, created_at DESC);

-- 4. Extend parcel_collection_audits with nullable collection type & separate identity summaries
ALTER TABLE public.parcel_collection_audits
  ADD COLUMN IF NOT EXISTS collection_type TEXT NOT NULL DEFAULT 'original_buyer'
    CHECK (collection_type IN ('original_buyer', 'authorized_representative')),
  ADD COLUMN IF NOT EXISTS authorization_id UUID REFERENCES public.third_party_collection_authorizations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS original_buyer_name TEXT,
  ADD COLUMN IF NOT EXISTS actual_collector_name TEXT,
  ADD COLUMN IF NOT EXISTS actual_collector_phone TEXT;

-- 5. Retention & Sensitive PII Redaction Function (90-day policy)
CREATE OR REPLACE FUNCTION public.purge_expired_third_party_identity_data()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  redacted_records INTEGER := 0;
  redacted_auths INTEGER := 0;
BEGIN
  UPDATE public.third_party_collection_records
  SET
    representative_id_ciphertext = NULL,
    sensitive_data_redacted_at = NOW()
  WHERE retention_expires_at <= NOW()
    AND sensitive_data_redacted_at IS NULL
    AND representative_id_ciphertext IS NOT NULL;
  GET DIAGNOSTICS redacted_records = ROW_COUNT;

  UPDATE public.third_party_collection_authorizations
  SET
    representative_id_ciphertext = NULL,
    id_redacted_at = NOW(),
    updated_at = NOW()
  WHERE retention_purge_after <= NOW()
    AND id_redacted_at IS NULL
    AND representative_id_ciphertext IS NOT NULL;
  GET DIAGNOSTICS redacted_auths = ROW_COUNT;

  UPDATE public.third_party_collection_authorizations
  SET
    authorization_status = 'expired',
    updated_at = NOW()
  WHERE authorization_status = 'pending'
    AND expires_at <= NOW();

  RETURN redacted_records + redacted_auths;
END;
$$;

-- 6. Strict Row Level Security (RLS)
ALTER TABLE public.third_party_collection_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.third_party_collection_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.third_party_identity_access_logs ENABLE ROW LEVEL SECURITY;

-- Authorizations: Admins, the original buyer (read own), and active hub personnel (read hub only)
DROP POLICY IF EXISTS "Admins manage third party authorizations" ON public.third_party_collection_authorizations;
CREATE POLICY "Admins manage third party authorizations"
  ON public.third_party_collection_authorizations FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role::text IN ('admin', 'super_admin', 'manager', 'moderator', 'support_agent')
    )
  );

DROP POLICY IF EXISTS "Buyers view own third party authorizations" ON public.third_party_collection_authorizations;
CREATE POLICY "Buyers view own third party authorizations"
  ON public.third_party_collection_authorizations FOR SELECT
  TO authenticated
  USING (buyer_user_id = auth.uid());

DROP POLICY IF EXISTS "Active hub personnel view hub authorizations" ON public.third_party_collection_authorizations;
CREATE POLICY "Active hub personnel view hub authorizations"
  ON public.third_party_collection_authorizations FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.delivery_personnel dp
      WHERE dp.user_id = auth.uid()
        AND dp.is_approved = true
        AND dp.status = 'active'
        AND dp.pickup_point_id = third_party_collection_authorizations.pickup_point_id
    )
  );

-- Sensitive Collection Records: ONLY authorized Administrators can read
DROP POLICY IF EXISTS "Only admins view third party collection records" ON public.third_party_collection_records;
CREATE POLICY "Only admins view third party collection records"
  ON public.third_party_collection_records FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role::text IN ('admin', 'super_admin', 'manager', 'moderator', 'support_agent')
    )
  );

-- Identity Access Logs: ONLY authorized Administrators can read
DROP POLICY IF EXISTS "Only admins view third party access logs" ON public.third_party_identity_access_logs;
CREATE POLICY "Only admins view third party access logs"
  ON public.third_party_identity_access_logs FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = auth.uid()
        AND profiles.role::text IN ('admin', 'super_admin', 'manager', 'moderator', 'support_agent')
    )
  );

-- 7. Enable Supabase Realtime on third-party authorization & records tables
DO $$
DECLARE
  tables text[] := ARRAY[
    'third_party_collection_authorizations',
    'third_party_collection_records',
    'third_party_identity_access_logs'
  ];
  t text;
BEGIN
  FOR t IN SELECT unnest(tables) LOOP
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL;', t);
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', t);
      END IF;
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
