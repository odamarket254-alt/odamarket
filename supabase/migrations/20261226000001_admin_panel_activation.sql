-- Migration: 20261226000001_admin_panel_activation.sql
-- ODA Market — Complete Admin Panel Activation (Audit, Settings, Staff RBAC, Finance, Marketing, Coupons, Flash Sales, Realtime)
-- Idempotent migration that preserves all existing tables, data, Delivery Personnel, Third-Party Collections, and PayHero flows.

-- =========================================================================
-- 1. SAFELY EXTEND user_role ENUM & PROFILES STAFF LIFECYCLE COLUMNS
-- =========================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'super_admin'; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'manager'; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'cashier'; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'warehouse_staff'; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'moderator'; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'support_agent'; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'content_manager'; EXCEPTION WHEN OTHERS THEN NULL; END;
    BEGIN ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'delivery_personnel'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
END $$;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS suspended_reason TEXT,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS department TEXT,
  ADD COLUMN IF NOT EXISTS job_title TEXT,
  ADD COLUMN IF NOT EXISTS invited_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS invited_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_status_check' AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_status_check CHECK (status IN ('active', 'inactive', 'suspended'));
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_profiles_role_status
  ON public.profiles (role, status);

-- =========================================================================
-- 2. SETTINGS TABLES (Preserve legacy public.settings + structured store_settings)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  group_name TEXT DEFAULT 'general',
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.store_settings (
  section TEXT PRIMARY KEY,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_public BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS section TEXT,
  ADD COLUMN IF NOT EXISTS config JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'store_settings' AND indexdef ILIKE '%(section)%' AND indexdef ILIKE '%UNIQUE%'
  ) THEN
    CREATE UNIQUE INDEX uq_store_settings_section ON public.store_settings (section);
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

INSERT INTO public.store_settings (section, config, is_public)
VALUES
  ('general', '{
    "store_name": "ODA Market",
    "tagline": "Fresh Groceries & Marketplace Essentials Delivered Fast",
    "currency": "KES",
    "currency_symbol": "KSh",
    "timezone": "Africa/Nairobi",
    "maintenance_mode": false,
    "default_commission_rate": 8.5,
    "vat_rate": 16,
    "prices_include_vat": true
  }'::jsonb, true),
  ('branding', '{
    "logo_url": "",
    "favicon_url": "",
    "primary_color": "#C65A28",
    "accent_color": "#3A2418",
    "hero_badge_text": "WELCOME TO ODA"
  }'::jsonb, true),
  ('contact', '{
    "support_email": "info@odamarket.co.ke",
    "sales_email": "odamarket254@gmail.com",
    "phone": "+254 792 867386",
    "whatsapp": "+254 792 867386",
    "address": "Kimathi Street, Nairobi",
    "city": "Nairobi",
    "country": "Kenya",
    "business_hours": "Mon-Sat 8:00 AM - 8:00 PM"
  }'::jsonb, true),
  ('orders', '{
    "order_prefix": "ODA-",
    "min_order_amount": 0,
    "auto_cancel_unpaid_minutes": 180,
    "enable_coupons": true,
    "enable_flash_sales": true,
    "require_pickup_verification": true,
    "allow_guest_catalog": true
  }'::jsonb, true),
  ('delivery', '{
    "standard_fee": 0,
    "express_fee": 250,
    "pickup_fee": 0,
    "free_delivery_threshold": 5000,
    "enable_standard": true,
    "enable_express": true,
    "enable_pickup": true,
    "estimated_standard_hours": "24-48 hours",
    "estimated_express_hours": "2-4 hours"
  }'::jsonb, true),
  ('payments', '{
    "mpesa_payhero_enabled": true,
    "mpesa_payhero_mode": "live",
    "cash_on_pickup_enabled": false,
    "currency": "KES",
    "require_server_verification": true
  }'::jsonb, false),
  ('notifications', '{
    "notify_admin_new_paid_order": true,
    "notify_buyer_confirmation": true,
    "notify_buyer_status_updates": true,
    "low_stock_threshold_default": 10,
    "enable_sms_alerts": true
  }'::jsonb, false),
  ('email', '{
    "sender_name": "ODA Market",
    "sender_email": "team@odamarket.co.ke",
    "reply_to": "info@odamarket.co.ke",
    "send_welcome_email": true,
    "send_receipt_pdf": true,
    "send_abandoned_reminder": true
  }'::jsonb, false),
  ('security', '{
    "require_login_otp": true,
    "max_login_attempts": 5,
    "session_timeout_minutes": 480,
    "require_third_party_buyer_email_auth": true,
    "audit_retention_days": 365,
    "ip_rate_limit_per_15m": 600
  }'::jsonb, false)
