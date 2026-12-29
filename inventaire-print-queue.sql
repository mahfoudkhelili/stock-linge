-- Shared Inventaire ticket queue for non-admin Bluetooth devices.
-- Applied to the production Supabase project on 2026-12-29.
-- The partial unique index is the authoritative duplicate guard:
-- one active (queued/printing) REFERENCE 1 per warehouse.

create table if not exists public.inventaire_print_queue (
  id uuid primary key default gen_random_uuid(),
  warehouse_id text not null check (warehouse_id in ('salle_de_bain','ortum','fouad','tapis','mag_1er_etage','mag_rdc')),
  product_id uuid not null,
  catalog_source text not null default 'inventaire_catalogue' check (catalog_source = 'inventaire_catalogue'),
  product_ref text,
  reference_1 text not null check (reference_1 ~ '^[0-9]{1,41}$'),
  product_name text not null,
  quantity numeric,
  retail_price numeric,
  ticket_stage text not null default 'ticket' check (ticket_stage in ('ticket','ticket_price')),
  requested_by uuid not null references auth.users(id),
  requested_by_name text,
  status text not null default 'queued' check (status in ('queued','printing','printed','error')),
  claimed_by uuid references auth.users(id),
  claimed_device_id text,
  claimed_at timestamptz,
  printed_at timestamptz,
  error_message text,
  created_at timestamptz not null default now()
);

create index if not exists inventaire_print_queue_pending_idx
  on public.inventaire_print_queue (warehouse_id, created_at, id)
  where status = 'queued';

create unique index if not exists inventaire_print_queue_active_reference_uidx
  on public.inventaire_print_queue (warehouse_id, reference_1)
  where status in ('queued','printing');

alter table public.inventaire_print_queue enable row level security;
revoke all on table public.inventaire_print_queue from anon, authenticated;
grant select on table public.inventaire_print_queue to authenticated;

drop policy if exists inventaire_print_queue_select_inventory_users on public.inventaire_print_queue;
create policy inventaire_print_queue_select_inventory_users
on public.inventaire_print_queue
for select to authenticated
using (
  public.is_admin()
  or (
    public.is_active_user()
    and (requested_by = (select auth.uid()) or claimed_by = (select auth.uid()))
    and coalesce(
      (select (p.page_permissions ->> 'inventaire')::boolean
       from public.profiles p where p.id = (select auth.uid())),
      true
    )
  )
);

create or replace function public.enqueue_inventaire_print(
  p_warehouse_id text,
  p_product_id uuid,
  p_product_ref text,
  p_reference_1 text,
  p_product_name text,
  p_quantity numeric,
  p_retail_price numeric,
  p_ticket_stage text default 'ticket'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_name text;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.is_active_user() or public.is_admin()
     or exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'viewer') then
    raise exception 'Only active non-admin inventory users may enqueue tickets' using errcode = '42501';
  end if;
  if not public.has_inventaire_permission('inventaire_print_ticket') then
    raise exception 'Ticket printing permission is not enabled for this account' using errcode = '42501';
  end if;
  if p_warehouse_id not in ('salle_de_bain','ortum','fouad','tapis','mag_1er_etage','mag_rdc') then
    raise exception 'Invalid warehouse' using errcode = '22023';
  end if;
  if coalesce(p_reference_1, '') !~ '^[0-9]{1,41}$' then
    raise exception 'Invalid REFERENCE 1' using errcode = '22023';
  end if;
  if coalesce(trim(p_product_name), '') = '' then
    raise exception 'Product name is required' using errcode = '22023';
  end if;
  if p_ticket_stage not in ('ticket','ticket_price') then
    raise exception 'Invalid ticket stage' using errcode = '22023';
  end if;
  if p_ticket_stage = 'ticket_price' and p_retail_price is null then
    raise exception 'A valid retail price is required for this ticket' using errcode = '22023';
  end if;

  select p.full_name into v_name
  from public.profiles p
  where p.id = (select auth.uid());

  insert into public.inventaire_print_queue (
    warehouse_id, product_id, catalog_source, product_ref, reference_1,
    product_name, quantity, retail_price, ticket_stage, requested_by, requested_by_name
  ) values (
    p_warehouse_id, p_product_id, 'inventaire_catalogue', nullif(trim(p_product_ref), ''),
    trim(p_reference_1), trim(p_product_name), p_quantity, p_retail_price,
    p_ticket_stage, (select auth.uid()), v_name
  )
  returning id into v_id;

  return v_id;
