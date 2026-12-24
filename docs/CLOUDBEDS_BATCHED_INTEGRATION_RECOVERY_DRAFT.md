# HHG BI Suite — Cloudbeds Batched Integration Recovery Draft

**Status:** Design draft only. Not deployed. No production database changes.
**Base:** `main` at `29bede10aaee110400473f17d7812eca6e01ce29`.
**Purpose:** Replace the current high-cost full promotion path with bounded, resumable processing and validate end-to-end Cloudbeds coverage across all nine HHG properties.

## 1. Current findings

- The current `cloudbeds-full-sync-chunk` Edge Function fetches `getReservations` and `getReservationsWithRateDetails` in pages, writes them to staging, then calls the monolithic `process_cloudbeds_reservation_staging(p_property_id)` after both fetch streams finish.
- The same completion path also calls `sync_cloudbeds_adr_daily` and `snapshot_cloudbeds_pace`.
- The monolithic promotion RPC has previously hit PostgreSQL statement timeouts. A small API fetch chunk does not make the final all-rows database promotion small.
- The function currently uses page-number API pagination. Promotion must not use one unbounded operation over every staged row.
- API endpoint scope, field mapping, stable IDs, date semantics and reconciliation must be confirmed before production sync is enabled.
- The deployed live schema must be introspected after Supabase recovery. Do not apply legacy `schema.sql` or assume a repository migration is already deployed.

## 2. Target architecture

Separate ingestion into independently checkpointed stages:

1. **Discover & verify properties** — retrieve Cloudbeds property list with the authorized credential mode; match exact Cloudbeds property ID and property name to the HHG property master. Only verified mappings can sync.
2. **Fetch reservations** — bounded Cloudbeds API pages into `cloudbeds_reservation_staging`.
3. **Fetch rate details** — bounded pages into `cloudbeds_reservation_rate_staging`, independently checkpointed from reservations.
4. **Promote reservation batches** — process a small bounded set of staged rows per RPC invocation; never run the old all-property monolithic promotion in the request path.
5. **Sync cancellations** — use confirmed Cloudbeds endpoint/event semantics; preserve cancellation timestamp and source status.
6. **Sync ADR / room revenue** — use the verified report endpoint and definitions; preserve stay/business date, currency, tax inclusion and snapshot date.
7. **Sync pace** — only if Cloudbeds API/Insights entitlement provides equivalent data. Otherwise derive pace from immutable reservation snapshots using a documented, tested calculation. Never overwrite historical snapshots with current-state data.
8. **Sync transactions/folio details** — only after confirming endpoint, permissions, stable transaction ID and accounting classification rules.
9. **Reconcile** — compare source totals, staging totals, promoted totals, unique IDs, date coverage and per-property watermarks before marking a report complete.

Each stage has its own status, cursor/watermark, attempt count, last error, lease, counts and last successful timestamp. A failure in one report must not reset or silently mark other reports complete.

## 3. Bounded promotion contract

Proposed RPC concept: `process_cloudbeds_reservation_staging_batch`.

Inputs (final names/types to be chosen after live-schema inspection):
- `p_property_id`
- `p_after_staging_id` or a stable keyset cursor
- `p_batch_size` (initial conservative target: 50–100 rows; tune from measured query duration)
- optional `p_sync_batch_id`

Behavior:
- Validate property mapping and batch bounds.
- Select only the next bounded set of staged records in deterministic order.
- Promote only that set to the normalized production reservation/cancellation destination.
- Use Cloudbeds reservation ID + property scope as the idempotency key; never deduplicate by guest name, stay dates, or amount.
- Use `INSERT ... ON CONFLICT ... DO UPDATE` with explicit field ownership. Do not overwrite fields that are not supplied by the source.
- Keep each call short and transactionally atomic for that batch.
- Return processed count, inserted/updated counts where measurable, next cursor, `has_more`, and sanitized error/status.
- Re-running the same batch must not create duplicates or double-count room nights/revenue.
- Do not expand all JSON rate details for the entire property in one statement. Process only the selected batch.
- Avoid holding a database transaction open while calling Cloudbeds over HTTP.

The actual staging primary key and production unique constraints must be confirmed from the live schema before writing this RPC. If staging rows can be updated while promotion is in progress, define a deterministic cutoff/watermark so records are not skipped.

## 4. Edge Function orchestration

Refactor `cloudbeds-full-sync-chunk` into a bounded orchestrator:

- One invocation performs a strict maximum number of API pages and/or DB batches, with a hard runtime budget below the Edge Function limit.
- Fetch reservations and rate details independently and persist each cursor after successful staging writes.
- Promote at most one or a few DB batches per invocation.
- Use a per-property/report lease or atomic claim to prevent overlapping workers. A stale lease can be reclaimed after a defined timeout.
- Use exponential backoff with jitter for transient 429/5xx/network failures; honor Cloudbeds rate-limit headers when available.
- Do not retry permanent 401/403/scope/mapping errors indefinitely.
- Persist attempt count and sanitized last error; never log API keys, service-role keys, guest PII, or payment-card data.
- A retry resumes from the last committed cursor. It must not reset a completed fetch stage or restart every property.
- Manual reset must be an explicit admin-only action with a clear audit record.
- Keep a global concurrency cap. Start with one property worker at a time until load tests prove a safe higher limit.