ON CONFLICT (section) DO NOTHING;

-- =========================================================================
-- 3. STAFF ROLES & GRANULAR PERMISSIONS (RBAC)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.staff_roles (
  role_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  hierarchy_level INTEGER NOT NULL DEFAULT 10,
  is_system BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.staff_role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_key TEXT NOT NULL REFERENCES public.staff_roles(role_key) ON DELETE CASCADE,
  module TEXT NOT NULL,
  can_view BOOLEAN NOT NULL DEFAULT false,
  can_create BOOLEAN NOT NULL DEFAULT false,
  can_edit BOOLEAN NOT NULL DEFAULT false,
  can_delete BOOLEAN NOT NULL DEFAULT false,
  can_export BOOLEAN NOT NULL DEFAULT false,
  can_manage_sensitive BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_staff_role_module UNIQUE (role_key, module)
);

CREATE TABLE IF NOT EXISTS public.staff_user_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  module TEXT NOT NULL,
  can_view BOOLEAN NOT NULL DEFAULT false,
  can_create BOOLEAN NOT NULL DEFAULT false,
  can_edit BOOLEAN NOT NULL DEFAULT false,
  can_delete BOOLEAN NOT NULL DEFAULT false,
  can_export BOOLEAN NOT NULL DEFAULT false,
  can_manage_sensitive BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_staff_user_module UNIQUE (user_id, module)
);

INSERT INTO public.staff_roles (role_key, display_name, description, hierarchy_level, is_system)
VALUES
  ('super_admin', 'Super Administrator', 'Full unrestricted system control across all modules, security, and staff roles.', 100, true),
  ('admin', 'Administrator', 'Full operational access across commerce, finance, marketing, and staff administration.', 90, true),
  ('manager', 'Operations Manager', 'Manages orders, inventory, deliveries, marketing campaigns, and daily operations.', 70, true),
  ('cashier', 'Cashier / Payments', 'Handles orders, payment verification, refunds, and financial summaries.', 50, true),
  ('warehouse_staff', 'Warehouse & Inventory', 'Manages stock counts, inventory adjustments, warehouses, and order dispatch.', 50, true),
  ('support_agent', 'Customer Support Agent', 'Handles support tickets, order status tracking, and customer inquiries.', 40, true),
  ('moderator', 'Catalog Moderator', 'Reviews products, categories, customer reviews, and moderation queues.', 40, true),
  ('content_manager', 'Content & Storefront Manager', 'Manages homepage banners, featured sections, and promotional campaigns.', 40, true)
ON CONFLICT (role_key) DO NOTHING;

-- Seed baseline RBAC permission matrix across modules
WITH role_modules AS (
  SELECT r.role_key, m.module
  FROM public.staff_roles r
  CROSS JOIN (
    VALUES
      ('dashboard'), ('orders'), ('products'), ('inventory'), ('customers'),
      ('marketing'), ('flash_sales'), ('finance'), ('staff'), ('delivery'),
      ('support'), ('settings'), ('audit'), ('security')
  ) AS m(module)
)
INSERT INTO public.staff_role_permissions (
  role_key, module, can_view, can_create, can_edit, can_delete, can_export, can_manage_sensitive
)
SELECT
  rm.role_key,
  rm.module,
  CASE
    WHEN rm.role_key IN ('super_admin', 'admin') THEN true
    WHEN rm.role_key = 'manager' AND rm.module NOT IN ('security') THEN true
    WHEN rm.role_key = 'cashier' AND rm.module IN ('dashboard', 'orders', 'finance', 'delivery') THEN true
    WHEN rm.role_key = 'warehouse_staff' AND rm.module IN ('dashboard', 'inventory', 'products', 'orders', 'delivery') THEN true
    WHEN rm.role_key = 'support_agent' AND rm.module IN ('dashboard', 'support', 'orders', 'customers', 'delivery') THEN true
    WHEN rm.role_key = 'moderator' AND rm.module IN ('dashboard', 'products', 'customers', 'support') THEN true
    WHEN rm.role_key = 'content_manager' AND rm.module IN ('dashboard', 'marketing', 'flash_sales', 'products') THEN true
    ELSE false
  END AS can_view,
  CASE
    WHEN rm.role_key IN ('super_admin', 'admin') THEN true
    WHEN rm.role_key = 'manager' AND rm.module NOT IN ('staff', 'audit', 'security', 'settings') THEN true
    WHEN rm.role_key = 'cashier' AND rm.module IN ('orders', 'finance') THEN true
    WHEN rm.role_key = 'warehouse_staff' AND rm.module IN ('inventory', 'products') THEN true
    WHEN rm.role_key = 'support_agent' AND rm.module IN ('support') THEN true
    WHEN rm.role_key = 'content_manager' AND rm.module IN ('marketing', 'flash_sales') THEN true
    ELSE false
  END AS can_create,
  CASE
    WHEN rm.role_key IN ('super_admin', 'admin') THEN true
    WHEN rm.role_key = 'manager' AND rm.module NOT IN ('staff', 'audit', 'security') THEN true
    WHEN rm.role_key = 'cashier' AND rm.module IN ('orders', 'finance') THEN true
    WHEN rm.role_key = 'warehouse_staff' AND rm.module IN ('inventory', 'products', 'orders') THEN true
    WHEN rm.role_key = 'support_agent' AND rm.module IN ('support', 'orders') THEN true
    WHEN rm.role_key = 'moderator' AND rm.module IN ('products', 'customers') THEN true
    WHEN rm.role_key = 'content_manager' AND rm.module IN ('marketing', 'flash_sales', 'products') THEN true
    ELSE false
  END AS can_edit,
  CASE
    WHEN rm.role_key = 'super_admin' THEN true
    WHEN rm.role_key = 'admin' AND rm.module NOT IN ('audit', 'security') THEN true
    WHEN rm.role_key = 'manager' AND rm.module IN ('marketing', 'flash_sales', 'products') THEN true
    ELSE false
  END AS can_delete,
  CASE
    WHEN rm.role_key IN ('super_admin', 'admin', 'manager') THEN true
    WHEN rm.role_key = 'cashier' AND rm.module IN ('orders', 'finance') THEN true
    ELSE false
  END AS can_export,
  CASE
    WHEN rm.role_key = 'super_admin' THEN true
    WHEN rm.role_key = 'admin' AND rm.module NOT IN ('security') THEN true
    ELSE false
  END AS can_manage_sensitive
