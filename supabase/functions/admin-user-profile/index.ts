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
  let body: { user_id?: string; first_name?: string; last_name?: string; email?: string; employee_id?: string };
  try { body = await req.json(); } catch { return json({ error: "A JSON request body is required." }, 400); }
  const userId = String(body.user_id ?? "").trim();
  const firstName = String(body.first_name ?? "").trim().replace(/\\s+/g, " ");
  const lastName = String(body.last_name ?? "").trim().replace(/\\s+/g, " ");
  const employeeId = String(body.employee_id ?? "").trim().toUpperCase();
  const email = String(body.email ?? "").trim().toLowerCase();
  if (!userId || !firstName || !lastName || !employeeId || !email) return json({ error: "User ID, first name, last name, email, and Company ID are required." }, 400);
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Enter a valid email address." }, 400);
  if (firstName.length > 80 || lastName.length > 80 || employeeId.length > 40) return json({ error: "One or more fields exceed the allowed length." }, 400);
  const { data: target, error: targetError } = await admin.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (targetError) return json({ error: "Unable to load the selected profile." }, 500);
  if (!target) return json({ error: "User profile not found." }, 404);
  const { data: duplicate, error: duplicateError } = await admin.from("profiles").select("id").ilike("employee_id", employeeId).neq("id", userId).maybeSingle();
  if (duplicateError) return json({ error: "Unable to validate Company ID uniqueness." }, 500);
  if (duplicate) return json({ error: "This Company ID is already assigned to another user." }, 409);
  const { data: targetAuth, error: authLookupError } = await admin.auth.admin.getUserById(userId);
  if (authLookupError || !targetAuth.user) return json({ error: "Unable to load the employee's authentication account." }, 500);
  const oldEmail = (targetAuth.user.email || "").toLowerCase();
  if (oldEmail !== email) {
    const { data: duplicateEmail, error: emailLookupError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (emailLookupError) return json({ error: "Unable to validate email address uniqueness." }, 500);
    if (duplicateEmail.users.some(u => u.id !== userId && (u.email || "").toLowerCase() === email)) return json({ error: "This email address is already assigned to another account." }, 409);
    const { error: authUpdateError } = await admin.auth.admin.updateUserById(userId, { email, email_confirm: true });
    if (authUpdateError) return json({ error: "Could not update authentication email.", details: authUpdateError.message }, 400);
  }
  const { error } = await admin.from("profiles").update({ email, first_name: firstName, last_name: lastName, employee_id: employeeId }).eq("id", userId);
  if (error) return json({ error: "Authentication email was updated, but profile details could not be saved. Contact support.", details: error.message }, 500);
  return json({ ok: true, user_id: userId, first_name: firstName, last_name: lastName, email, employee_id: employeeId });
});
