-- HHG BI Suite: reconcile existing RLS policies and enforce Viewer read-only access.
-- Apply in the correct Supabase project. Safe to rerun.
-- Important: PostgreSQL ORs permissive policies; broad legacy write policies are removed.

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
set row_security = off
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
      and coalesce(p.active, true) = true
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- Remove all existing policies on the tables governed below, including legacy
-- "write <table>" policies. Recreate a known allow-list afterward.
do $$
declare t text; p record;
begin
  foreach t in array array[
    'profiles','properties','adr_daily','adr_history','reservations',
    'pace_snapshots','cancellations','transaction_details','targets',
    'upload_log','activity_log','ingestion_batches',
    'rate_floor_rules','rate_plans','rate_calendar','rate_change_log',
    'cloudbeds_property_map','cloudbeds_sync_log'
  ] loop
    if to_regclass(format('public.%I',t)) is not null then
      execute format('alter table public.%I enable row level security',t);
      for p in
        select policyname from pg_policies
        where schemaname='public' and tablename=t
      loop
        execute format('drop policy if exists %I on public.%I',p.policyname,t);
      end loop;
    end if;
  end loop;
end $$;

-- Profiles: self can read own profile; admin can read the employee directory.
-- All profile writes must go through trusted admin Edge Functions.
create policy profiles_read_self_or_admin
on public.profiles for select to authenticated
using (id = auth.uid() or public.is_admin());

-- Business data: authenticated users can read; only admins can insert/update/delete.
do $$
declare t text;
begin
  foreach t in array array[
    'properties','adr_daily','adr_history','reservations',
    'pace_snapshots','cancellations','transaction_details','targets'
  ] loop
    if to_regclass(format('public.%I',t)) is not null then
      execute format(
        'create policy %I on public.%I for select to authenticated using (true)',
        t || '_authenticated_read', t
      );
      execute format(
        'create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
        t || '_admin_write', t
      );
    end if;
  end loop;
end $$;

-- Upload history: admin only.
create policy upload_log_admin_read
on public.upload_log for select to authenticated
using (public.is_admin());
create policy upload_log_admin_insert
on public.upload_log for insert to authenticated
with check (public.is_admin());

-- Authentication activity: users may append only their own event; admins read all.
create policy activity_log_insert_own
on public.activity_log for insert to authenticated
with check (user_id = auth.uid());
create policy activity_log_admin_read
on public.activity_log for select to authenticated
using (public.is_admin());

-- Ingestion batch audit metadata: admin only.
create policy ingestion_batches_admin_all
on public.ingestion_batches for all to authenticated
using (public.is_admin()) with check (public.is_admin());

-- Rate Management: all authenticated staff read; admin writes only.
do $$
declare t text;
begin
  foreach t in array array['rate_floor_rules','rate_plans','rate_calendar'] loop
    if to_regclass(format('public.%I',t)) is not null then
      execute format(
        'create policy %I on public.%I for select to authenticated using (true)',
        t || '_authenticated_read', t
      );
      execute format(
        'create policy %I on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
        t || '_admin_write', t
      );
    end if;
  end loop;
end $$;

-- Rate change history: all authenticated users read; admins append.
create policy rate_change_log_authenticated_read
on public.rate_change_log for select to authenticated using (true);
create policy rate_change_log_admin_insert
on public.rate_change_log for insert to authenticated
with check (public.is_admin());

-- Cloudbeds setup: admin only. Sync writes remain server-side via service role.
create policy cloudbeds_property_map_admin_all
on public.cloudbeds_property_map for all to authenticated
using (public.is_admin()) with check (public.is_admin());
create policy cloudbeds_sync_log_admin_read
on public.cloudbeds_sync_log for select to authenticated
using (public.is_admin());

-- Remove anonymous grants from governed tables.
revoke all on public.profiles, public.properties, public.adr_daily,
  public.adr_history, public.reservations, public.pace_snapshots,
  public.cancellations, public.transaction_details, public.targets,
  public.upload_log, public.activity_log, public.ingestion_batches,
  public.rate_floor_rules, public.rate_plans, public.rate_calendar,
  public.rate_change_log, public.cloudbeds_property_map, public.cloudbeds_sync_log
from anon;

-- Minimum table privileges. RLS determines which authenticated rows/actions succeed.
grant select on public.profiles, public.properties, public.adr_daily,
  public.adr_history, public.reservations, public.pace_snapshots,
  public.cancellations, public.transaction_details, public.targets,
  public.rate_floor_rules, public.rate_plans, public.rate_calendar,
  public.rate_change_log to authenticated;

grant insert, update, delete on public.properties, public.adr_daily,
  public.adr_history, public.reservations, public.pace_snapshots,
  public.cancellations, public.transaction_details, public.targets,
  public.rate_floor_rules, public.rate_plans, public.rate_calendar
to authenticated;

grant select, insert on public.upload_log, public.activity_log,
  public.rate_change_log to authenticated;
grant select, insert, update on public.ingestion_batches to authenticated;
grant select, insert, update, delete on public.cloudbeds_property_map to authenticated;
grant select on public.cloudbeds_sync_log to authenticated;
