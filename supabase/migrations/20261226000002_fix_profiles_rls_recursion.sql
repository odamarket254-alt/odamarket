-- Hotfix: 20261226000002_fix_profiles_rls_recursion.sql
-- Fixes PostgreSQL 42P17 ("infinite recursion detected in policy for relation \"profiles\"")
-- by moving staff role lookups into a SECURITY DEFINER helper function that safely bypasses RLS.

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

-- Safely drop any self-referencing RLS policies on public.profiles that trigger 42P17 recursion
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

-- Ensure base own-profile policies remain intact after cleanup
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'profiles' AND policyname = 'Users can view own profile'
  ) THEN
    CREATE POLICY "Users can view own profile"
      ON public.profiles FOR SELECT
      TO authenticated
      USING (auth.uid() = id);
  END IF;
END $$;

-- Replace with the non-recursive policy on public.profiles
DROP POLICY IF EXISTS "Admin staff can view all profiles" ON public.profiles;
CREATE POLICY "Admin staff can view all profiles"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (public.is_active_staff());

-- Also ensure notifications admin policy does not trigger recursive profiles lookups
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

-- Also ensure related admin/order policies use the non-recursive helper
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

-- Ensure legacy flash_sale_items.discount_price does not block flash sale item creation
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'flash_sale_items' AND column_name = 'discount_price') THEN
    EXECUTE 'UPDATE public.flash_sale_items SET flash_price = COALESCE(flash_price, discount_price) WHERE flash_price IS NULL';
    BEGIN EXECUTE 'ALTER TABLE public.flash_sale_items ALTER COLUMN discount_price DROP NOT NULL'; EXCEPTION WHEN OTHERS THEN NULL; END;
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

NOTIFY pgrst, 'reload schema';
