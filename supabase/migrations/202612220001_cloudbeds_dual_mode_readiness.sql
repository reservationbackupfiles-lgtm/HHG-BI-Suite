-- HHG BI Suite: dual-mode Cloudbeds integration and idempotent ingestion readiness
-- Additive and safe to re-run. Does not change historical reporting values or enable sync.

-- Ensure provenance fields exist even if the earlier hybrid-ingestion migration
-- was not yet applied to this Supabase project.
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

alter table public.adr_daily add column if not exists ingestion_source text;
alter table public.adr_daily add column if not exists sync_batch_id uuid;
alter table public.adr_daily add column if not exists source_file text;
alter table public.adr_daily add column if not exists external_id text;
alter table public.adr_history add column if not exists ingestion_source text;
alter table public.adr_history add column if not exists sync_batch_id uuid;
alter table public.adr_history add column if not exists source_file text;
alter table public.adr_history add column if not exists external_id text;
alter table public.reservations add column if not exists ingestion_source text;
alter table public.reservations add column if not exists sync_batch_id uuid;
alter table public.reservations add column if not exists source_file text;
alter table public.reservations add column if not exists external_id text;
alter table public.pace_snapshots add column if not exists ingestion_source text;
alter table public.pace_snapshots add column if not exists sync_batch_id uuid;
alter table public.pace_snapshots add column if not exists source_file text;
alter table public.pace_snapshots add column if not exists external_id text;
alter table public.cancellations add column if not exists ingestion_source text;
alter table public.cancellations add column if not exists sync_batch_id uuid;
alter table public.cancellations add column if not exists source_file text;
alter table public.cancellations add column if not exists external_id text;
alter table public.transaction_details add column if not exists ingestion_source text;
alter table public.transaction_details add column if not exists sync_batch_id uuid;
alter table public.transaction_details add column if not exists source_file text;
alter table public.transaction_details add column if not exists external_id text;

-- Stable Cloudbeds IDs become the API idempotency key. Existing manual rows have
-- NULL external_id and are unaffected; existing unique constraints remain intact.
create unique index if not exists reservations_property_external_id_uidx
  on public.reservations(property_id, external_id) where external_id is not null;
create unique index if not exists cancellations_property_external_id_uidx
  on public.cancellations(property_id, external_id) where external_id is not null;
create unique index if not exists transaction_details_property_external_id_uidx
  on public.transaction_details(property_id, external_id) where external_id is not null;

create index if not exists adr_daily_sync_batch_idx on public.adr_daily(sync_batch_id);
create index if not exists adr_history_sync_batch_idx on public.adr_history(sync_batch_id);
create index if not exists reservations_sync_batch_idx on public.reservations(sync_batch_id);
create index if not exists pace_snapshots_sync_batch_idx on public.pace_snapshots(sync_batch_id);
create index if not exists cancellations_sync_batch_idx on public.cancellations(sync_batch_id);
create index if not exists transaction_details_sync_batch_idx on public.transaction_details(sync_batch_id);

-- Per-property/report watermark. Credential mode is metadata only; secrets remain
-- exclusively in Supabase Edge Function secrets.
create table if not exists public.cloudbeds_sync_state (
  id bigint generated always as identity primary key,
  hhg_property_id integer not null references public.properties(id) on update cascade on delete restrict,
  report_type text not null check (report_type in ('reservations','cancellations','adr','pace','transactions')),
  credential_mode text not null check (credential_mode in ('group','individual')),
  last_success_at timestamptz,
  last_cursor text,
  last_modified_watermark timestamptz,
  last_batch_id uuid references public.ingestion_batches(id) on delete set null,
  last_status text not null default 'not_started' check (last_status in ('not_started','success','partial','failed')),
  last_message text,
  updated_at timestamptz not null default now(),
  unique(hhg_property_id, report_type)
);
create index if not exists cloudbeds_sync_state_status_idx on public.cloudbeds_sync_state(last_status,updated_at desc);
alter table public.cloudbeds_sync_state enable row level security;
drop policy if exists "admin reads Cloudbeds sync state" on public.cloudbeds_sync_state;
create policy "admin reads Cloudbeds sync state" on public.cloudbeds_sync_state for select to authenticated using (public.is_admin());

grant select, insert, update on public.ingestion_batches to service_role;
grant select, insert, update on public.cloudbeds_sync_state to service_role;
grant usage, select on sequence public.ingestion_batches_id_seq to service_role;
grant usage, select on sequence public.cloudbeds_sync_state_id_seq to service_role;

comment on table public.cloudbeds_sync_state is 'Per-property, per-report incremental Cloudbeds sync watermark and outcome; contains no credentials.';
comment on column public.reservations.external_id is 'Stable upstream reservation identifier used for idempotent Cloudbeds API upserts.';
comment on column public.cancellations.external_id is 'Stable upstream cancellation/reservation identifier used for idempotent Cloudbeds API upserts.';
comment on column public.transaction_details.external_id is 'Stable upstream transaction identifier used for idempotent Cloudbeds API upserts.';
