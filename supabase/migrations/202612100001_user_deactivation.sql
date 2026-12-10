-- HHG BI Suite: account activation state used by admin-user-access.
-- Safe to apply when the column already exists.
alter table public.profiles
  add column if not exists active boolean not null default true;

comment on column public.profiles.active is
  'Whether the HHG BI user account is enabled. False means access is deactivated, not deleted.';
