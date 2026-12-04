-- Keep the currently deployed application compatible until the new
-- per-user visibility UI is rolled out. The new UI reads user_hidden_products
-- and deliberately ignores the legacy global flag.
update public.products p
set is_hidden = true
from public.user_hidden_products h
where h.product_id = p.id
  and h.catalog_source = 'products'
  and h.user_id = '6d49b124-9b6e-48f7-9d68-f86072959d5a'::uuid;
