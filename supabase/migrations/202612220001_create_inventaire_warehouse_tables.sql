-- Inventaire indépendant : deux tables dédiées par dépôt.
-- Les anciennes tables inventaire_test_tickets et les tables de stock ne sont pas modifiées.
DO $$
DECLARE
  warehouse_slug text;
  ticket_table text;
  final_table text;
  ticket_policy text;
  final_policy text;
BEGIN
  FOREACH warehouse_slug IN ARRAY ARRAY[
    'salle_de_bain',
    'ortum',
    'fouad',
    'tapis',
    'mag_1er_etage',
    'mag_rdc'
  ]
  LOOP
    ticket_table := 'ticket_imprime_' || warehouse_slug;
    final_table := 'tableau_inv_final_' || warehouse_slug;
    ticket_policy := 'inv_admin_all_' || ticket_table;
    final_policy := 'inv_admin_all_' || final_table;

    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id uuid NOT NULL,
        catalog_source text NOT NULL CHECK (catalog_source IN (''products'', ''tapis_products'')),
        product_ref text,
        reference_1 text NOT NULL CHECK (btrim(reference_1) <> ''''),
        product_name text NOT NULL CHECK (btrim(product_name) <> ''''),
        quantity numeric CHECK (quantity IS NULL OR quantity > 0),
        created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        printed_at timestamptz NOT NULL DEFAULT now()
      )',
      ticket_table
    );

    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        product_id uuid NOT NULL,
        catalog_source text NOT NULL CHECK (catalog_source IN (''products'', ''tapis_products'')),
        product_ref text,
        reference_1 text NOT NULL CHECK (btrim(reference_1) <> ''''),
        product_name text NOT NULL CHECK (btrim(product_name) <> ''''),
        quantity numeric NOT NULL CHECK (quantity > 0),
        created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        scanned_at timestamptz NOT NULL DEFAULT now()
      )',
      final_table
    );

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', ticket_table);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', final_table);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', ticket_table);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', final_table);

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = ticket_table AND policyname = ticket_policy
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin())',
        ticket_policy, ticket_table
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = final_table AND policyname = final_policy
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin())',
        final_policy, final_table
      );
    END IF;

    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (created_at DESC)', ticket_table || '_created_at_idx', ticket_table);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (reference_1)', ticket_table || '_reference_1_idx', ticket_table);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (created_at DESC)', final_table || '_created_at_idx', final_table);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (reference_1)', final_table || '_reference_1_idx', final_table);

    EXECUTE format('COMMENT ON TABLE public.%I IS %L', ticket_table, 'Ticket Imprimé — inventaire séparé pour ce dépôt.');
    EXECUTE format('COMMENT ON TABLE public.%I IS %L', final_table, 'Tableau Inv Final — inventaire scanné séparé pour ce dépôt.');
  END LOOP;
END $$;