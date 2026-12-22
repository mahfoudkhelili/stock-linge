-- Respect the existing per-account page permission for Inventaire.
-- Active users only gain access when an admin explicitly enables page_permissions.inventaire.
DO $$
DECLARE
  warehouse_slug text;
  target_table text;
  policy_name text;
  table_name text;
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
    FOREACH table_name IN ARRAY ARRAY[
      'ticket_imprime_' || warehouse_slug,
      'tableau_inv_final_' || warehouse_slug
    ]
    LOOP
      policy_name := 'inv_access_' || table_name;
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'inv_admin_all_' || table_name, table_name);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_name, table_name);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR ALL TO authenticated
         USING (
           public.is_admin()
           OR (
             public.is_active_user()
             AND COALESCE(
               (SELECT (p.page_permissions ->> ''inventaire'')::boolean
                FROM public.profiles p
                WHERE p.id = (SELECT auth.uid())),
               false
             )
           )
         )
         WITH CHECK (
           public.is_admin()
           OR (
             public.is_active_user()
             AND COALESCE(
               (SELECT (p.page_permissions ->> ''inventaire'')::boolean
                FROM public.profiles p
                WHERE p.id = (SELECT auth.uid())),
               false
             )
           )
         )',
        policy_name, table_name
      );
    END LOOP;
  END LOOP;
END $$;