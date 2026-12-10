-- HHG BI Suite: employee identity fields for the user directory.
alter table public.profiles
  add column if not exists first_name text,
  add column if not exists last_name text,
  add column if not exists employee_id text;

create unique index if not exists profiles_employee_id_unique
  on public.profiles (upper(btrim(employee_id)))
  where employee_id is not null and btrim(employee_id) <> '';

comment on column public.profiles.employee_id is
  'Unique company employee ID. Store as text to preserve leading zeros.';
