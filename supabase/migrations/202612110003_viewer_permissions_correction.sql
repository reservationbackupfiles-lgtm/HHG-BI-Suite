-- HHG BI Suite: targeted Viewer permissions correction.
-- Apply only after confirming the project is ueflhrlvclewvcfbnkmx.

-- Cancellations: retain read access for all staff, restrict writes to admins.
drop policy if exists "Authenticated users can insert cancellations" on public.cancellations;
drop policy if exists "Authenticated users can update cancellations" on public.cancellations;
create policy cancellations_admin_insert
  on public.cancellations for insert to authenticated
  with check (public.is_admin());
create policy cancellations_admin_update
  on public.cancellations for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- Upload logs: admins only, including read access.
drop policy if exists "read upload_log" on public.upload_log;
create policy upload_log_admin_read
  on public.upload_log for select to authenticated
  using (public.is_admin());

-- Revenue Monitoring: allow staff to view transactions, but only admins can insert.
drop policy if exists "Admins can view transaction details" on public.transaction_details;
create policy transaction_details_authenticated_read
  on public.transaction_details for select to authenticated
  using (true);

-- Explicitly ensure the transaction insert policy remains admin-only.
drop policy if exists "Admins can insert transaction details" on public.transaction_details;
create policy transaction_details_admin_insert
  on public.transaction_details for insert to authenticated
  with check (public.is_admin());
