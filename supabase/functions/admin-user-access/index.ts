// HHG BI Suite — Admin user access control
// Deactivates/reactivates accounts without deleting users or their records.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const anon = Deno.env.get("SUPABASE_ANON_KEY");
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anon || !service) return json({ error: "Supabase function environment is incomplete." }, 500);

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Authentication required." }, 401);

  const userClient = createClient(url, anon, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) return json({ error: "Invalid or expired session." }, 401);

  const adminClient = createClient(url, service, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: actor, error: actorError } = await adminClient
    .from("profiles").select("role,active").eq("id", authData.user.id).maybeSingle();
  if (actorError) return json({ error: "Unable to verify administrator access." }, 500);
  if (actor?.role !== "admin" || actor.active === false) return json({ error: "Active administrator access required." }, 403);

  let body: { user_id?: string; active?: boolean };
  try { body = await req.json(); }
  catch { return json({ error: "A JSON request body is required." }, 400); }

  const targetId = String(body.user_id ?? "").trim();
  if (!targetId || typeof body.active !== "boolean") {
    return json({ error: "A valid user_id and active boolean are required." }, 400);
  }
  if (targetId === authData.user.id && body.active === false) {
    return json({ error: "You cannot deactivate your own account." }, 400);
  }

  const { data: target, error: targetError } = await adminClient
    .from("profiles").select("id,role,active").eq("id", targetId).maybeSingle();
  if (targetError) return json({ error: "Unable to load the selected user." }, 500);
  if (!target) return json({ error: "User profile not found." }, 404);

  if (!body.active && target.role === "admin" && target.active !== false) {
    const { count, error: countError } = await adminClient
      .from("profiles").select("id", { count: "exact", head: true })
      .eq("role", "admin").eq("active", true);
    if (countError) return json({ error: "Unable to verify active administrator count." }, 500);
    if ((count ?? 0) <= 1) return json({ error: "The last active administrator cannot be deactivated." }, 409);
  }

  const banDuration = body.active ? "none" : "876000h";
  const { error: authUpdateError } = await adminClient.auth.admin.updateUserById(targetId, {
    ban_duration: banDuration,
  });
  if (authUpdateError) return json({ error: "Could not update Supabase Auth access.", details: authUpdateError.message }, 500);

  const { error: profileUpdateError } = await adminClient
    .from("profiles").update({ active: body.active }).eq("id", targetId);
  if (profileUpdateError) {
    // Roll back the Auth ban/unban if the profile flag could not be saved.
    await adminClient.auth.admin.updateUserById(targetId, {
      ban_duration: body.active ? "876000h" : "none",
    });
    return json({ error: "Could not update the user access status. No change was saved.", details: profileUpdateError.message }, 500);
  }

  return json({ ok: true, user_id: targetId, active: body.active });
});
