# Cloudbeds API Integration Plan

## Objective
Connect HHG BI Suite to Cloudbeds so approved PMS data can be synchronized for the HHG portfolio without manually downloading reports for each property.

## Authentication decision
Build for **one organization/group API key first**, while keeping the connector capable of using separate property-level keys if Cloudbeds does not grant group access.

Cloudbeds supports group API access for one, multiple, or all properties under one credential set when an organization/group user authorizes the integration. Property-level credentials only access the authorized property. The group-level option must be confirmed in HHG's Cloudbeds account.

Official references:
- Property and Group Account API Access: https://developers.cloudbeds.com/docs/property-and-group-account-api-access
- API key quickstart: https://developers.cloudbeds.com/docs/quickstart-guide-api-authentication-for-property-level-users
- API reference: https://hotels.cloudbeds.com/api/docs/

## HHG property mapping
The connector must map Cloudbeds property IDs to the existing HHG property codes. Do not assume the Cloudbeds property ID is the same as an HHG code or database ID.

| HHG code | Property |
|---|---|
| HHO | H Hotel |
| HSR | S Resort |
| HPCL | Piece Lio |
| HNBR | Nacpan Beach Resort |
| HNBG | Nacpan Beach Glamping |
| HNBV | Nacpan Beach Villas |
| JBH | J Boutique Hotel |
| HZG | Z Garden Hotel |
| HVV | Villa V |

The authoritative Cloudbeds property IDs will be discovered from the authorized getHotels response and verified against the property names before syncing.

**Pre-sync data cleanup required:** the current repository schema uses `JBH` for J Boutique Hotel, while HHG's current operational code is `JBH`. The schema also lists NBR as 26 rooms, while the latest HHG correction is 26. Do not silently map or overwrite these values during API onboarding. Confirm the canonical property codes and room counts, then reconcile the existing `properties` table before enabling automated sync.

## Security architecture
1. The GitHub Pages frontend must never contain a Cloudbeds API key, client secret, or service-role key.
2. Store Cloudbeds credentials as Supabase Edge Function secrets (or another server-side secret manager).
3. The browser calls an authenticated Supabase Edge Function. The function validates the signed-in HHG user and admin permission before accessing Cloudbeds.
4. The Edge Function calls Cloudbeds, handles pagination, rate limits, retries, and errors, then writes normalized records to Supabase.
5. Keep a sync log with property, endpoint, date range/cursor, rows fetched, rows inserted/updated, result, and error details. Never log credentials or sensitive payment-card data.

## Proposed rollout
### Phase 1 — Connection validation
- Obtain written confirmation from Cloudbeds that HHG can use group/organization API access for the nine properties.
- Create a read-only API credential with only the scopes needed for the first approved use case.
- Call getHotels, capture the nine Cloudbeds property IDs, and verify each property mapping.
- Test one property first; then test all nine.

### Phase 2 — Read-only data synchronization
- Confirm which Cloudbeds endpoints and scopes expose the same data HHG currently imports (ADR, reservations, pace, and transaction details).
- Build server-side sync functions only after confirming endpoint availability, response fields, pagination, and date semantics.
- Preserve the current manual CSV/XLSX importer as a fallback during parallel validation.
- Reconcile API totals against existing Cloudbeds exports before using API data in management reporting.

### Phase 3 — Production controls
- Add scheduled incremental sync and a manual admin-triggered sync.
- Use idempotent upserts and a stable source identifier from Cloudbeds; do not rely only on guest name/date/amount as a duplicate key.
- Add monitoring for expired/revoked credentials, scope errors, rate limits, partial property failures, and stale data.
- Keep manual uploads available until the API feed has passed reconciliation for all nine properties.

## What HHG needs to request from Cloudbeds
1. Confirm API access is enabled for the HHG group account and whether one group-level API key can authorize all nine properties.
2. Confirm the nine properties are linked under the same organization/group account and that the authorizing user has organization admin/owner access plus API & Integration permissions.
3. Confirm the required read-only scopes/endpoints for reservations, room revenue/ADR, pace or availability, and transaction/folio details.
4. Confirm whether any required reporting data is only available through Cloudbeds Insights API rather than the standard PMS API.
5. Ask whether API access has an additional subscription cost and request a sandbox/test environment if available.

## Credential handling checklist
- Do not send API keys in chat, email, screenshots, GitHub, or frontend config files.
- Do not paste credentials into SQL Editor or browser developer tools.
- Once the server-side function is deployed, enter the key only as a Supabase secret through the Supabase project controls/CLI.
- If a key is exposed, revoke/regenerate it in Cloudbeds immediately.


## Supabase preparation implemented (2026-11-18)

The following backend foundation has been added to the repository:

