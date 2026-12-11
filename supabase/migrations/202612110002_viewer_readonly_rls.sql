-- HHG BI Suite: enforce Viewer read-only access at the database layer.
-- Run this migration in Supabase SQL Editor against project ueflhrlvclewvcfbnkmx.
-- The browser UI is not a security boundary; these policies are.

-- Use a SECURITY DEFINER helper to avoid recursive profiles RLS checks.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
      and coalesce(p.active, true) = true
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- Ensure the relevant application tables have RLS enabled.
alter table public.profiles enable row level security;
alter table public.properties enable row level security;
alter table public.adr_daily enable row level security;
alter table public.adr_history enable row level security;
alter table public.reservations enable row level security;
alter table public.pace_snapshots enable row level security;
alter table public.cancellations enable row level security;
alter table public.transaction_details enable row level security;
alter table public.upload_log enable row level security;
alter table public.activity_log enable row level security;
alter table public.ingestion_batches enable row level security;
alter table public.rate_floor_rules enable row level security;
alter table public.rate_plans enable row level security;
alter table public.rate_calendar enable row level security;
alter table public.rate_change_log enable row level security;
alter table public.cloudbeds_property_map enable row level security;
alter table public.cloudbeds_sync_log enable row level security;

-- Remove old policies on these tables first. PostgreSQL combines permissive
-- policies with OR, so leaving an older broad write policy would defeat this migration.
do $$
declare t text; p record;
begin
  foreach t in array array[
    'profiles','properties','adr_daily','adr_history','reservations',
    'pace_snapshots','cancellations','transaction_details','upload_log',
    'activity_log','ingestion_batches','rate_floor_rules','rate_plans',
    'rate_calendar','rate_change_log','cloudbeds_property_map','cloudbeds_sync_log'
  ] loop
    for p in
      select policyname
      from pg_policies
      where schemaname='public' and tablename=t
    loop
      execute format('drop policy if exists %I on public.%I',p.policyname,t);
    end loop;
  end loop;
end $$;

-- Profiles: users can read their own profile; only admins can read the directory.
-- Profile changes go through the authenticated admin Edge Functions, not direct table writes.
create policy profiles_read_self_or_admin
  on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());

-- Core operational data: all signed-in staff can view; only admins can mutate.
do $$
declare t text;
begin
  foreach t in array array[
    'properties','adr_daily','adr_history','reservations',
    'pace_snapshots','cancellations','transaction_details'
  ] loop
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_viewer_read', t
    );
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
      t || '_admin_write', t
    );
  end loop;
end $$;

-- Upload log: administrators only. Uploads themselves are performed by admin users.
create policy upload_log_admin_read
  on public.upload_log for select to authenticated
  using (public.is_admin());
create policy upload_log_admin_insert
  on public.upload_log for insert to authenticated
  with check (public.is_admin());

-- Login/logout audit: each user can append only their own event; only admins can read.
create policy activity_log_insert_own
  on public.activity_log for insert to authenticated
  with check (user_id = auth.uid());
create policy activity_log_admin_read
  on public.activity_log for select to authenticated
  using (public.is_admin());

-- Ingestion batch metadata is administrative audit data.
create policy ingestion_batches_admin_all
  on public.ingestion_batches for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Rate Management: all staff can view; admins alone can change operational rates/rules.
do $$
declare t text;
begin
  foreach t in array array['rate_floor_rules','rate_plans','rate_calendar'] loop
    execute format(
      'create policy %I on public.%I for select to authenticated using (true)',
      t || '_viewer_read', t
    );
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
      t || '_admin_write', t
    );
  end loop;
end $$;
create policy rate_change_log_viewer_read
  on public.rate_change_log for select to authenticated using (true);
create policy rate_change_log_admin_insert
  on public.rate_change_log for insert to authenticated
  with check (public.is_admin());

-- Cloudbeds mapping is admin-only. Sync log writes remain service-role/server-side only.
create policy cloudbeds_property_map_admin_all
  on public.cloudbeds_property_map for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy cloudbeds_sync_log_admin_read
  on public.cloudbeds_sync_log for select to authenticated
  using (public.is_admin());

-- Remove anonymous access explicitly. Authenticated users receive only the
-- operations needed by the policies above; RLS remains the enforcement layer.
revoke all on public.profiles, public.properties, public.adr_daily,
  public.adr_history, public.reservations, public.pace_snapshots,
  public.cancellations, public.transaction_details, public.upload_log,
  public.activity_log, public.ingestion_batches, public.rate_floor_rules,
  public.rate_plans, public.rate_calendar, public.rate_change_log,
  public.cloudbeds_property_map, public.cloudbeds_sync_log
from anon;

grant select on public.profiles, public.properties, public.adr_daily,
  public.adr_history, public.reservations, public.pace_snapshots,
  public.cancellations, public.transaction_details,
  public.rate_floor_rules, public.rate_plans, public.rate_calendar,
  public.rate_change_log
to authenticated;

grant select, insert, update, delete on public.properties, public.adr_daily,
  public.adr_history, public.reservations, public.pace_snapshots,
  public.cancellations, public.transaction_details,
  public.rate_floor_rules, public.rate_plans, public.rate_calendar
to authenticated;

grant select, insert on public.upload_log, public.activity_log,
  public.rate_change_log to authenticated;
grant select, insert, update on public.ingestion_batches to authenticated;
grant select, insert, update, delete on public.cloudbeds_property_map to authenticated;
grant select on public.cloudbeds_sync_log to authenticated;