FROM role_modules rm
ON CONFLICT (role_key, module) DO NOTHING;

-- =========================================================================
-- 4. TAMPER-RESISTANT ADMIN AUDIT LOGS & TRUSTED DB TRIGGERS
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email TEXT,
  actor_name TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  entity_label TEXT,
  status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'denied', 'failed')),
  previous_values JSONB,
  new_values JSONB,
  changed_fields TEXT[],
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  user_agent TEXT,
  source TEXT NOT NULL DEFAULT 'api',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_audit_logs
  ADD COLUMN IF NOT EXISTS actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS actor_email TEXT,
  ADD COLUMN IF NOT EXISTS actor_name TEXT,
  ADD COLUMN IF NOT EXISTS actor_role TEXT,
  ADD COLUMN IF NOT EXISTS action TEXT,
  ADD COLUMN IF NOT EXISTS module TEXT,
  ADD COLUMN IF NOT EXISTS entity_type TEXT,
  ADD COLUMN IF NOT EXISTS entity_id TEXT,
  ADD COLUMN IF NOT EXISTS entity_label TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'success',
  ADD COLUMN IF NOT EXISTS previous_values JSONB,
  ADD COLUMN IF NOT EXISTS new_values JSONB,
  ADD COLUMN IF NOT EXISTS changed_fields TEXT[],
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS ip_address TEXT,
  ADD COLUMN IF NOT EXISTS user_agent TEXT,
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'api',
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
  ON public.admin_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_module
  ON public.admin_audit_logs (module, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor
  ON public.admin_audit_logs (actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_entity
  ON public.admin_audit_logs (entity_type, entity_id);

CREATE OR REPLACE FUNCTION public.prevent_admin_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs records are tamper-resistant and cannot be modified or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON public.admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_admin_audit_log_mutation();

-- Database trigger function capturing direct mutations on critical business tables
CREATE OR REPLACE FUNCTION public.capture_table_audit_log()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id UUID;
  v_actor_email TEXT;
  v_actor_name TEXT;
  v_actor_role TEXT;
  v_module TEXT := COALESCE(TG_ARGV[0], 'system');
  v_entity_id TEXT;
  v_entity_label TEXT;
  v_action TEXT;
  v_prev JSONB := NULL;
  v_next JSONB := NULL;
  v_changed TEXT[] := ARRAY[]::TEXT[];
  v_key TEXT;
BEGIN
  v_actor_id := auth.uid();

  -- When triggered from server-side service role without auth.uid(), let explicit API audit records carry full actor context,
  -- while still logging DB-level mutations on orders/settings/products/flash sales/coupons unless explicitly tagged.
  IF v_actor_id IS NOT NULL THEN
    SELECT
      p.email,
      NULLIF(TRIM(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), ''),
      p.role::text
    INTO v_actor_email, v_actor_name, v_actor_role
    FROM public.profiles p
    WHERE p.id = v_actor_id;
  ELSE
    v_actor_role := 'system';
    v_actor_name := 'System / Server';
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_action := v_module || '.created';
    v_next := to_jsonb(NEW);
    v_entity_id := COALESCE(v_next->>'id', v_next->>'section', v_next->>'role_key');
    v_entity_label := COALESCE(v_next->>'order_number', v_next->>'code', v_next->>'title', v_next->>'name', v_next->>'section', v_entity_id);
  ELSIF TG_OP = 'UPDATE' THEN
    v_prev := to_jsonb(OLD);
    v_next := to_jsonb(NEW);
    v_entity_id := COALESCE(v_next->>'id', v_next->>'section', v_next->>'role_key');
    v_entity_label := COALESCE(v_next->>'order_number', v_next->>'code', v_next->>'title', v_next->>'name', v_next->>'section', v_entity_id);

    -- Skip no-op updates or timestamp-only touches
    FOR v_key IN SELECT jsonb_object_keys(v_next) LOOP
      IF v_key NOT IN ('updated_at', 'last_active_at') AND (v_prev->v_key IS DISTINCT FROM v_next->v_key) THEN
        v_changed := array_append(v_changed, v_key);
      END IF;
    END LOOP;

    IF COALESCE(array_length(v_changed, 1), 0) = 0 THEN
      RETURN NEW;
    END IF;

    -- On profiles, only auto-log role/status/soft-delete governance transitions
    IF TG_TABLE_NAME = 'profiles' THEN
      IF NOT (v_changed && ARRAY['role', 'status', 'is_deleted', 'suspended_at', 'suspended_reason', 'department', 'job_title']) THEN
        RETURN NEW;
      END IF;
    END IF;

    v_action := v_module || '.updated';
  ELSIF TG_OP = 'DELETE' THEN
    v_action := v_module || '.deleted';
    v_prev := to_jsonb(OLD);
    v_entity_id := COALESCE(v_prev->>'id', v_prev->>'section', v_prev->>'role_key');
    v_entity_label := COALESCE(v_prev->>'order_number', v_prev->>'code', v_prev->>'title', v_prev->>'name', v_prev->>'section', v_entity_id);
  END IF;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_email, actor_name, actor_role,
    action, module, entity_type, entity_id, entity_label,
    status, previous_values, new_values, changed_fields, source
  ) VALUES (
    v_actor_id, v_actor_email, v_actor_name, v_actor_role,
    v_action, v_module, TG_TABLE_NAME, v_entity_id, v_entity_label,
    'success', v_prev, v_next, v_changed, 'db_trigger'
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block critical commerce transactions if audit logging encounters an edge error
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_orders ON public.orders;
CREATE TRIGGER trg_audit_orders
  AFTER UPDATE OR DELETE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('orders');

DROP TRIGGER IF EXISTS trg_audit_products ON public.products;
CREATE TRIGGER trg_audit_products
  AFTER INSERT OR UPDATE OR DELETE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('products');

DROP TRIGGER IF EXISTS trg_audit_store_settings ON public.store_settings;
CREATE TRIGGER trg_audit_store_settings
  AFTER INSERT OR UPDATE OR DELETE ON public.store_settings
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('settings');

DROP TRIGGER IF EXISTS trg_audit_profiles_governance ON public.profiles;
CREATE TRIGGER trg_audit_profiles_governance
  AFTER UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('staff');

DROP TRIGGER IF EXISTS trg_audit_staff_role_permissions ON public.staff_role_permissions;
CREATE TRIGGER trg_audit_staff_role_permissions
  AFTER INSERT OR UPDATE OR DELETE ON public.staff_role_permissions
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('staff');

DROP TRIGGER IF EXISTS trg_audit_staff_user_permissions ON public.staff_user_permissions;
CREATE TRIGGER trg_audit_staff_user_permissions
  AFTER INSERT OR UPDATE OR DELETE ON public.staff_user_permissions
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('staff');

-- =========================================================================
-- 5. FINANCE TABLES (Refunds Ledger & Operational Expenses)
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  payment_transaction_id UUID REFERENCES public.payment_transactions(id) ON DELETE SET NULL,
  order_number TEXT,
  mpesa_receipt_number TEXT,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'processed', 'rejected')),
  refund_reference TEXT,
  notes TEXT,
  requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  processed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.payment_refunds
  ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES public.orders(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS payment_transaction_id UUID,
  ADD COLUMN IF NOT EXISTS order_number TEXT,
  ADD COLUMN IF NOT EXISTS mpesa_receipt_number TEXT,
  ADD COLUMN IF NOT EXISTS amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS reason TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS refund_reference TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS requested_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS processed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_payment_refunds_order
  ON public.payment_refunds (order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_refunds_status
  ON public.payment_refunds (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.finance_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('logistics', 'packaging', 'marketing', 'operations', 'staff', 'software', 'utilities', 'other')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  vendor_name TEXT,
  reference_number TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.finance_expenses
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'operations',
  ADD COLUMN IF NOT EXISTS amount NUMERIC(12, 2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS vendor_name TEXT,
  ADD COLUMN IF NOT EXISTS reference_number TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_finance_expenses_date
  ON public.finance_expenses (expense_date DESC, category);

DROP TRIGGER IF EXISTS trg_audit_payment_refunds ON public.payment_refunds;
CREATE TRIGGER trg_audit_payment_refunds
  AFTER INSERT OR UPDATE OR DELETE ON public.payment_refunds
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('finance');

DROP TRIGGER IF EXISTS trg_audit_finance_expenses ON public.finance_expenses;
CREATE TRIGGER trg_audit_finance_expenses
  AFTER INSERT OR UPDATE OR DELETE ON public.finance_expenses
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('finance');

-- =========================================================================
-- 6. MARKETING CAMPAIGNS, COUPONS & REDEMPTIONS
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.marketing_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  campaign_type TEXT NOT NULL DEFAULT 'banner'
    CHECK (campaign_type IN ('banner', 'flyer', 'announcement', 'email', 'social', 'popup')),
  target_segment TEXT NOT NULL DEFAULT 'all'
    CHECK (target_segment IN ('all', 'new_buyers', 'returning_buyers', 'wholesale', 'nairobi')),
  cta_text TEXT,
  cta_link TEXT,
  image_url TEXT,
  badge_text TEXT,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  impressions_count INTEGER NOT NULL DEFAULT 0,
  clicks_count INTEGER NOT NULL DEFAULT 0,
  conversions_count INTEGER NOT NULL DEFAULT 0,
  attributed_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.marketing_campaigns
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS campaign_type TEXT NOT NULL DEFAULT 'banner',
  ADD COLUMN IF NOT EXISTS target_segment TEXT NOT NULL DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS cta_text TEXT,
  ADD COLUMN IF NOT EXISTS cta_link TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS badge_text TEXT,
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS impressions_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clicks_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS conversions_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS attributed_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'marketing_campaigns' AND column_name = 'start_date') THEN
    EXECUTE 'UPDATE public.marketing_campaigns SET starts_at = COALESCE(starts_at, start_date) WHERE starts_at IS NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'marketing_campaigns' AND column_name = 'end_date') THEN
    EXECUTE 'UPDATE public.marketing_campaigns SET ends_at = COALESCE(ends_at, end_date) WHERE ends_at IS NULL';
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.discount_coupons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  description TEXT,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percentage', 'fixed', 'free_shipping')),
  discount_value NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  min_order_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (min_order_amount >= 0),
  max_discount_amount NUMERIC(12, 2),
  usage_limit INTEGER,
  per_user_limit INTEGER DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  target_segment TEXT NOT NULL DEFAULT 'all',
  campaign_id UUID REFERENCES public.marketing_campaigns(id) ON DELETE SET NULL,
  starts_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  is_archived BOOLEAN NOT NULL DEFAULT false,
  total_discount_given NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_attributed_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.discount_coupons
  ADD COLUMN IF NOT EXISTS code TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS discount_type TEXT NOT NULL DEFAULT 'percentage',
  ADD COLUMN IF NOT EXISTS discount_value NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS min_order_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_discount_amount NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS usage_limit INTEGER,
  ADD COLUMN IF NOT EXISTS per_user_limit INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS used_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS target_segment TEXT NOT NULL DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS campaign_id UUID REFERENCES public.marketing_campaigns(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS total_discount_given NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_attributed_revenue NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'discount_coupons' AND column_name = 'start_date') THEN
    EXECUTE 'UPDATE public.discount_coupons SET starts_at = COALESCE(starts_at, start_date) WHERE starts_at IS NULL';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'discount_coupons' AND column_name = 'end_date') THEN
    EXECUTE 'UPDATE public.discount_coupons SET expires_at = COALESCE(expires_at, end_date) WHERE expires_at IS NULL';
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_discount_coupons_code_active
  ON public.discount_coupons (UPPER(code), is_active, is_archived);

CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id UUID NOT NULL REFERENCES public.discount_coupons(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  order_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_coupon_redemption_order UNIQUE (coupon_id, order_id)
);

DROP TRIGGER IF EXISTS trg_audit_marketing_campaigns ON public.marketing_campaigns;
CREATE TRIGGER trg_audit_marketing_campaigns
  AFTER INSERT OR UPDATE OR DELETE ON public.marketing_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('marketing');

DROP TRIGGER IF EXISTS trg_audit_discount_coupons ON public.discount_coupons;
CREATE TRIGGER trg_audit_discount_coupons
  AFTER INSERT OR UPDATE OR DELETE ON public.discount_coupons
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('marketing');

-- =========================================================================
-- 7. FLASH SALES, ATOMIC PROMO STOCK & ORDER PROMO TRACKING
-- =========================================================================
CREATE TABLE IF NOT EXISTS public.flash_sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  badge_text TEXT NOT NULL DEFAULT 'FLASH SALE',
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_flash_sale_dates CHECK (ends_at > starts_at)
);

ALTER TABLE public.flash_sales
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS badge_text TEXT NOT NULL DEFAULT 'FLASH SALE',
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sales' AND column_name = 'name') THEN
    EXECUTE 'UPDATE public.flash_sales SET title = COALESCE(title, name) WHERE title IS NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sales ALTER COLUMN name DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sales' AND column_name = 'start_date') THEN
    EXECUTE 'UPDATE public.flash_sales SET starts_at = COALESCE(starts_at, start_date) WHERE starts_at IS NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sales ALTER COLUMN start_date DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sales' AND column_name = 'start_time') THEN
    EXECUTE 'UPDATE public.flash_sales SET starts_at = COALESCE(starts_at, start_time) WHERE starts_at IS NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sales ALTER COLUMN start_time DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sales' AND column_name = 'end_date') THEN
    EXECUTE 'UPDATE public.flash_sales SET ends_at = COALESCE(ends_at, end_date) WHERE ends_at IS NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sales ALTER COLUMN end_date DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sales' AND column_name = 'end_time') THEN
    EXECUTE 'UPDATE public.flash_sales SET ends_at = COALESCE(ends_at, end_time) WHERE ends_at IS NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sales ALTER COLUMN end_time DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.flash_sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  flash_sale_id UUID NOT NULL REFERENCES public.flash_sales(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  original_price NUMERIC(12, 2) NOT NULL CHECK (original_price > 0),
  flash_price NUMERIC(12, 2) NOT NULL CHECK (flash_price >= 0 AND flash_price < original_price),
  promo_stock_limit INTEGER NOT NULL CHECK (promo_stock_limit >= 1),
  promo_sold_count INTEGER NOT NULL DEFAULT 0 CHECK (promo_sold_count >= 0),
  max_qty_per_order INTEGER NOT NULL DEFAULT 5 CHECK (max_qty_per_order >= 1),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_flash_sale_product UNIQUE (flash_sale_id, product_id)
);