- `supabase/migrations/202611180001_cloudbeds_integration.sql`
  - Creates `cloudbeds_property_map` for explicit HHG-to-Cloudbeds property mapping.
  - Creates `cloudbeds_sync_log` for connection/sync audit history.
  - Enables RLS; mapping access is admin-only and sync-log writes are reserved for server-side service-role execution.
  - This migration is additive and does not alter existing properties, historical revenue, reservations, or manual upload tables.
- `supabase/functions/cloudbeds-admin/index.ts`
  - Authenticates the caller's Supabase JWT.
  - Independently checks `profiles.role = 'admin'`.
  - Provides a status-only action that reports whether the Cloudbeds secret is configured, current mapping rows, and latest sync status.
  - Does not call Cloudbeds, return secrets, or write API data.
- `supabase/functions/README.md` contains deployment and secret-handling instructions.

**Not yet deployed:** GitHub repository files have been prepared, but no Supabase database migration or Edge Function deployment has been run from this workspace. Apply the migration and deploy the function only after confirming the target Supabase project. The current property-code/inventory discrepancies remain intentionally untouched.

## Current implementation status
**Backend scaffold prepared; API integration remains pre-connection.** No Cloudbeds credential has been installed, no live API request has been made, and no API-sourced data is being written to production tables yet. The existing report upload workflow remains the source of record until the API integration has been tested and reconciled.
## Admin property mapping management

The Cloudbeds API page now provides an admin-only property mapping editor. It saves a supplied Cloudbeds property ID against the existing HHG `properties.id` through the authenticated Edge Function. Saved entries remain `pending`; they are not treated as verified until matched against actual Cloudbeds API property data. Blank IDs can be cleared without deleting HHG property records. Production synchronization remains disabled.


## Data mapping audit

See [CLOUDBEDS_DATA_MAPPING.md](./CLOUDBEDS_DATA_MAPPING.md) for the proposed field-level contract, current application destinations, duplicate keys, date/currency rules and pre-sync validation checklist.

**Live-schema caution:** the committed legacy `schema.sql` does not describe the current deployed database. It defines `properties.code` and legacy reporting tables, while the live `properties` table reported by the user uses `id, name, rooms, sort`, and the current frontend queries `adr_daily`, `adr_history`, `pace_snapshots`, `cancellations` and `transaction_details`. Do not rerun `schema.sql` against the live project. Obtain a current schema export before proposing further database changes.

## Hybrid ingestion foundation (2026-12-01)

Added `supabase/migrations/202612010001_hybrid_ingestion.sql` as an additive migration for the current application schema. It creates `ingestion_batches` and adds nullable provenance columns (`ingestion_source`, `sync_batch_id`, `source_file`, `external_id`) to the current ADR, reservation, pace, cancellation, and transaction tables when those tables exist.

- `ingestion_source` is separate from the existing reservation `source` field, which means booking channel.
- Historical rows are not automatically labeled as manual because their provenance has not been independently verified.
- `external_id` remains null until Cloudbeds returns a confirmed stable record identifier.
- The migration does not enable API synchronization or alter existing business data.
- Apply this migration to the correct Supabase project before enabling any frontend writes to these new columns.
- The existing manual uploader remains the current operating workflow. The UI has not yet been switched to write batch provenance; that is the next implementation step and must be tested against the live schema after this migration is applied.

Do not run the legacy root `schema.sql` against the live project.


## Dual-mode connection preparation (2026-12-22)

The Cloudbeds Admin interface and Edge Function now support explicit credential modes on the `feat/cloudbeds-dual-mode-readiness` branch:

- **Group API** uses only `CLOUDBEDS_GROUP_API_KEY`. It does not fall back to property credentials.
- **Individual API** uses `CLOUDBEDS_PROPERTY_API_KEY_<HHG properties.id>`, with the existing `CLOUDBEDS_JBH_API_KEY` retained as a JBH-only legacy fallback.
- Connection tests, property verification, and reservation previews receive the selected mode explicitly.
- No API credential is returned to the browser. Group and individual credential presence is reported as metadata only.
- The current JBH secrets are not renamed or deleted.

The UI mode selector is a connection/testing selector, not a production sync switch. Production ingestion remains disabled until API endpoint scopes, response mappings, stable IDs, incremental date semantics, and reconciliation have been validated.

### Database readiness migration

Apply `supabase/migrations/202612220001_cloudbeds_dual_mode_readiness.sql` to the intended Supabase project after reviewing its SQL. It safely ensures ingestion provenance columns and `ingestion_batches`, adds partial unique indexes on non-null upstream `external_id` values, and creates `cloudbeds_sync_state` for per-property/per-report incremental watermarks. Existing manual rows with null `external_id` remain unaffected. No historical values are rewritten.

**Deployment boundary:** GitHub branch changes do not automatically update the deployed Supabase Edge Function. Merge/deploy the branch and deploy `cloudbeds-admin` separately. Apply the migration in Supabase SQL Editor. Do not add the group secret until Cloudbeds supplies it; when received, add it only as `CLOUDBEDS_GROUP_API_KEY` in Supabase Edge Function Secrets.
