-- HHG BI Suite authentication activity audit log
create table if not exists public.activity_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete restrict,
  user_email text,
  employee_name text,
  employee_id text,
  action text not null check (action in ('login','logout')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists activity_log_created_at_idx
  on public.activity_log (created_at desc);
create index if not exists activity_log_user_id_idx
  on public.activity_log (user_id, created_at desc);

alter table public.activity_log enable row level security;

drop policy if exists "Users can record own auth activity" on public.activity_log;
create policy "Users can record own auth activity"
  on public.activity_log for insert to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Admins can read auth activity" on public.activity_log;
create policy "Admins can read auth activity"
  on public.activity_log for select to authenticated
  using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and p.role = 'admin'
        and coalesce(p.active, true) = true
    )
  );

grant insert, select on public.activity_log to authenticated;
grant usage, select on sequence public.activity_log_id_seq to authenticated;
