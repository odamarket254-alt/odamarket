-- Migration: 20261225000001_delivery_realtime_rls.sql
-- Enables Supabase Realtime publication on Parcel Pickup & Delivery tables
-- and grants active delivery personnel read visibility on orders assigned to their pickup point.

DO $$
DECLARE
  tables text[] := ARRAY[
    'orders',
    'pickup_points',
    'delivery_personnel',
    'parcel_collection_audits',
    'pickup_verification_attempts'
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

DROP POLICY IF EXISTS "Delivery personnel can view orders at assigned pickup point" ON public.orders;
CREATE POLICY "Delivery personnel can view orders at assigned pickup point"
  ON public.orders FOR SELECT
  TO authenticated
  USING (
    pickup_point_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.delivery_personnel dp
      WHERE dp.user_id = auth.uid()
        AND dp.is_approved = true
        AND dp.status = 'active'
        AND dp.pickup_point_id = orders.pickup_point_id
    )
  );

NOTIFY pgrst, 'reload schema';
