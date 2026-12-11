// HHG BI Suite — Admin employee profile maintenance.
// Uses the verified public.profiles columns: id, email, role, active, first_name, last_name, employee_id.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const url = Deno.env.get("SUPABASE_URL"), anon = Deno.env.get("SUPABASE_ANON_KEY"), service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return json({ error: "Function environment is incomplete." }, 500);
  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Authentication required." }, 401);
  const userClient = createClient(url, anon, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) return json({ error: "Invalid or expired session." }, 401);
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: actor, error: actorError } = await admin.from("profiles").select("role,active").eq("id", authData.user.id).maybeSingle();
  if (actorError) return json({ error: "Unable to verify administrator access." }, 500);
  if (actor?.role !== "admin" || actor.active === false) return json({ error: "Active administrator access required." }, 403);
  let body: { user_id?: string; first_name?: string; last_name?: string; employee_id?: string };
  try { body = await req.json(); } catch { return json({ error: "A JSON request body is required." }, 400); }
  const userId = String(body.user_id ?? "").trim();
  const firstName = String(body.first_name ?? "").trim().replace(/\\s+/g, " ");
  const lastName = String(body.last_name ?? "").trim().replace(/\\s+/g, " ");
  const employeeId = String(body.employee_id ?? "").trim().toUpperCase();
  if (!userId || !firstName || !lastName || !employeeId) return json({ error: "User ID, first name, last name, and Company ID are required." }, 400);
  if (firstName.length > 80 || lastName.length > 80 || employeeId.length > 40) return json({ error: "One or more fields exceed the allowed length." }, 400);
  const { data: target, error: targetError } = await admin.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (targetError) return json({ error: "Unable to load the selected profile." }, 500);
  if (!target) return json({ error: "User profile not found." }, 404);
  const { data: duplicate, error: duplicateError } = await admin.from("profiles").select("id").ilike("employee_id", employeeId).neq("id", userId).maybeSingle();
  if (duplicateError) return json({ error: "Unable to validate Company ID uniqueness." }, 500);
  if (duplicate) return json({ error: "This Company ID is already assigned to another user." }, 409);
  const { error } = await admin.from("profiles").update({ first_name: firstName, last_name: lastName, employee_id: employeeId }).eq("id", userId);
  if (error) return json({ error: "Could not save employee details.", details: error.message }, 500);
  return json({ ok: true, user_id: userId, first_name: firstName, last_name: lastName, employee_id: employeeId });
});
