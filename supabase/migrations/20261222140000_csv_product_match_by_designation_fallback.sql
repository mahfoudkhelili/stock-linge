CREATE OR REPLACE FUNCTION public.admin_update_csv_product_data(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_rows_received integer := 0;
  v_rows_with_reference_1 integer := 0;
  v_rows_with_pmp integer := 0;
  v_matched_products integer := 0;
  v_reference_1_updated integer := 0;
  v_pmp_updated integer := 0;
  v_unmatched_count integer := 0;
  v_ambiguous_count integer := 0;
  v_unmatched_refs jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Accès réservé à l’administrateur actif.';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'Lignes CSV invalides.';
  END IF;
  v_rows_received := jsonb_array_length(p_rows);
  WITH parsed AS (
    SELECT upper(trim(value->>'product_ref')) AS match_ref,
      lower(regexp_replace(trim(coalesce(value->>'name','')), '[[:space:]]+', ' ', 'g')) AS match_name,
      nullif(trim(value->>'wholesale_price'), '') AS wholesale_price,
      nullif(trim(value->>'retail_price'), '') AS retail_price,
      nullif(trim(value->>'pmp'), '') AS pmp,
      nullif(trim(value->>'reference_1'), '') AS reference_1, ord
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value, ord)
    WHERE nullif(trim(value->>'product_ref'), '') IS NOT NULL
  ), src AS (
    SELECT DISTINCT ON (match_ref) * FROM parsed ORDER BY match_ref, ord DESC
  ), ref_matches AS (
    SELECT p.id, s.* FROM public.products p JOIN src s ON upper(trim(p.product_ref))=s.match_ref
  ), target_name_counts AS (
    SELECT lower(regexp_replace(trim(coalesce(name,'')), '[[:space:]]+', ' ', 'g')) AS match_name,count(*) AS n
    FROM public.products WHERE nullif(trim(coalesce(name,'')), '') IS NOT NULL GROUP BY 1
  ), source_name_counts AS (
    SELECT match_name,count(*) AS n FROM src WHERE match_name<>'' GROUP BY 1
  ), name_matches AS (
    SELECT p.id,s.* FROM src s
    JOIN target_name_counts tc ON tc.match_name=s.match_name AND tc.n=1
    JOIN source_name_counts sc ON sc.match_name=s.match_name AND sc.n=1
    JOIN public.products p ON lower(regexp_replace(trim(coalesce(p.name,'')), '[[:space:]]+', ' ', 'g'))=s.match_name
    WHERE s.match_name<>'' AND NOT EXISTS(SELECT 1 FROM ref_matches rm WHERE rm.match_ref=s.match_ref)
  ), resolved AS (SELECT * FROM ref_matches UNION ALL SELECT * FROM name_matches)
  SELECT (SELECT count(*) FROM src WHERE reference_1 IS NOT NULL),
    (SELECT count(*) FROM src WHERE pmp IS NOT NULL),(SELECT count(*) FROM resolved),
    (SELECT count(*) FROM resolved r JOIN public.products p ON p.id=r.id WHERE r.reference_1 IS NOT NULL AND r.reference_1 IS DISTINCT FROM p.reference_1),
    (SELECT count(*) FROM resolved r JOIN public.products p ON p.id=r.id WHERE r.pmp IS NOT NULL AND r.pmp::numeric IS DISTINCT FROM p.pmp),
    (SELECT count(*) FROM src s WHERE NOT EXISTS(SELECT 1 FROM resolved r WHERE r.match_ref=s.match_ref)),
    (SELECT count(*) FROM src s JOIN target_name_counts tc ON tc.match_name=s.match_name AND tc.n>1
      JOIN source_name_counts sc ON sc.match_name=s.match_name AND sc.n=1
      WHERE NOT EXISTS(SELECT 1 FROM ref_matches rm WHERE rm.match_ref=s.match_ref))
  INTO v_rows_with_reference_1,v_rows_with_pmp,v_matched_products,v_reference_1_updated,v_pmp_updated,v_unmatched_count,v_ambiguous_count;
  WITH parsed AS (
    SELECT upper(trim(value->>'product_ref')) AS match_ref,
      lower(regexp_replace(trim(coalesce(value->>'name','')), '[[:space:]]+', ' ', 'g')) AS match_name,
      nullif(trim(value->>'wholesale_price'), '') AS wholesale_price,
      nullif(trim(value->>'retail_price'), '') AS retail_price,
      nullif(trim(value->>'pmp'), '') AS pmp,
      nullif(trim(value->>'reference_1'), '') AS reference_1,ord
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value,ord)
    WHERE nullif(trim(value->>'product_ref'),'') IS NOT NULL
  ), src AS (SELECT DISTINCT ON(match_ref) * FROM parsed ORDER BY match_ref,ord DESC),
  ref_matches AS (SELECT p.id,s.* FROM public.products p JOIN src s ON upper(trim(p.product_ref))=s.match_ref),
  target_name_counts AS (
    SELECT lower(regexp_replace(trim(coalesce(name,'')), '[[:space:]]+', ' ', 'g')) AS match_name,count(*) AS n
    FROM public.products WHERE nullif(trim(coalesce(name,'')), '') IS NOT NULL GROUP BY 1
  ), source_name_counts AS (SELECT match_name,count(*) AS n FROM src WHERE match_name<>'' GROUP BY 1),
  name_matches AS (
    SELECT p.id,s.* FROM src s JOIN target_name_counts tc ON tc.match_name=s.match_name AND tc.n=1
    JOIN source_name_counts sc ON sc.match_name=s.match_name AND sc.n=1
    JOIN public.products p ON lower(regexp_replace(trim(coalesce(p.name,'')), '[[:space:]]+', ' ', 'g'))=s.match_name
    WHERE s.match_name<>'' AND NOT EXISTS(SELECT 1 FROM ref_matches rm WHERE rm.match_ref=s.match_ref)
  ), resolved AS (SELECT * FROM ref_matches UNION ALL SELECT * FROM name_matches)
  UPDATE public.products p SET wholesale_price=coalesce(r.wholesale_price::numeric,p.wholesale_price),
    retail_price=coalesce(r.retail_price::numeric,p.retail_price),pmp=coalesce(r.pmp::numeric,p.pmp),
    reference_1=coalesce(r.reference_1,p.reference_1) FROM resolved r WHERE p.id=r.id;
  SELECT coalesce(jsonb_agg(x.match_ref ORDER BY x.match_ref),'[]'::jsonb) INTO v_unmatched_refs
  FROM (WITH parsed AS (
    SELECT upper(trim(value->>'product_ref')) AS match_ref,
      lower(regexp_replace(trim(coalesce(value->>'name','')), '[[:space:]]+', ' ', 'g')) AS match_name,ord
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value,ord)
    WHERE nullif(trim(value->>'product_ref'),'') IS NOT NULL
  ), src AS (SELECT DISTINCT ON(match_ref) * FROM parsed ORDER BY match_ref,ord DESC)
  SELECT s.match_ref FROM src s
  WHERE NOT EXISTS(SELECT 1 FROM public.products p WHERE upper(trim(p.product_ref))=s.match_ref)
    AND NOT EXISTS(SELECT 1 FROM public.products p WHERE s.match_name<>'' AND
      lower(regexp_replace(trim(coalesce(p.name,'')), '[[:space:]]+', ' ', 'g'))=s.match_name)
  ORDER BY s.match_ref LIMIT 50) x;
  RETURN jsonb_build_object('success',true,'rows_received',v_rows_received,
    'rows_with_reference_1',v_rows_with_reference_1,'rows_with_pmp',v_rows_with_pmp,
    'products_updated',v_matched_products,'matched_products',v_matched_products,
    'reference_1_updated',v_reference_1_updated,'pmp_updated',v_pmp_updated,
    'unmatched_product_refs_count',v_unmatched_count,'unmatched_product_refs',v_unmatched_refs,
    'ambiguous_designations_count',v_ambiguous_count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_update_tapis_csv_product_data(p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_rows_received integer := 0;
  v_rows_with_reference_1 integer := 0;
  v_rows_with_pmp integer := 0;
  v_matched_products integer := 0;
  v_reference_1_updated integer := 0;
  v_pmp_updated integer := 0;
  v_unmatched_count integer := 0;
  v_ambiguous_count integer := 0;
  v_unmatched_refs jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Accès réservé à l’administrateur actif.';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows)=0 THEN
    RAISE EXCEPTION 'Lignes CSV invalides.';
  END IF;
  v_rows_received:=jsonb_array_length(p_rows);
  WITH parsed AS (
    SELECT upper(trim(value->>'product_ref')) AS match_ref,
      lower(regexp_replace(trim(coalesce(value->>'name','')), '[[:space:]]+', ' ', 'g')) AS match_name,
      nullif(trim(value->>'wholesale_price'),'') AS wholesale_price,
      nullif(trim(value->>'retail_price'),'') AS retail_price,
      nullif(trim(value->>'pmp'),'') AS pmp,
      nullif(trim(value->>'reference_1'),'') AS reference_1,ord
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value,ord)
    WHERE nullif(trim(value->>'product_ref'),'') IS NOT NULL
  ), src AS (SELECT DISTINCT ON(match_ref) * FROM parsed ORDER BY match_ref,ord DESC),
  ref_matches AS (SELECT p.id,s.* FROM public.tapis_products p JOIN src s ON upper(trim(p.product_ref))=s.match_ref),
  target_name_counts AS (
    SELECT lower(regexp_replace(trim(coalesce(name,'')), '[[:space:]]+', ' ', 'g')) AS match_name,count(*) AS n
    FROM public.tapis_products WHERE nullif(trim(coalesce(name,'')),'') IS NOT NULL GROUP BY 1
  ), source_name_counts AS (SELECT match_name,count(*) AS n FROM src WHERE match_name<>'' GROUP BY 1),
  name_matches AS (
    SELECT p.id,s.* FROM src s JOIN target_name_counts tc ON tc.match_name=s.match_name AND tc.n=1
    JOIN source_name_counts sc ON sc.match_name=s.match_name AND sc.n=1
    JOIN public.tapis_products p ON lower(regexp_replace(trim(coalesce(p.name,'')), '[[:space:]]+', ' ', 'g'))=s.match_name
    WHERE s.match_name<>'' AND NOT EXISTS(SELECT 1 FROM ref_matches rm WHERE rm.match_ref=s.match_ref)
  ), resolved AS (SELECT * FROM ref_matches UNION ALL SELECT * FROM name_matches)
  SELECT (SELECT count(*) FROM src WHERE reference_1 IS NOT NULL),
    (SELECT count(*) FROM src WHERE pmp IS NOT NULL),(SELECT count(*) FROM resolved),
    (SELECT count(*) FROM resolved r JOIN public.tapis_products p ON p.id=r.id WHERE r.reference_1 IS NOT NULL AND r.reference_1 IS DISTINCT FROM p.reference_1),
    (SELECT count(*) FROM resolved r JOIN public.tapis_products p ON p.id=r.id WHERE r.pmp IS NOT NULL AND r.pmp::numeric IS DISTINCT FROM p.pmp),
    (SELECT count(*) FROM src s WHERE NOT EXISTS(SELECT 1 FROM resolved r WHERE r.match_ref=s.match_ref)),
    (SELECT count(*) FROM src s JOIN target_name_counts tc ON tc.match_name=s.match_name AND tc.n>1
      JOIN source_name_counts sc ON sc.match_name=s.match_name AND sc.n=1
      WHERE NOT EXISTS(SELECT 1 FROM ref_matches rm WHERE rm.match_ref=s.match_ref))
  INTO v_rows_with_reference_1,v_rows_with_pmp,v_matched_products,v_reference_1_updated,v_pmp_updated,v_unmatched_count,v_ambiguous_count;
  WITH parsed AS (
    SELECT upper(trim(value->>'product_ref')) AS match_ref,
      lower(regexp_replace(trim(coalesce(value->>'name','')), '[[:space:]]+', ' ', 'g')) AS match_name,
      nullif(trim(value->>'wholesale_price'),'') AS wholesale_price,
      nullif(trim(value->>'retail_price'),'') AS retail_price,
      nullif(trim(value->>'pmp'),'') AS pmp,
      nullif(trim(value->>'reference_1'),'') AS reference_1,ord
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value,ord)
    WHERE nullif(trim(value->>'product_ref'),'') IS NOT NULL
  ), src AS (SELECT DISTINCT ON(match_ref) * FROM parsed ORDER BY match_ref,ord DESC),
  ref_matches AS (SELECT p.id,s.* FROM public.tapis_products p JOIN src s ON upper(trim(p.product_ref))=s.match_ref),
  target_name_counts AS (
    SELECT lower(regexp_replace(trim(coalesce(name,'')), '[[:space:]]+', ' ', 'g')) AS match_name,count(*) AS n
    FROM public.tapis_products WHERE nullif(trim(coalesce(name,'')),'') IS NOT NULL GROUP BY 1
  ), source_name_counts AS (SELECT match_name,count(*) AS n FROM src WHERE match_name<>'' GROUP BY 1),
  name_matches AS (
    SELECT p.id,s.* FROM src s JOIN target_name_counts tc ON tc.match_name=s.match_name AND tc.n=1
    JOIN source_name_counts sc ON sc.match_name=s.match_name AND sc.n=1
    JOIN public.tapis_products p ON lower(regexp_replace(trim(coalesce(p.name,'')), '[[:space:]]+', ' ', 'g'))=s.match_name
    WHERE s.match_name<>'' AND NOT EXISTS(SELECT 1 FROM ref_matches rm WHERE rm.match_ref=s.match_ref)
  ), resolved AS (SELECT * FROM ref_matches UNION ALL SELECT * FROM name_matches)
  UPDATE public.tapis_products p SET wholesale_price=coalesce(r.wholesale_price::numeric,p.wholesale_price),
    retail_price=coalesce(r.retail_price::numeric,p.retail_price),pmp=coalesce(r.pmp::numeric,p.pmp),
    reference_1=coalesce(r.reference_1,p.reference_1) FROM resolved r WHERE p.id=r.id;
  SELECT coalesce(jsonb_agg(x.match_ref ORDER BY x.match_ref),'[]'::jsonb) INTO v_unmatched_refs
  FROM (WITH parsed AS (
    SELECT upper(trim(value->>'product_ref')) AS match_ref,
      lower(regexp_replace(trim(coalesce(value->>'name','')), '[[:space:]]+', ' ', 'g')) AS match_name,ord
    FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e(value,ord)
    WHERE nullif(trim(value->>'product_ref'),'') IS NOT NULL
  ), src AS (SELECT DISTINCT ON(match_ref) * FROM parsed ORDER BY match_ref,ord DESC)
  SELECT s.match_ref FROM src s
  WHERE NOT EXISTS(SELECT 1 FROM public.tapis_products p WHERE upper(trim(p.product_ref))=s.match_ref)
    AND NOT EXISTS(SELECT 1 FROM public.tapis_products p WHERE s.match_name<>'' AND
      lower(regexp_replace(trim(coalesce(p.name,'')), '[[:space:]]+', ' ', 'g'))=s.match_name)
  ORDER BY s.match_ref LIMIT 50) x;
  RETURN jsonb_build_object('success',true,'rows_received',v_rows_received,
    'rows_with_reference_1',v_rows_with_reference_1,'rows_with_pmp',v_rows_with_pmp,
    'products_updated',v_matched_products,'matched_products',v_matched_products,
    'reference_1_updated',v_reference_1_updated,'pmp_updated',v_pmp_updated,
    'unmatched_product_refs_count',v_unmatched_count,'unmatched_product_refs',v_unmatched_refs,
    'ambiguous_designations_count',v_ambiguous_count);
END;
$function$;