create table if not exists public.user_hidden_products (
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null,
  catalog_source text not null check (catalog_source in ('products', 'tapis_products')),
  created_at timestamptz not null default now(),
  primary key (user_id, catalog_source, product_id)
);

alter table public.user_hidden_products enable row level security;
grant select, insert, update, delete on public.user_hidden_products to authenticated;

drop policy if exists user_hidden_products_select_own on public.user_hidden_products;
create policy user_hidden_products_select_own on public.user_hidden_products
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists user_hidden_products_insert_own on public.user_hidden_products;
create policy user_hidden_products_insert_own on public.user_hidden_products
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists user_hidden_products_update_own on public.user_hidden_products;
create policy user_hidden_products_update_own on public.user_hidden_products
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists user_hidden_products_delete_own on public.user_hidden_products;
create policy user_hidden_products_delete_own on public.user_hidden_products
  for delete to authenticated using ((select auth.uid()) = user_id);

create index if not exists user_hidden_products_user_source_idx
  on public.user_hidden_products (user_id, catalog_source);

create table if not exists public.user_app_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  accent_color text not null default '#607A9B'
    check (accent_color ~ '^#[0-9A-Fa-f]{6}$'),
  dashboard_pages text[] not null default '{}'::text[],
  updated_at timestamptz not null default now()
);

alter table public.user_app_preferences enable row level security;
grant select, insert, update, delete on public.user_app_preferences to authenticated;

drop policy if exists user_app_preferences_select_own on public.user_app_preferences;
create policy user_app_preferences_select_own on public.user_app_preferences
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists user_app_preferences_insert_own on public.user_app_preferences;
create policy user_app_preferences_insert_own on public.user_app_preferences
  for insert to authenticated with check ((select auth.uid()) = user_id);

drop policy if exists user_app_preferences_update_own on public.user_app_preferences;
create policy user_app_preferences_update_own on public.user_app_preferences
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists user_app_preferences_delete_own on public.user_app_preferences;
create policy user_app_preferences_delete_own on public.user_app_preferences
  for delete to authenticated using ((select auth.uid()) = user_id);

alter table public.product_photos
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references auth.users(id);

create index if not exists product_photos_deleted_at_idx
  on public.product_photos (deleted_at);

-- Preserve the existing administrator's personal hidden list.
insert into public.user_hidden_products (user_id, product_id, catalog_source)
select '6d49b124-9b6e-48f7-9d68-f86072959d5a'::uuid, id, 'products'
from public.products where is_hidden = true
on conflict do nothing;

-- Clear the legacy global flag after transferring it to the administrator.
update public.products set is_hidden = false where is_hidden = true;
