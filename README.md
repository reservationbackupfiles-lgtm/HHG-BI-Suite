# HHG BI SUITE

Static site (GitHub Pages) + Supabase. Roles: **admin** uploads reports and sees logs, **viewer** only reads.

Files: `index.html` (app) · `importer.js` (report parsers) · `config.js` (Supabase URL and key) · `supabase/schema.sql` (database)

## Setup
1. **Database**: Supabase > SQL Editor > paste `supabase/schema.sql` > Run, then `supabase/002_users.sql` > Run (user management and viewer date windows). Then set the real code and room count for `Villa V` in the `properties` table.
2. **Key**: Project Settings > API > copy the `anon public` key into `config.js`. Never put the `service_role` key in this repo.
3. **Users**: Authentication > Providers > Email: turn off "Allow new users to sign up". Add users under Authentication > Users. Everyone starts as a viewer.
4. **First admin**: SQL Editor: `update profiles set role = 'admin' where email = 'you@example.com';`
5. **GitHub**: push this folder, then Settings > Pages > Deploy from branch > `main` / root.
   Add the Pages URL in Supabase > Authentication > URL Configuration > Site URL.

## Users and access
- **Admin**: uploads files, sees every date, and manages users on the **Users** page.
- **Viewer**: read-only. An admin can set "Can view from / to" so the viewer only sees data inside those dates. The database enforces it. Leave both empty for no limit.
- Add people in Supabase > Authentication > Users. They appear on the Users page as viewers, and an admin can promote them or switch them off (Active).
- Note: a viewer's comparison with last year only shows last-year data that falls inside their dates.

## Daily routine (admin)
Upload & logs > choose the property > attach the reports > Upload. Repeat per property.

| Report | On upload |
|---|---|
| ADR (`average_daily_rate.xlsx`), up to 2 files | Replaces the same property / year / month. The report only covers 2 years, so upload file 1 (2025 and 2026) and file 2 (2027). Any years in a file are saved. |
| Reservations by Booking Date | Replaces that property's rows inside the file's booking-date range |
| Pace Report | Saved as a snapshot. The date comes from the file's "Generated at" line (Philippine time) unless you type one. Older snapshots are kept. |

Every upload (success or error) is written to `upload_log`: time, user, property, report, rows, result. The Upload & logs page shows any day's summary.
The main Pace screen is based on daily ADR uploads. Each ADR upload stores the monthly `Accommodations Booked` totals for every stay year/month included in the report, with the upload date saved as the snapshot date. The Pace screen compares those snapshots by upload date; the default stay month and upload-date columns follow the current Philippine calendar month. Historical stay months remain selectable. The Cloudbeds Pace Report is stored separately in `pace_snapshots` for stay-date occupancy / OTB validation and must not be mixed into the ADR-based daily booking pace.\n\n## Data freshness\n\nThe app reloads Supabase-backed data every five minutes while the signed-in app is visible, and when the browser tab becomes active again. This refresh only reads data already stored in Supabase; it does **not** fetch Cloudbeds data. New Cloudbeds data still requires a manual report upload until the Cloudbeds API sync is implemented, deployed, and reconciled.

## How the numbers work
- Room revenue = ADR report "Room Rates". Rooms sold = "Accommodations Booked".
- Occupancy = rooms sold / (total rooms x days). ADR = revenue / rooms sold. RevPAR = revenue / (total rooms x days). Group figures are weighted by rooms.
- ADR Pace: room nights on the books for a selected stay month = the sum of ADR `Accommodations Booked` values for the selected property's latest available upload snapshot. Daily columns show the total captured in each ADR upload, not the number of new bookings received that day. The `Added since last upload` row is the net change between consecutive snapshots.
- Cloudbeds Pace Report: separate stay-date OTB / occupancy reference. Its `Rooms Sold` values are not the daily ADR booking-pace metric.
- Cancellation rate = Cancelled bookings / all bookings (also by room nights). Value lost = Suggested Deposit of cancelled bookings. Where the export shows "-" for room nights, nights are taken from check-in and check-out.
- Next year on the Compare page is whatever the ADR report already holds for that year (on the books).
- Total rooms come from the `properties` table. Keep it accurate.


## Cloudbeds API preparation

- [Cloudbeds integration plan](./CLOUDBEDS_API_INTEGRATION.md)
- [Cloudbeds data mapping and readiness contract](./CLOUDBEDS_DATA_MAPPING.md)

The Cloudbeds integration remains in preparation mode until credentials, endpoint permissions, response schemas, and property IDs are confirmed and reconciled. A bounded read-only JBH reservations preview is being introduced before any production import. Do not run the legacy `schema.sql` against the current live project without first reconciling it to the deployed schema.


## Rate Management

The admin-only Rate Management module adds internal rate plans, daily rate records, bulk adjustments, floor/ceiling guardrails, and a rate change audit log. It does not publish rates or rate plans to Cloudbeds.

Before using the module, run `supabase/003_rate_management.sql` once in the Supabase SQL Editor. Then open **Rate Management** as an admin and import the HHG Rate Guard workbook under **Floor & Ceiling**. Imported approval statuses are preserved; draft floors do not trigger alerts. Ceiling values remain empty until supplied and approved.

The Rate Calendar and Bulk Rate Editor operate on rate records entered into HHG BI. Cloudbeds Room Rate Report data is booked-rate history and does not populate unsold-date published rates. Live Cloudbeds rate-plan creation or rate publishing remains disabled until API write permissions and endpoint behavior are verified.
