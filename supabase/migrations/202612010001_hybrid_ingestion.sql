-- HHG BI Suite: hybrid manual/API ingestion foundation
-- Additive migration for current app tables; do not run legacy schema.sql.
create table if not exists public.ingestion_batches (
 id uuid primary key,
 ingestion_source text not null check (ingestion_source in ('manual','api')),
 report_type text not null,
 property_id integer references public.properties(id) on update cascade on delete set null,
 source_file text,
 status text not null default 'started' check (status in ('started','success','partial','failed')),
 rows_received integer not null default 0,
 rows_written integer not null default 0,
 rows_skipped integer not null default 0,
 started_at timestamptz not null default now(),
 finished_at timestamptz,
 initiated_by uuid references auth.users(id) on delete set null,
 initiated_by_email text,
 message text
);
create index if not exists ingestion_batches_started_at_idx on public.ingestion_batches(started_at desc);
create index if not exists ingestion_batches_property_idx on public.ingestion_batches(property_id,started_at desc);
create index if not exists ingestion_batches_source_idx on public.ingestion_batches(ingestion_source,report_type,started_at desc);
alter table public.ingestion_batches enable row level security;
drop policy if exists "admin reads ingestion batches" on public.ingestion_batches;
create policy "admin reads ingestion batches" on public.ingestion_batches for select to authenticated using (public.is_admin());
drop policy if exists "admin inserts ingestion batches" on public.ingestion_batches;
create policy "admin inserts ingestion batches" on public.ingestion_batches for insert to authenticated with check (public.is_admin());
drop policy if exists "admin updates ingestion batches" on public.ingestion_batches;
create policy "admin updates ingestion batches" on public.ingestion_batches for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Provenance only; do not overwrite the existing reservation source/channel fields.
do $$
declare t text;
begin
 foreach t in array array['adr_daily','adr_history','reservations','pace_snapshots','cancellations','transaction_details'] loop
  if to_regclass(format('public.%I',t)) is not null then
   execute format('alter table public.%I add column if not exists ingestion_source text',t);
   execute format('alter table public.%I add column if not exists sync_batch_id uuid',t);
   execute format('alter table public.%I add column if not exists source_file text',t);
   execute format('alter table public.%I add column if not exists external_id text',t);
   execute format('create index if not exists %I on public.%I(sync_batch_id)',t||'_sync_batch_idx',t);
   execute format('create index if not exists %I on public.%I(ingestion_source)',t||'_ingestion_source_idx',t);
  end if;
 end loop;
end $$;

comment on table public.ingestion_batches is 'Audit trail for manual report imports and future Cloudbeds API sync batches.';
comment on column public.reservations.external_id is 'Future stable Cloudbeds reservation ID; null until verified from API.';
comment on column public.transaction_details.external_id is 'Future stable Cloudbeds transaction ID; null until verified from API.';