exception
  when unique_violation then
    raise exception 'DUPLICATE_PENDING_REFERENCE: Cette REFERENCE 1 est déjà dans la file ou en cours d’impression dans ce dépôt.'
      using errcode = '23505';
end;
$$;

create or replace function public.claim_next_inventaire_print(
  p_warehouse_id text,
  p_device_id text
)
returns setof public.inventaire_print_queue
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.is_active_user() or public.is_admin()
     or exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'viewer') then
    raise exception 'Only active non-admin inventory users may claim tickets' using errcode = '42501';
  end if;
  if not public.has_inventaire_permission('inventaire_print_ticket') then
    raise exception 'Ticket printing permission is not enabled for this account' using errcode = '42501';
  end if;
  if (p_warehouse_id is not null and p_warehouse_id not in ('salle_de_bain','ortum','fouad','tapis','mag_1er_etage','mag_rdc'))
     or coalesce(length(trim(p_device_id)), 0) = 0 then
    raise exception 'Invalid warehouse or device id' using errcode = '22023';
  end if;

  return query
  with candidate as (
    select q.id
    from public.inventaire_print_queue q
    where (p_warehouse_id is null or q.warehouse_id = p_warehouse_id)
      and q.status = 'queued'
    order by q.created_at, q.id
    for update skip locked
    limit 1
  )
  update public.inventaire_print_queue q
  set status = 'printing',
      claimed_by = (select auth.uid()),
      claimed_device_id = left(p_device_id, 120),
      claimed_at = now()
  from candidate
  where q.id = candidate.id
  returning q.*;
end;
$$;

create or replace function public.complete_inventaire_print(
  p_job_id uuid,
  p_success boolean,
  p_error_message text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.inventaire_print_queue%rowtype;
  v_table text;
begin
  if (select auth.uid()) is null
     or not public.is_active_user()
     or public.is_admin()
     or exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'viewer') then
    raise exception 'Only the active non-admin device that claimed this ticket may complete it' using errcode = '42501';
  end if;
  if not public.has_inventaire_permission('inventaire_print_ticket') then
    raise exception 'Ticket printing permission is not enabled for this account' using errcode = '42501';
  end if;

  select * into v_job
  from public.inventaire_print_queue
  where id = p_job_id
  for update;

  if not found or v_job.status <> 'printing' or v_job.claimed_by <> (select auth.uid()) then
    raise exception 'Print job is not owned by this device or is no longer printing' using errcode = '42501';
  end if;

  if p_success then
    v_table := 'ticket_imprime_' || v_job.warehouse_id;
    execute format(
      'insert into public.%I (product_id, catalog_source, product_ref, reference_1, product_name, quantity, created_by, created_by_name) values ($1,$2,$3,$4,$5,$6,$7,$8)',
      v_table
    )
    using v_job.product_id, v_job.catalog_source, v_job.product_ref, v_job.reference_1,
          v_job.product_name, v_job.quantity, v_job.requested_by, v_job.requested_by_name;

    update public.inventaire_print_queue
    set status = 'printed', printed_at = now(), error_message = null
    where id = p_job_id;
    return 'printed';
  else
    update public.inventaire_print_queue
    set status = 'error', error_message = left(coalesce(p_error_message, 'Print failed'), 1000)
    where id = p_job_id;
    return 'error';
  end if;
end;
$$;

revoke execute on function public.enqueue_inventaire_print(text,uuid,text,text,text,numeric,numeric,text) from public, anon, authenticated;
revoke execute on function public.claim_next_inventaire_print(text,text) from public, anon, authenticated;
revoke execute on function public.complete_inventaire_print(uuid,boolean,text) from public, anon, authenticated;
grant execute on function public.enqueue_inventaire_print(text,uuid,text,text,text,numeric,numeric,text) to authenticated;
grant execute on function public.claim_next_inventaire_print(text,text) to authenticated;
grant execute on function public.complete_inventaire_print(uuid,boolean,text) to authenticated;
