-- Isolated Cloudbeds reservation staging. Does not write to production reporting tables.
create table if not exists public.cloudbeds_reservation_staging (
  id bigint generated always as identity primary key,
  property_id integer not null references public.properties(id) on update cascade on delete restrict,
  cloudbeds_property_id text not null,
  cloudbeds_reservation_id text not null,
  booking_created_at text,
  last_modified_at text,
  check_in date,
  check_out date,
  status text not null default 'unknown',
  adults integer,
  children integer,
  balance numeric(14,2),
  source_name text,
  source_id text,
  last_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique(property_id, cloudbeds_reservation_id)
);
create index if not exists cloudbeds_res_staging_property_dates_idx
  on public.cloudbeds_reservation_staging(property_id, check_in, check_out);
create index if not exists cloudbeds_res_staging_modified_idx
  on public.cloudbeds_reservation_staging(property_id, last_modified_at);
alter table public.cloudbeds_reservation_staging enable row level security;
drop policy if exists "admin reads Cloudbeds reservation staging" on public.cloudbeds_reservation_staging;
create policy "admin reads Cloudbeds reservation staging"
  on public.cloudbeds_reservation_staging for select to authenticated
  using (public.is_admin());
comment on table public.cloudbeds_reservation_staging is
  'PII-minimized Cloudbeds reservation staging for validation before promotion into HHG reporting tables. No guest names, email, phone, or custom fields.';