ALTER TABLE public.flash_sale_items
  ADD COLUMN IF NOT EXISTS flash_sale_id UUID REFERENCES public.flash_sales(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.products(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS original_price NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS flash_price NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS promo_stock_limit INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS promo_sold_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_qty_per_order INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sale_items' AND column_name = 'discount_price') THEN
    EXECUTE 'UPDATE public.flash_sale_items SET flash_price = COALESCE(flash_price, discount_price) WHERE flash_price IS NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sale_items ALTER COLUMN discount_price DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sale_items' AND column_name = 'quantity_limit') THEN
    EXECUTE 'UPDATE public.flash_sale_items SET promo_stock_limit = COALESCE(NULLIF(promo_stock_limit, 10), quantity_limit, 10) WHERE quantity_limit IS NOT NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sale_items ALTER COLUMN quantity_limit DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sale_items' AND column_name = 'sold_quantity') THEN
    EXECUTE 'UPDATE public.flash_sale_items SET promo_sold_count = GREATEST(COALESCE(promo_sold_count, 0), COALESCE(sold_quantity, 0)) WHERE sold_quantity IS NOT NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sale_items ALTER COLUMN sold_quantity DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_flash_sales_window
  ON public.flash_sales (is_active, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_flash_sale_items_product
  ON public.flash_sale_items (product_id, flash_sale_id);

DROP TRIGGER IF EXISTS trg_audit_flash_sales ON public.flash_sales;
CREATE TRIGGER trg_audit_flash_sales
  AFTER INSERT OR UPDATE OR DELETE ON public.flash_sales
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('flash_sales');

DROP TRIGGER IF EXISTS trg_audit_flash_sale_items ON public.flash_sale_items;
CREATE TRIGGER trg_audit_flash_sale_items
  AFTER INSERT OR UPDATE OR DELETE ON public.flash_sale_items
  FOR EACH ROW EXECUTE FUNCTION public.capture_table_audit_log('flash_sales');

-- Extend orders and order_items with nullable promo & commission fields
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12, 2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS coupon_code TEXT,
  ADD COLUMN IF NOT EXISTS coupon_id UUID REFERENCES public.discount_coupons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(12, 2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS commission_rate NUMERIC(5, 2);

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS flash_sale_id UUID REFERENCES public.flash_sales(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS flash_sale_item_id UUID REFERENCES public.flash_sale_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS original_unit_price NUMERIC(12, 2);

-- Atomic conditional increment preventing promo stock overselling
CREATE OR REPLACE FUNCTION public.consume_flash_sale_promo_stock(
  p_flash_sale_item_id UUID,
  p_qty INTEGER
)
RETURNS TABLE(success BOOLEAN, remaining_stock INTEGER, promo_sold INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated public.flash_sale_items%ROWTYPE;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 THEN
    RETURN QUERY SELECT false, 0, 0;
    RETURN;
  END IF;

  UPDATE public.flash_sale_items fsi
  SET
    promo_sold_count = fsi.promo_sold_count + p_qty,
    updated_at = NOW()
  FROM public.flash_sales fs
  WHERE fsi.id = p_flash_sale_item_id
    AND fsi.flash_sale_id = fs.id
    AND fsi.is_active = true
    AND fs.is_active = true
    AND NOW() BETWEEN fs.starts_at AND fs.ends_at
    AND (fsi.promo_sold_count + p_qty) <= fsi.promo_stock_limit
  RETURNING fsi.* INTO v_updated;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0, 0;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, GREATEST(0, v_updated.promo_stock_limit - v_updated.promo_sold_count), v_updated.promo_sold_count;
END;
$$;

-- =========================================================================
-- 8. ROW LEVEL SECURITY POLICIES
-- =========================================================================
ALTER TABLE public.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_user_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.finance_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discount_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupon_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.flash_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.flash_sale_items ENABLE ROW LEVEL SECURITY;

-- Non-recursive SECURITY DEFINER helper for checking active staff role without triggering profiles RLS recursion
CREATE OR REPLACE FUNCTION public.is_active_staff(
  allowed_roles TEXT[] DEFAULT ARRAY[
    'super_admin',
    'admin',
    'manager',
    'cashier',
    'warehouse_staff',
    'support_agent',
    'moderator',
    'content_manager'
  ]
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND COALESCE(p.status, 'active') = 'active'
      AND p.role::text = ANY(allowed_roles)
  );
$$;

REVOKE ALL ON FUNCTION public.is_active_staff(TEXT[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_staff(TEXT[]) TO authenticated, anon;

-- Store settings: public sections readable publicly, admin/staff manage via server/RBAC
DROP POLICY IF EXISTS "Public can view public store settings" ON public.store_settings;
CREATE POLICY "Public can view public store settings"
  ON public.store_settings FOR SELECT
  USING (is_public = true);

DROP POLICY IF EXISTS "Staff can view all store settings" ON public.store_settings;
CREATE POLICY "Staff can view all store settings"
  ON public.store_settings FOR SELECT
  TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "Authorized admins manage store settings" ON public.store_settings;
CREATE POLICY "Authorized admins manage store settings"
  ON public.store_settings FOR ALL
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin']))
  WITH CHECK (public.is_active_staff(ARRAY['super_admin', 'admin']));

-- Staff roles & permissions
DROP POLICY IF EXISTS "Staff can read roles and role permissions" ON public.staff_roles;
CREATE POLICY "Staff can read roles and role permissions"
  ON public.staff_roles FOR SELECT
  TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "Staff can read role permissions" ON public.staff_role_permissions;
CREATE POLICY "Staff can read role permissions"
  ON public.staff_role_permissions FOR SELECT
  TO authenticated
  USING (public.is_active_staff());

DROP POLICY IF EXISTS "Staff can read own user permissions" ON public.staff_user_permissions;
CREATE POLICY "Staff can read own user permissions"
  ON public.staff_user_permissions FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_active_staff(ARRAY['super_admin', 'admin'])
  );

-- Audit logs: SELECT only for authorized roles, NO INSERT/UPDATE/DELETE from client roles
DROP POLICY IF EXISTS "Authorized admins view audit logs" ON public.admin_audit_logs;
CREATE POLICY "Authorized admins view audit logs"
  ON public.admin_audit_logs FOR SELECT
  TO authenticated
  USING (
    public.is_active_staff(ARRAY['super_admin', 'admin'])
    OR EXISTS (
      SELECT 1 FROM public.staff_user_permissions sup
      WHERE sup.user_id = auth.uid() AND sup.module = 'audit' AND sup.can_view = true
    )
  );

-- Finance tables
DROP POLICY IF EXISTS "Finance staff view refunds" ON public.payment_refunds;
CREATE POLICY "Finance staff view refunds"
  ON public.payment_refunds FOR SELECT
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'cashier']));

DROP POLICY IF EXISTS "Finance staff view expenses" ON public.finance_expenses;
CREATE POLICY "Finance staff view expenses"
  ON public.finance_expenses FOR SELECT
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'cashier']));

