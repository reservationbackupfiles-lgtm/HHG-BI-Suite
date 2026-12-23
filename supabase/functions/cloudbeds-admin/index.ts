// HHG BI Suite — universal Cloudbeds admin, property mapping and verification
// API credentials remain server-side in Supabase Edge Function secrets.
// This function verifies mappings and offers a bounded, read-only reservation preview; it does not synchronize production data.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const CLOUDBEDS_BASE = "https://api.cloudbeds.com/api/v1.3";

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
function normalizeName(value: unknown) {
  return String(value ?? "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}
function namesMatch(hhgName: string, cloudbedsName: string) {
  const a = normalizeName(hhgName);
  const b = normalizeName(cloudbedsName);
  if (!a || !b) return false;
  // Permit a short HHG display name when it is a complete leading phrase
  // in the longer, official Cloudbeds property name (e.g. "H Hotel"
  // and "H Hotel El Nido - Vegan Friendly Hotel").
  const exactLeadingName = b.startsWith(a + " ") || a.startsWith(b + " ");
  return a === b || exactLeadingName ||
    (Math.min(a.length, b.length) >= 8 && (a.includes(b) || b.includes(a)));
}
function extractHotels(payload: any): any[] {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.data?.hotels)) return payload.data.hotels;
  if (Array.isArray(payload?.hotels)) return payload.hotels;
  if (Array.isArray(payload?.results)) return payload.results;
  return [];
}
async function fetchHotels(apiKey: string) {
  const all: any[] = [];
  const pageSize = 50;
  for (let pageNumber = 1; pageNumber <= 20; pageNumber++) {
    const url = new URL(CLOUDBEDS_BASE + "/getHotels");
    url.searchParams.set("pageNumber", String(pageNumber));
    url.searchParams.set("pageSize", String(pageSize));
    const response = await fetch(url, {
      method: "GET",
      headers: { "accept": "application/json", "x-api-key": apiKey },
      signal: AbortSignal.timeout(15000),
    });
    const raw = await response.text();
    let payload: any;
    try { payload = raw ? JSON.parse(raw) : null; }
    catch { throw new Error("Cloudbeds returned a non-JSON response."); }
    if (!response.ok) {
      const message = payload?.message || payload?.error || "Cloudbeds API request failed.";
      throw new Error("Cloudbeds HTTP " + response.status + ": " + String(message).slice(0, 300));
    }
    if (payload?.success === false) {
      throw new Error(String(payload?.message || payload?.error || "Cloudbeds rejected the request.").slice(0, 300));
    }
    const hotels = extractHotels(payload);
    all.push(...hotels);
    if (hotels.length < pageSize) break;
  }
  return all;
}
function extractReservations(payload: any): any[] {
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload?.data?.reservations)) return payload.data.reservations;
  if (Array.isArray(payload?.data?.items)) return payload.data.items;
  if (Array.isArray(payload?.reservations)) return payload.reservations;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
}
function summarizeReservationPreview(payload: any) {
  const reservations = extractReservations(payload);
  const statuses: Record<string, number> = {};
  for (const reservation of reservations) {
    const status = String(reservation?.status ?? reservation?.reservationStatus ?? "unknown");
    statuses[status] = (statuses[status] ?? 0) + 1;
  }
  const first = reservations[0];
  return {
    response_keys: payload && typeof payload === "object" ? Object.keys(payload) : [],
    data_shape: Array.isArray(payload?.data) ? "data[]"
      : Array.isArray(payload?.data?.reservations) ? "data.reservations[]"
      : Array.isArray(payload?.data?.items) ? "data.items[]"
      : Array.isArray(payload?.reservations) ? "reservations[]"
      : Array.isArray(payload?.items) ? "items[]" : "unrecognized",
    records_in_preview_page: reservations.length,
    total_records_reported: Number(payload?.total ?? payload?.count ?? payload?.data?.total ?? payload?.data?.count ?? reservations.length),
    status_counts_on_preview_page: statuses,
    first_record_field_names: first && typeof first === "object" ? Object.keys(first) : [],
  };
}
type CredentialMode = "group" | "individual";
function credentialCandidates(hhgPropertyId: number, propertyName: string, mode: CredentialMode) {
  const candidates: { source: string; key: string }[] = [];
  if (mode === "group") {
    const groupKey = Deno.env.get("CLOUDBEDS_GROUP_API_KEY");
    if (groupKey) candidates.push({ source: "group", key: groupKey });
    return candidates;
  }
  const propertyKey = Deno.env.get("CLOUDBEDS_PROPERTY_API_KEY_" + hhgPropertyId);
  if (propertyKey) candidates.push({ source: "property", key: propertyKey });
  // Backward compatibility for the existing JBH-only credential. Never used in Group mode.
  if (normalizeName(propertyName).includes("j boutique hotel")) {
    const legacyJbhKey = Deno.env.get("CLOUDBEDS_JBH_API_KEY");
    if (legacyJbhKey) candidates.push({ source: "legacy_jbh", key: legacyJbhKey });
  }
  return candidates;
}
function validCredentialMode(value: unknown): CredentialMode {
  return value === "individual" ? "individual" : "group";
}
function credentialStatus() {
  const env = Deno.env.toObject();
  return {
    group_configured: Boolean(env.CLOUDBEDS_GROUP_API_KEY),
    individual_configured_count: Object.keys(env).filter((key) => /^CLOUDBEDS_PROPERTY_API_KEY_\d+$/.test(key)).length +
      (env.CLOUDBEDS_JBH_API_KEY ? 1 : 0),
    legacy_jbh_configured: Boolean(env.CLOUDBEDS_JBH_API_KEY),
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ stage: "method", error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return json({ stage: "environment", error: "Supabase function environment is incomplete." }, 500);

  const auth = req.headers.get("Authorization");
  if (!auth?.startsWith("Bearer ")) return json({ stage: "authentication", error: "Authentication required." }, 401);

  const userClient = createClient(url, anon, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) return json({ stage: "authentication", error: "Invalid or expired session." }, 401);

  const adminClient = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error: profileError } = await adminClient
    .from("profiles").select("role").eq("id", userData.user.id).maybeSingle();

  if (profileError) return json({ stage: "profile_lookup", error: "Unable to verify HHG access.", details: profileError.message, code: profileError.code }, 500);
  if (profile?.role !== "admin") return json({ stage: "authorization", error: "Admin access required." }, 403);

  let body: { action?: string; hhg_property_id?: number; cloudbeds_property_id?: string; cloudbeds_property_name?: string; credential_mode?: CredentialMode; start_page?: number; max_pages?: number };
  try { body = await req.json(); }
  catch { return json({ stage: "request_body", error: "A JSON request body is required." }, 400); }
  const credentialMode = validCredentialMode(body.credential_mode);

  if (body.action === "test_property") {
    const propertyId = Number(body.hhg_property_id);
    if (!Number.isInteger(propertyId) || propertyId <= 0) return json({ stage: "mapping_validation", error: "A valid HHG property ID is required." }, 400);
    const { data: property, error: propertyError } = await adminClient.from("properties").select("id, name").eq("id", propertyId).maybeSingle();
    if (propertyError) return json({ stage: "property_validation", error: "Unable to load HHG property.", details: propertyError.message, code: propertyError.code }, 500);
    if (!property) return json({ stage: "mapping_validation", error: "The selected HHG property does not exist." }, 404);
    const { data: mapping, error: mappingError } = await adminClient.from("cloudbeds_property_map").select("cloudbeds_property_id, mapping_status").eq("hhg_property_id", propertyId).maybeSingle();
    if (mappingError) return json({ stage: "mapping_lookup", error: "Unable to load saved property mapping.", details: mappingError.message, code: mappingError.code }, 500);
    if (!mapping?.cloudbeds_property_id || mapping.mapping_status !== "verified") return json({ stage: "mapping_validation", error: "Only a verified Cloudbeds property mapping can be tested." }, 409);
    const candidates = credentialCandidates(propertyId, String(property.name || ""), credentialMode);
    if (!candidates.length) return json({ stage: "cloudbeds_credentials", error: "No Cloudbeds API key is configured for this property.", details: "Configure CLOUDBEDS_GROUP_API_KEY or CLOUDBEDS_PROPERTY_API_KEY_" + propertyId + " in Supabase Edge Function Secrets." }, 400);
    let lastError = "";
    for (const candidate of candidates) {
      try {
        const hotels = await fetchHotels(candidate.key);
        const match = hotels.find((hotel) => String(hotel?.propertyID ?? hotel?.propertyId ?? hotel?.id ?? "") === String(mapping.cloudbeds_property_id));
        if (!match) { lastError = "The credential can access Cloudbeds, but the mapped property ID was not returned."; continue; }
        const cloudbedsName = String(match?.propertyName ?? match?.name ?? match?.hotelName ?? "").trim();
        if (!namesMatch(String(property.name || ""), cloudbedsName)) return json({ ok: false, stage: "property_name_mismatch", error: "Cloudbeds property ID matched, but the property name did not sufficiently match.", hhg_property_name: property.name, cloudbeds_property_name: cloudbedsName }, 422);
        return json({ ok: true, action: "test_property", property: String(property.name || ""), cloudbeds_property_id: String(mapping.cloudbeds_property_id), credential_type: candidate.source, cloudbeds_status: 200, note: "Read-only connection test. No HHG production data was changed." });
      } catch (error) { lastError = error instanceof Error ? error.message : "Cloudbeds API request failed."; }
    }
    return json({ ok: false, stage: "cloudbeds_api", error: "Cloudbeds connection test failed for the selected property.", details: lastError || "No configured credential could access the mapped property." }, 502);
  }

  if (body.action === "sync_reservations_batch") {
    const propertyId = Number(body.hhg_property_id);
    const startPage = Math.max(1, Math.floor(Number(body.start_page) || 1));
    const maxPages = Math.min(5, Math.max(1, Math.floor(Number(body.max_pages) || 5)));
    if (!Number.isInteger(propertyId) || propertyId <= 0) return json({ stage: "mapping_validation", error: "A valid HHG property ID is required." }, 400);
    const { data: property, error: propertyError } = await adminClient.from("properties").select("id, name").eq("id", propertyId).maybeSingle();
    if (propertyError) return json({ stage: "property_validation", error: "Unable to load HHG property.", details: propertyError.message }, 500);
    if (!property) return json({ stage: "mapping_validation", error: "The selected HHG property does not exist." }, 404);
    const { data: mapping, error: mappingError } = await adminClient.from("cloudbeds_property_map").select("cloudbeds_property_id, mapping_status").eq("hhg_property_id", propertyId).maybeSingle();
    if (mappingError) return json({ stage: "mapping_lookup", error: "Unable to load saved property mapping.", details: mappingError.message }, 500);
    if (!mapping?.cloudbeds_property_id || mapping.mapping_status !== "verified") return json({ stage: "mapping_validation", error: "Only a verified Cloudbeds property mapping can be imported." }, 409);
    const candidates = credentialCandidates(propertyId, String(property.name || ""), credentialMode);
    if (!candidates.length) return json({ stage: "cloudbeds_credentials", error: "No Cloudbeds API key is configured for this property." }, 400);
    let selected: any = null, lastError = "";
    for (const candidate of candidates) {
      try {
        const hotels = await fetchHotels(candidate.key);
        const match = hotels.find((hotel: any) => String(hotel?.propertyID ?? hotel?.propertyId ?? hotel?.id ?? "") === String(mapping.cloudbeds_property_id));
        if (match && namesMatch(String(property.name || ""), String(match?.propertyName ?? match?.name ?? match?.hotelName ?? ""))) { selected = candidate; break; }
        lastError = "The credential could not verify the mapped Cloudbeds property.";
      } catch (error) { lastError = error instanceof Error ? error.message : "Cloudbeds credential check failed."; }
    }
    if (!selected) return json({ stage: "cloudbeds_property_match", error: "Cloudbeds property verification failed.", details: lastError }, 422);
    const rows: any[] = [];
    let totalReported: number | null = null, pagesFetched = 0;
    try {
      for (let page = startPage; page < startPage + maxPages; page++) {
        const endpoint = new URL(CLOUDBEDS_BASE + "/getReservations");
        endpoint.searchParams.set("propertyID", String(mapping.cloudbeds_property_id));
        endpoint.searchParams.set("pageNumber", String(page));
        endpoint.searchParams.set("pageSize", "100");
        endpoint.searchParams.set("sortByRecent", "true");
        endpoint.searchParams.set("includeGuestsDetails", "false");
        endpoint.searchParams.set("includeCustomFields", "false");
        const response = await fetch(endpoint, { headers: { "accept": "application/json", "x-api-key": selected.key }, signal: AbortSignal.timeout(20000) });
        const raw = await response.text(); let payload: any;
        try { payload = raw ? JSON.parse(raw) : null; } catch { throw new Error("Cloudbeds returned a non-JSON reservations response."); }
        if (!response.ok || payload?.success === false) throw new Error("Cloudbeds reservations HTTP " + response.status + ": " + String(payload?.message || payload?.error || "Request failed").slice(0, 200));
        const reservations = extractReservations(payload);
        const reported = Number(payload?.total ?? payload?.count ?? payload?.data?.total ?? payload?.data?.count);
        if (Number.isFinite(reported) && reported >= 0) totalReported = reported;
        for (const record of reservations) {
          const externalId = String(record?.reservationID ?? "").trim();
          if (!externalId) continue;
          rows.push({
            property_id: propertyId,
            cloudbeds_property_id: String(mapping.cloudbeds_property_id),
            cloudbeds_reservation_id: externalId,
            booking_created_at: record?.dateCreated == null ? null : String(record.dateCreated),
            last_modified_at: record?.dateModified == null ? null : String(record.dateModified),
            check_in: record?.startDate || null,
            check_out: record?.endDate || null,
            status: String(record?.status ?? record?.reservationStatus ?? "unknown"),
            adults: record?.adults == null ? null : Number(record.adults),
            children: record?.children == null ? null : Number(record.children),
            balance: record?.balance == null ? null : Number(record.balance),
            source_name: record?.sourceName == null ? null : String(record.sourceName),
            source_id: record?.sourceID == null ? null : String(record.sourceID),
            last_synced_at: new Date().toISOString()
          });
        }
        pagesFetched++;
        if (reservations.length < 100) break;
      }
    } catch (error) {
      return json({ stage: "cloudbeds_reservations", error: "Reservation batch could not be fetched.", details: error instanceof Error ? error.message : "Cloudbeds request failed.", pages_fetched: pagesFetched, rows_fetched: rows.length }, 502);
    }
    if (rows.length) {
      const { error: writeError } = await adminClient.from("cloudbeds_reservation_staging").upsert(rows, { onConflict: "property_id,cloudbeds_reservation_id" });
      if (writeError) return json({ stage: "staging_write", error: "Fetched reservations but could not save the staging batch.", details: writeError.message, code: writeError.code }, 500);
    }
    const nextPage = startPage + pagesFetched;
    const done = totalReported !== null ? nextPage > Math.ceil(totalReported / 100) : rows.length < maxPages * 100;
    await adminClient.from("cloudbeds_sync_log").insert({
      requested_by: userData.user.id, hhg_property_id: propertyId,
      cloudbeds_property_id: String(mapping.cloudbeds_property_id),
      sync_type: "reservation_staging_import", endpoint: "/getReservations",
      rows_fetched: rows.length, rows_inserted: rows.length, status: "success",
      message: "Read-only-source reservation records saved to staging only; no production reporting tables changed."
    });
    return json({
      ok: true, action: "sync_reservations_batch", property: String(property.name || ""),
      credential_type: selected.source, pages_fetched: pagesFetched, rows_fetched: rows.length,
      next_page: nextPage, total_records_reported: totalReported, done,
      destination: "cloudbeds_reservation_staging",
      pii_excluded: true,
      note: "Saved a deduplicated batch to the isolated Cloudbeds staging table. Production reservations, ADR, Pace and transaction tables were not changed."
    });
  }

  if (body.action === "preview_reservations") {
    const propertyId = Number(body.hhg_property_id);
    if (!Number.isInteger(propertyId) || propertyId <= 0) return json({ stage: "mapping_validation", error: "A valid HHG property ID is required." }, 400);
    const { data: property, error: propertyError } = await adminClient.from("properties").select("id, name").eq("id", propertyId).maybeSingle();
    if (propertyError) return json({ stage: "property_validation", error: "Unable to load HHG property.", details: propertyError.message, code: propertyError.code }, 500);
    if (!property) return json({ stage: "mapping_validation", error: "The selected HHG property does not exist." }, 404);
    const { data: mapping, error: mappingError } = await adminClient.from("cloudbeds_property_map").select("hhg_property_id, cloudbeds_property_id, mapping_status").eq("hhg_property_id", propertyId).maybeSingle();
    if (mappingError) return json({ stage: "mapping_lookup", error: "Unable to load saved property mapping.", details: mappingError.message, code: mappingError.code }, 500);
    if (!mapping?.cloudbeds_property_id || mapping.mapping_status !== "verified") return json({ stage: "mapping_validation", error: "Only a verified Cloudbeds property mapping can be previewed." }, 409);
    const candidates = credentialCandidates(propertyId, String(property.name || ""), credentialMode);
    if (!candidates.length) return json({ stage: "cloudbeds_credentials", error: "No Cloudbeds API key is configured for this property." }, 400);
    const pageSize = 100, maxPages = 5;
    let selectedCredential = "", lastError = "", pagesFetched = 0, records: any[] = [], totalReported: number | null = null, responseShape = "unrecognized";
    for (const candidate of candidates) {
      const candidateRecords: any[] = []; let candidatePages = 0, candidateTotal: number | null = null, candidateShape = "unrecognized";
      try {
        for (let pageNumber = 1; pageNumber <= maxPages; pageNumber++) {
          const endpoint = new URL(CLOUDBEDS_BASE + "/getReservations");
          endpoint.searchParams.set("propertyID", String(mapping.cloudbeds_property_id));
          endpoint.searchParams.set("pageNumber", String(pageNumber));
          endpoint.searchParams.set("pageSize", String(pageSize));
          endpoint.searchParams.set("sortByRecent", "true");
          endpoint.searchParams.set("includeGuestsDetails", "false");
          endpoint.searchParams.set("includeCustomFields", "false");
          const response = await fetch(endpoint, { method: "GET", headers: { "accept": "application/json", "x-api-key": candidate.key }, signal: AbortSignal.timeout(20000) });
          const raw = await response.text(); let payload: any;
          try { payload = raw ? JSON.parse(raw) : null; } catch { throw new Error("Cloudbeds returned a non-JSON reservations response."); }
          if (!response.ok) throw new Error("Cloudbeds HTTP " + response.status + ": " + String(payload?.message || payload?.error || "Reservations request failed.").slice(0, 250));
          if (payload?.success === false) throw new Error(String(payload?.message || payload?.error || "Cloudbeds rejected the request.").slice(0, 250));
          const pageRecords = extractReservations(payload);
          if (candidateShape === "unrecognized") candidateShape = Array.isArray(payload?.data) ? "data[]" : Array.isArray(payload?.data?.reservations) ? "data.reservations[]" : Array.isArray(payload?.data?.items) ? "data.items[]" : Array.isArray(payload?.reservations) ? "reservations[]" : Array.isArray(payload?.items) ? "items[]" : "unrecognized";
          const reported = Number(payload?.total ?? payload?.count ?? payload?.data?.total ?? payload?.data?.count);
          if (Number.isFinite(reported) && reported >= 0) candidateTotal = reported;
          candidateRecords.push(...pageRecords); candidatePages = pageNumber;
          if (pageRecords.length < pageSize) break;
        }
        selectedCredential = candidate.source; records = candidateRecords; pagesFetched = candidatePages; totalReported = candidateTotal; responseShape = candidateShape; break;
      } catch (error) { lastError = error instanceof Error ? error.message : "Cloudbeds reservations request failed."; }
    }
    if (!selectedCredential) {
      const hint = /403|scope|forbidden|unauthorized/i.test(lastError) ? " Confirm that this API key has read:reservation permission." : "";
      return json({ ok: false, stage: "cloudbeds_reservations", error: "Reservations could not be retrieved for the selected property.", details: (lastError || "No authorized credential could read this property.") + hint, note: "Read-only paginated preview. No HHG records were changed." }, 502);
    }
    const statusCounts: Record<string, number> = {}, fieldTypes: Record<string, Record<string, number>> = {};
    for (const record of records) {
      const status = String(record?.status ?? record?.reservationStatus ?? "unknown").toLowerCase(); statusCounts[status] = (statusCounts[status] ?? 0) + 1;
      if (record && typeof record === "object" && !Array.isArray(record)) for (const [key, value] of Object.entries(record)) { const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value; fieldTypes[key] ??= {}; fieldTypes[key][type] = (fieldTypes[key][type] ?? 0) + 1; }
    }
    const fieldNames = Object.keys(fieldTypes).sort();
    const normalizeStatus = (value: unknown) => {
      const status = String(value ?? "unknown").trim().toLowerCase().replace(/[\s-]+/g, "_");
      const aliases: Record<string, string> = {
        canceled: "cancelled",
        cancelled: "cancelled",
        confirmed: "confirmed",
        "checked_in": "checked_in",
        "checked_out": "checked_out",
        "no_show": "no_show",
      };
      return aliases[status] || status || "unknown";
    };
    const asNumberOrNull = (value: unknown) => {
      if (value === null || value === undefined || value === "") return null;
      const number = Number(value);
      return Number.isFinite(number) ? number : null;
    };
    const detailSamples: any[] = [];
    const detailErrors: string[] = [];
    const detailCandidates = records.filter((record: any) => record?.reservationID).slice(0, 3);
    for (const candidateRecord of detailCandidates) {
      const reservationId = String(candidateRecord.reservationID);
      try {
        const detailUrl = new URL(CLOUDBEDS_BASE + "/getReservation");
        detailUrl.searchParams.set("propertyID", String(mapping.cloudbeds_property_id));
        detailUrl.searchParams.set("reservationID", reservationId);
        const detailResponse = await fetch(detailUrl, {
          method: "GET",
          headers: { "accept": "application/json", "x-api-key": selectedCredential === "legacy_jbh" ? (Deno.env.get("CLOUDBEDS_JBH_API_KEY") || "") : (candidates.find((c: any) => c.source === selectedCredential)?.key || "") },
          signal: AbortSignal.timeout(15000),
        });
        const detailRaw = await detailResponse.text();
        let detailPayload: any;
        try { detailPayload = detailRaw ? JSON.parse(detailRaw) : null; } catch { throw new Error("Non-JSON getReservation response."); }
        if (!detailResponse.ok || detailPayload?.success === false) {
          throw new Error("getReservation HTTP " + detailResponse.status + ": " + String(detailPayload?.message || detailPayload?.error || "Request failed").slice(0, 180));
        }
        const detail = detailPayload?.data && !Array.isArray(detailPayload.data) ? detailPayload.data : detailPayload;
        const assigned = Array.isArray(detail?.assigned) ? detail.assigned : Array.isArray(detail?.rooms?.assigned) ? detail.rooms.assigned : [];
        const unassigned = Array.isArray(detail?.unassigned) ? detail.unassigned : Array.isArray(detail?.rooms?.unassigned) ? detail.rooms.unassigned : [];
        const balanceDetailed = detail?.balanceDetailed && typeof detail.balanceDetailed === "object" ? detail.balanceDetailed : {};
        detailSamples.push({
          reservation_ref: "…" + reservationId.slice(-4),
          detail_field_names: Object.keys(detail || {}).filter((key: string) => !["guestName","guest","guestDetails","guestID","profileID","email","phone","address","customFields"].includes(key)).sort(),
          total: asNumberOrNull(detail?.total),
          balance: asNumberOrNull(detail?.balance),
          paid: asNumberOrNull(detail?.paid ?? balanceDetailed?.paid),
          balance_breakdown: {
            keys: Object.keys(balanceDetailed).sort(),
            subtotal: asNumberOrNull(balanceDetailed?.subTotal),
            additional_items: asNumberOrNull(balanceDetailed?.additionalItems),
            taxes_fees: asNumberOrNull(balanceDetailed?.taxesFees),
            grand_total: asNumberOrNull(balanceDetailed?.grandTotal),
            paid: asNumberOrNull(balanceDetailed?.paid),
          },
          assigned_room_count: assigned.length,
          unassigned_room_count: unassigned.length,
          room_array_field_names: [...new Set([...assigned, ...unassigned].flatMap((room: any) => Object.keys(room || {}).filter((key: string) => !/guest|name|email|phone/i.test(key))))].sort(),
        });
      } catch (error) {
        detailErrors.push("…" + reservationId.slice(-4) + ": " + (error instanceof Error ? error.message : "Detail request failed"));
      }
    }

    let rateDetailsSummary: any = { attempted: false, note: "Not requested." };
    const rateIds = detailCandidates.map((record: any) => String(record.reservationID)).filter(Boolean);
    if (rateIds.length) {
      try {
        const rateUrl = new URL(CLOUDBEDS_BASE + "/getReservationsWithRateDetails");
        rateUrl.searchParams.set("propertyID", String(mapping.cloudbeds_property_id));
        rateUrl.searchParams.set("reservationID", rateIds.join(","));
        const rateResponse = await fetch(rateUrl, {
          method: "GET",
          headers: { "accept": "application/json", "x-api-key": candidates.find((c: any) => c.source === selectedCredential)?.key || Deno.env.get("CLOUDBEDS_JBH_API_KEY") || "" },
          signal: AbortSignal.timeout(15000),
        });
        const rateRaw = await rateResponse.text();
        let ratePayload: any;
        try { ratePayload = rateRaw ? JSON.parse(rateRaw) : null; } catch { throw new Error("Non-JSON rate-details response."); }
        if (!rateResponse.ok || ratePayload?.success === false) throw new Error("Rate details HTTP " + rateResponse.status + ": " + String(ratePayload?.message || ratePayload?.error || "Request failed").slice(0, 180));
        const rateRows = extractReservations(ratePayload);
        rateDetailsSummary = {
          attempted: true,
          success: true,
          response_keys: Object.keys(ratePayload || {}),
          records_returned: rateRows.length,
          first_record_field_names: rateRows[0] && typeof rateRows[0] === "object" ? Object.keys(rateRows[0]).filter((key: string) => !/guest|name|email|phone/i.test(key)).sort() : [],
          detailed_rates_count: rateRows.reduce((sum: number, row: any) => sum + (Array.isArray(row?.detailedRates) ? row.detailedRates.length : 0), 0),
        };
      } catch (error) {
        rateDetailsSummary = { attempted: true, success: false, error: error instanceof Error ? error.message : "Rate-details request failed." };
      }
    }
    const safeSample = records.slice(0, 10).map((record: any) => {
      const reservationId = String(record?.reservationID ?? "");
      return {
        reservation_ref: reservationId ? "…"+reservationId.slice(-4) : null,
        booking_created_at: record?.dateCreated ?? null,
        last_modified_at: record?.dateModified ?? null,
        arrival_date: record?.startDate ?? null,
        departure_date: record?.endDate ?? null,
        reservation_status: normalizeStatus(record?.status ?? record?.reservationStatus),
        adults: asNumberOrNull(record?.adults),
        children: asNumberOrNull(record?.children),
        balance: asNumberOrNull(record?.balance),
        booking_channel: record?.sourceName ?? null,
      };
    });

    return json({ ok: true, action: "preview_reservations", property: String(property.name || ""), cloudbeds_property_id: String(mapping.cloudbeds_property_id), credential_type: selectedCredential, preview: { page_size: pageSize, max_pages: maxPages, pages_fetched: pagesFetched, records_retrieved: records.length, total_records_reported: totalReported, remaining_records_estimate: totalReported === null ? null : Math.max(0, totalReported - records.length), preview_complete: totalReported !== null ? records.length >= totalReported : records.length < pageSize * maxPages, response_data_shape: responseShape, status_counts_across_preview: statusCounts, field_names: fieldNames, field_type_counts: fieldTypes, candidate_field_mapping: { reservation_ref: "reservationID (masked in preview)", booking_created_at: "dateCreated", last_modified_at: "dateModified", arrival_date: "startDate", departure_date: "endDate", reservation_status: "status (normalized)", adults: "adults", children: "children", balance: "balance", booking_channel: "sourceName" }, normalized_sample: safeSample, reservation_detail_samples: detailSamples, reservation_detail_errors: detailErrors, rate_details_summary: rateDetailsSummary }, note: "Read-only preview of up to 500 recent reservations plus up to three individual reservation detail and rate-detail lookups. Guest PII and custom fields are excluded from returned summaries; no HHG database records were changed." });
  }
  if (body.action === "save_mapping") {
    const propertyId = Number(body.hhg_property_id);
    const cloudbedsId = String(body.cloudbeds_property_id ?? "").trim();
    const cloudbedsName = String(body.cloudbeds_property_name ?? "").trim() || null;
    if (!Number.isInteger(propertyId) || propertyId <= 0) return json({ stage: "mapping_validation", error: "A valid HHG property ID is required." }, 400);

    const { data: property, error: propertyError } = await adminClient
      .from("properties").select("id").eq("id", propertyId).maybeSingle();
    if (propertyError) return json({ stage: "property_validation", error: "Unable to validate HHG property.", details: propertyError.message, code: propertyError.code }, 500);
    if (!property) return json({ stage: "mapping_validation", error: "The selected HHG property does not exist." }, 404);

    if (!cloudbedsId) {
      const { error: deleteError } = await adminClient.from("cloudbeds_property_map").delete().eq("hhg_property_id", propertyId);
      if (deleteError) return json({ stage: "mapping_delete", error: "Unable to clear property mapping.", details: deleteError.message, code: deleteError.code }, 500);
      return json({ ok: true, action: "mapping_cleared", hhg_property_id: propertyId });
    }
    const { data: saved, error: saveError } = await adminClient.from("cloudbeds_property_map").upsert({
      hhg_property_id: propertyId, cloudbeds_property_id: cloudbedsId,
      cloudbeds_property_name: cloudbedsName, mapping_status: "pending",
      verified_at: null, verified_by: null, updated_at: new Date().toISOString(),
    }, { onConflict: "hhg_property_id" })
      .select("hhg_property_id, cloudbeds_property_id, cloudbeds_property_name, mapping_status").single();
    if (saveError) {
      const duplicate = saveError.code === "23505";
      return json({ stage: "mapping_save", error: duplicate ? "That Cloudbeds property ID is already assigned to another HHG property." : "Unable to save property mapping.", details: saveError.message, code: saveError.code }, duplicate ? 409 : 500);
    }
    return json({ ok: true, action: "mapping_saved", mapping: saved, note: "Saved as pending. Verify against Cloudbeds before synchronization." });
  }

  if (body.action === "verify_mapping") {
    const propertyId = Number(body.hhg_property_id);
    if (!Number.isInteger(propertyId) || propertyId <= 0) return json({ stage: "mapping_validation", error: "A valid HHG property ID is required." }, 400);

    const { data: property, error: propertyError } = await adminClient
      .from("properties").select("id, name").eq("id", propertyId).maybeSingle();
    if (propertyError) return json({ stage: "property_validation", error: "Unable to load HHG property.", details: propertyError.message, code: propertyError.code }, 500);
    if (!property) return json({ stage: "mapping_validation", error: "The selected HHG property does not exist." }, 404);

    const { data: mapping, error: mappingError } = await adminClient
      .from("cloudbeds_property_map")
      .select("hhg_property_id, cloudbeds_property_id, cloudbeds_property_name, mapping_status")
      .eq("hhg_property_id", propertyId).maybeSingle();
    if (mappingError) return json({ stage: "mapping_lookup", error: "Unable to load saved mapping.", details: mappingError.message, code: mappingError.code }, 500);
    if (!mapping?.cloudbeds_property_id) return json({ stage: "mapping_validation", error: "Save a Cloudbeds Property ID before verification." }, 400);

    // A re-check must never leave a stale verified status behind after a failed validation.
    const { error: resetError } = await adminClient.from("cloudbeds_property_map").update({
      mapping_status: "pending", verified_at: null, verified_by: null,
      updated_at: new Date().toISOString(),
    }).eq("hhg_property_id", propertyId);
    if (resetError) return json({ stage: "mapping_reset", error: "Unable to reset mapping before verification.", details: resetError.message, code: resetError.code }, 500);

    const candidates = credentialCandidates(propertyId, String(property.name || ""), credentialMode);
    if (!candidates.length) return json({
      stage: "cloudbeds_credentials",
      error: "No Cloudbeds API key is configured for this property.",
      details: "Configure CLOUDBEDS_GROUP_API_KEY or CLOUDBEDS_PROPERTY_API_KEY_" + propertyId + " in Supabase Edge Function Secrets.",
    }, 400);

    let matchedHotel: any = null;
    let usedCredential = "";
    let lastError = "";
    for (const candidate of candidates) {
      try {
        const hotels = await fetchHotels(candidate.key);
        const found = hotels.find((hotel) => String(hotel?.propertyID ?? hotel?.propertyId ?? hotel?.id ?? "") === String(mapping.cloudbeds_property_id));
        if (found) {
          matchedHotel = found;
          usedCredential = candidate.source;
          break;
        }
        lastError = "This credential can access Cloudbeds properties, but the saved Property ID was not returned.";
      } catch (error) {
        lastError = error instanceof Error ? error.message : "Cloudbeds request failed.";
      }
    }

    if (!matchedHotel) {
      await adminClient.from("cloudbeds_sync_log").insert({
        requested_by: userData.user.id, hhg_property_id: propertyId,
        cloudbeds_property_id: mapping.cloudbeds_property_id,
        sync_type: "property_verification", status: "failed",
        message: lastError || "Property ID not found in accessible Cloudbeds account.",
      });
      return json({
        ok: false, verified: false, stage: "cloudbeds_property_match",
        error: "Cloudbeds property ID was not found in the accessible account.",
        details: lastError || "Check the ID and confirm that the configured API key has access to this property.",
      }, 422);
    }

    const cloudbedsName = String(matchedHotel?.propertyName ?? matchedHotel?.name ?? matchedHotel?.hotelName ?? "").trim();
    if (!namesMatch(String(property.name || ""), cloudbedsName)) {
      await adminClient.from("cloudbeds_sync_log").insert({
        requested_by: userData.user.id, hhg_property_id: propertyId,
        cloudbeds_property_id: mapping.cloudbeds_property_id,
        sync_type: "property_verification", status: "failed",
        message: "ID matched but property names did not match. HHG: " + String(property.name || "") + "; Cloudbeds: " + cloudbedsName,
      });
      return json({
        ok: false, verified: false, stage: "property_name_mismatch",
        error: "The Cloudbeds ID exists, but the property name does not sufficiently match.",
        hhg_property_name: property.name, cloudbeds_property_name: cloudbedsName,
        details: "Mapping remains pending. Confirm the correct HHG property before proceeding.",
      }, 422);
    }

    const { data: updated, error: updateError } = await adminClient
      .from("cloudbeds_property_map").update({
        cloudbeds_property_name: cloudbedsName,
        mapping_status: "verified", verified_at: new Date().toISOString(),
        verified_by: userData.user.id, updated_at: new Date().toISOString(),
      }).eq("hhg_property_id", propertyId)
      .select("hhg_property_id, cloudbeds_property_id, cloudbeds_property_name, mapping_status, verified_at").single();
    if (updateError) return json({ stage: "mapping_verify_update", error: "Cloudbeds property matched, but HHG mapping status could not be updated.", details: updateError.message, code: updateError.code }, 500);

    const { error: logError } = await adminClient.from("cloudbeds_sync_log").insert({
      requested_by: userData.user.id, hhg_property_id: propertyId,
      cloudbeds_property_id: mapping.cloudbeds_property_id,
      sync_type: "property_verification", status: "success",
      rows_fetched: 1, rows_updated: 1,
      message: "Property ID and name verified using " + usedCredential + " credential.",
    });
    return json({
      ok: true, verified: true, action: "mapping_verified",
      mapping: updated, credential_type: usedCredential,
      audit_log_written: !logError,
      note: "Verified property mapping only. No reservations, ADR, pace or other production data were synchronized.",
    });
  }

  if (body.action !== "status") return json({ stage: "action", error: "Supported actions are status, save_mapping, verify_mapping, test_property, preview_reservations and sync_reservations_batch." }, 400);

  const { data: mappings, error: mappingError } = await adminClient
    .from("cloudbeds_property_map")
    .select("hhg_property_id, cloudbeds_property_id, cloudbeds_property_name, mapping_status, verified_at")
    .order("hhg_property_id");
  if (mappingError) return json({ stage: "property_mapping_query", error: "Unable to read Cloudbeds property mappings.", details: mappingError.message, code: mappingError.code, hint: mappingError.hint }, 500);
  const { data: latestSync, error: syncError } = await adminClient
    .from("cloudbeds_sync_log").select("started_at, finished_at, status, message, sync_type")
    .order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (syncError) return json({ stage: "sync_log_query", error: "Unable to read Cloudbeds sync log.", details: syncError.message, code: syncError.code, hint: syncError.hint }, 500);

  return json({
    ok: true, phase: "preparation",
    cloudbeds_credentials_configured: Boolean(credentialStatus().group_configured || credentialStatus().individual_configured_count),
    credential_status: credentialStatus(),
    production_sync_enabled: false, mappings: mappings ?? [],
    latest_sync: latestSync ?? null,
    note: "Status only. No Cloudbeds API request or production data synchronization.",
  });
});
