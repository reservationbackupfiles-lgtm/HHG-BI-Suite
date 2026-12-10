-- Minimal server-side rate-limit store for employee-ID login attempts.
create table if not exists public.employee_login_attempts (
  id bigint generated always as identity primary key,
  ip_fingerprint text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists employee_login_attempts_ip_time_idx
  on public.employee_login_attempts (ip_fingerprint, attempted_at desc);
alter table public.employee_login_attempts enable row level security;
revoke all on public.employee_login_attempts from anon, authenticated;