-- Marketing & coupons
DROP POLICY IF EXISTS "Public view active marketing campaigns" ON public.marketing_campaigns;
CREATE POLICY "Public view active marketing campaigns"
  ON public.marketing_campaigns FOR SELECT
  USING (
    (is_active = true AND is_archived = false)
    OR public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'content_manager'])
  );

DROP POLICY IF EXISTS "Staff manage marketing campaigns" ON public.marketing_campaigns;
CREATE POLICY "Staff manage marketing campaigns"
  ON public.marketing_campaigns FOR ALL
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'content_manager']));

DROP POLICY IF EXISTS "Staff view discount coupons" ON public.discount_coupons;
CREATE POLICY "Staff view discount coupons"
  ON public.discount_coupons FOR SELECT
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'cashier', 'content_manager']));

DROP POLICY IF EXISTS "Users view own coupon redemptions" ON public.coupon_redemptions;
CREATE POLICY "Users view own coupon redemptions"
  ON public.coupon_redemptions FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'cashier'])
  );

-- Flash sales: Public reads active flash sales cleanly, admins manage
DROP POLICY IF EXISTS "Public view flash sales" ON public.flash_sales;
CREATE POLICY "Public view flash sales"
  ON public.flash_sales FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Staff manage flash sales" ON public.flash_sales;
