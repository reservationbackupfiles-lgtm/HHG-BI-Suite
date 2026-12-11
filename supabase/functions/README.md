# Supabase Edge Functions

## Cloudbeds admin integration

The `cloudbeds-admin` Edge Function provides authenticated admin operations for Cloudbeds connection checks and universal HHG property mapping. Cloudbeds credentials are read only from Supabase Edge Function secrets. They are never returned to the browser.

### Supported actions

- `status`: reads current mappings and latest sync status; makes no Cloudbeds request.
- `save_mapping`: saves a Cloudbeds Property ID as `pending`; rejects duplicate Cloudbeds IDs.
- `verify_mapping`: checks the saved ID against Cloudbeds `getHotels`, compares the Cloudbeds property name with the HHG property name, and marks the mapping `verified` only when both checks pass.
- `test_jbh`: backward-compatible read-only connection test for the existing JBH credential.
- `preview_reservations`: retrieves at most five recent reservations for a verified property mapping, excludes guest details, returns response-shape/status metadata only, and does not write to HHG tables.

Verification is generic and works for any current or future row in `public.properties`. It does not import reservations, ADR, Pace, folio, or other production data. Production synchronization remains disabled.

### Credential resolution

Configure one of the following in Supabase Edge Function Secrets:

1. **Group-level key (preferred when Cloudbeds has authorized group access):**
   `CLOUDBEDS_GROUP_API_KEY`

2. **Property-level key (one secret per HHG property database ID):**
   `CLOUDBEDS_PROPERTY_API_KEY_<HHG_PROPERTY_DATABASE_ID>`

   Example secret name format: `CLOUDBEDS_PROPERTY_API_KEY_12`. Replace `12` with the actual numeric `properties.id` for that property. Adding a new property does not require code changes; configure its secret if it uses a separate property-level API key.

3. **Legacy JBH compatibility:**
   `CLOUDBEDS_JBH_API_KEY` remains supported for the existing J Boutique Hotel setup.

The verifier tries the group key, then the matching property-level key, and the legacy JBH key only for J Boutique Hotel. A group key works across properties only if Cloudbeds has explicitly enabled group/organization access for that credential. A property-level key normally exposes only the property that authorized it.

Cloudbeds API keys are sent server-to-server in the `x-api-key` header. Do not put API keys, Client Secrets, or the Supabase service-role key in GitHub, frontend code, SQL, screenshots, or chat.

### Set secrets

Run locally in a trusted terminal after linking the correct Supabase project. Do not paste actual secret values into this repository.

Group-level example:

```bash
supabase secrets set CLOUDBEDS_GROUP_API_KEY="YOUR_GROUP_API_KEY"
```

Property-level example:

```bash
supabase secrets set CLOUDBEDS_PROPERTY_API_KEY_12="YOUR_PROPERTY_API_KEY"
```

The names and values above are examples. Use the actual property database ID from `public.properties`.

### Deploy

After reviewing and merging the code into the deployment branch, link the correct Supabase project and deploy the Edge Function:

```bash
supabase login
supabase link --project-ref YOUR_SUPABASE_PROJECT_REF
supabase functions deploy cloudbeds-admin
```

Do not run deployment commands against an unconfirmed project. This code update does not itself deploy the function to Supabase. No database migration is required for the verification action because the existing mapping table already contains `mapping_status`, `verified_at`, and `verified_by`.

### Verification behavior and safety

- The signed-in user must be authenticated and have `profiles.role = 'admin'`.
- The saved Cloudbeds ID must appear in the Cloudbeds account accessible to one of the configured credentials.
- The returned Cloudbeds property name must match the HHG property name (allowing a longer Cloudbeds name that includes the HHG name, such as a city suffix).
- Failed or mismatched verification leaves the mapping `pending`; it is not eligible for synchronization.
- Re-verification first clears the prior verified state, preventing stale verification from surviving a failed check.
- Verification attempts are recorded in `cloudbeds_sync_log`.
- The Cloudbeds `getHotels` list is read with pagination; no production data is changed.

### Existing manual workflow

The existing manual CSV/XLSX importer and Pace/ADR/Reservations reporting workflow remain unchanged. Do not enable automated synchronization until endpoint scopes, field mappings, date semantics, stable identifiers, and totals have been reconciled against Cloudbeds exports.


### Paginated reservation preview
`preview_reservations` requests up to five pages of 100 recent reservations for a verified property. It does not request guest details or custom fields and returns only aggregate status counts, field names, and field-type counts. It never writes reservation data to HHG tables.


### Reservation mapping preview
The read-only reservation preview returns up to ten normalized sample rows using a strict whitelist: masked reservation reference, created/modified timestamps, arrival/departure dates, normalized status, adult/child counts, balance, and booking channel. Guest names, guest IDs, profiles, third-party identifiers, and custom fields are not returned. Candidate field mappings are illustrative only and are not written to any HHG table.


### Reservation financial and room detail preview
The bounded read-only preview additionally calls `getReservation` for up to three recent reservations and `getReservationsWithRateDetails` for the same sample IDs. It returns only whitelisted financial totals/balance breakdown keys, room allocation counts and non-guest room field names, plus rate-detail response metadata. Guest PII and custom-field values are not returned. No HHG database writes are performed.