## 5. Data contract and source-of-truth rules

- Internal relationship key: `properties.id`.
- External property key: verified Cloudbeds property ID.
- Reservation idempotency key: `(property_id, cloudbeds_reservation_id)` or `(property_id, external_id)` after live constraint verification.
- Transaction idempotency key: verified Cloudbeds transaction ID + property scope.
- Preserve raw Cloudbeds status and source/channel values; derive normalized values separately.
- Preserve booking-created time, last-modified time, check-in, check-out and cancellation time as distinct fields.
- Store timestamps in a consistent timezone-aware representation and derive property-local business dates using each property's configured timezone.
- Confirm currency and whether revenue includes taxes, fees, discounts, refunds or adjustments before writing financial facts.
- Never treat payments/deposits as earned room revenue.
- Keep manual-import provenance separate from API provenance. Existing historical/manual rows must not be relabeled or overwritten merely because API sync is enabled.
- Preserve existing Revenue Monitoring exclusions and classifications (voids, refunds, taxes, fees, deposits, inter-entity transfers and sample/test rows).

## 6. Incremental sync and change capture

- Prefer Cloudbeds `dateModified` / update filters when the API supports reliable inclusive windows.
- Use a small overlap window and idempotent upserts to protect against late updates and timestamp boundary issues.
- Persist a per-property, per-report high-water mark only after all pages and reconciliation for that window succeed.
- If the endpoint has no reliable modified-since filter, use bounded rolling lookback plus stable-ID reconciliation; document the cost and retention window.
- Handle deletions/cancellations explicitly; absence from a response is not proof of deletion.
- Keep a periodic deeper reconciliation separate from frequent incremental sync.

## 7. Observability and reconciliation

For every property/report/batch record:
- run ID and batch ID
- HHG property ID and verified Cloudbeds property ID
- endpoint/report type and requested date window
- API page/cursor and DB cursor
- rows fetched, staged, promoted, inserted, updated, skipped and rejected
- start/end time and duration
- retry count, HTTP status and sanitized error code
- last successful watermark

A report is **complete** only when:
- all source pages are exhausted;
- every staged row in the selected cutoff has been promoted or explicitly quarantined;
- no unresolved batch remains;
- stable-ID duplicate checks pass;
- counts and financial/date totals reconcile within documented tolerances;
- the success watermark is committed.

Dashboard freshness should display last successful sync and partial/stale status, not just last attempted run.

## 8. Rollout and safety gates

### Gate 0 — Platform recovery
- Confirm Supabase restart completed.
- Confirm PostgreSQL direct query is stable.
- Confirm PostgREST schema cache loads repeatedly.
- Confirm Data API and Auth return successful responses.
- Review CPU, memory, disk throughput and Disk I/O Budget after the resize.
- Keep all 29 scheduled jobs paused until the later gates pass.

### Gate 1 — Read-only schema and API audit
- Export actual live schema: tables, columns, types, PKs, unique constraints, indexes, RLS and policies.
- Confirm deployed migrations and Edge Function versions; do not infer deployment from GitHub branch state.
- Confirm credential mode and test Cloudbeds property discovery without writing production records.
- Verify all nine property names and Cloudbeds IDs.
- Confirm endpoints/scopes, pagination, rate limits, date semantics and stable IDs.

### Gate 2 — Staging-only validation
- Fetch one property's bounded API pages into staging.
- Compare API page totals and staging unique IDs.
- Test retry/resume and overlapping invocation protection.
- No production reporting writes.

### Gate 3 — One-property promotion
- Run the new batch RPC on one property with conservative batch size.
- Reconcile reservation counts, status changes, cancellations, room nights and rate detail totals.
- Measure query duration, CPU and disk I/O per batch.
- Stop automatically if timeouts, elevated error rate or resource thresholds recur.

### Gate 4 — Nine-property controlled rollout
- Expand sequentially, not nine concurrent full syncs.
- Reconcile each property separately.
- Enable only the verified report schedules.
- Retain manual upload as fallback until a defined parallel-run period has passed.

## 9. Explicit non-goals during recovery

- Do not truncate or delete production or staging data.
- Do not run the monolithic `process_cloudbeds_reservation_staging` against all staged rows.
- Do not increase statement timeouts as the primary fix.
- Do not enable every cron job at once.
- Do not apply `schema.sql` to the live database.
- Do not enable RLS or change policies without reviewing the live policies and required service-role access.
- Do not assume standard PMS API exposes Pace, ADR or folio reports until endpoint entitlement is confirmed.
- Do not put credentials in frontend code, GitHub, SQL scripts or logs.

## 10. Definition of done

- All nine verified Cloudbeds properties sync without manual report downloads for the approved report set.
- Every report has independent incremental state and a reliable last-success watermark.
- Interrupted runs resume without duplicates or skipped records.
- Reservations, cancellations, ADR, Pace and transactions are reconciled to Cloudbeds source definitions and approved accounting rules.
- No sync path requires a single unbounded database transaction.
- Normal application login, dashboard reads and sync processing coexist without sustained CPU saturation, disk I/O exhaustion or persistent 5xx errors.
- Scheduled sync is re-enabled gradually with monitoring and a tested pause/rollback procedure.

**Current status:** Draft only. No migration, Edge Function, cron schedule or production data was changed by this document.