CREATE POLICY "Staff manage flash sales"
  ON public.flash_sales FOR ALL
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'content_manager']));

DROP POLICY IF EXISTS "Public view flash sale items" ON public.flash_sale_items;
CREATE POLICY "Public view flash sale items"
  ON public.flash_sale_items FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Staff manage flash sale items" ON public.flash_sale_items;
CREATE POLICY "Staff manage flash sale items"
  ON public.flash_sale_items FOR ALL
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'content_manager']));

-- Broaden admin SELECT visibility on orders, profiles, and payment_transactions to active staff roles
DROP POLICY IF EXISTS "Admin staff can view all orders" ON public.orders;
CREATE POLICY "Admin staff can view all orders"
  ON public.orders FOR SELECT
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'cashier', 'warehouse_staff', 'support_agent', 'moderator']));

DROP POLICY IF EXISTS "Admin staff can update orders" ON public.orders;
CREATE POLICY "Admin staff can update orders"
  ON public.orders FOR UPDATE
  TO authenticated
  USING (public.is_active_staff(ARRAY['super_admin', 'admin', 'manager', 'cashier', 'warehouse_staff', 'support_agent']));

-- Clean up any legacy self-referencing policies on public.profiles to prevent 42P17 recursion
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
      AND (COALESCE(qual, '') ILIKE '%profiles%' OR COALESCE(with_check, '') ILIKE '%profiles%')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles;', pol.policyname);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Admin staff can view all profiles" ON public.profiles;
CREATE POLICY "Admin staff can view all profiles"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (public.is_active_staff());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'notifications') THEN
    DROP POLICY IF EXISTS "Admins have full access to notifications" ON public.notifications;
    CREATE POLICY "Admins have full access to notifications"
      ON public.notifications FOR ALL
      TO authenticated
      USING (public.is_active_staff(ARRAY['super_admin', 'admin']))
      WITH CHECK (public.is_active_staff(ARRAY['super_admin', 'admin']));
  END IF;
END $$;

-- =========================================================================
-- 9. ENABLE SUPABASE REALTIME PUBLICATION FOR ALL ADMIN & STOREFRONT TABLES
-- =========================================================================
DO $$
DECLARE
  rt_tables text[] := ARRAY[
    'store_settings',
    'settings',
    'admin_audit_logs',
    'staff_roles',
    'staff_role_permissions',
    'staff_user_permissions',
    'payment_transactions',
    'payment_refunds',
    'finance_expenses',
    'marketing_campaigns',
    'discount_coupons',
    'flash_sales',
    'flash_sale_items',
    'products',
    'orders',
    'profiles',
    'notifications'
  ];
  t text;
BEGIN
  FOR t IN SELECT unnest(rt_tables) LOOP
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
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

NOTIFY pgrst, 'reload schema';
