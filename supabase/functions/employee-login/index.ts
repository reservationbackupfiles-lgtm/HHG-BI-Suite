// HHG BI Suite — Employee ID sign-in.
// Public endpoint: set verify_jwt=false in supabase/config.toml.
// Supabase Auth still verifies the password; this function only resolves the
// employee ID to the private Auth email and returns the resulting Auth session.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2,"0")).join("");
}
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const url=Deno.env.get("SUPABASE_URL"), anon=Deno.env.get("SUPABASE_ANON_KEY"), service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url||!anon||!service) return json({error:"Sign-in service is not configured."},500);
  let body:{login_id?:string;password?:string};
  try{body=await req.json();}catch{return json({error:"Enter your Company ID and password."},400);}
  const loginId=String(body.login_id??"").trim(), password=String(body.password??"");
  if(!loginId||!password||loginId.length>120||password.length>256) return json({error:"Enter your Company ID and password."},400);
  const forwarded=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown";
  const ipFingerprint=await sha256(forwarded+"|HHG-BI-employee-login");
  const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
  const since=new Date(Date.now()-15*60*1000).toISOString();
  const {count, error:rateError}=await admin.from("employee_login_attempts").select("id",{count:"exact",head:true}).eq("ip_fingerprint",ipFingerprint).gte("attempted_at",since);
  if(rateError) return json({error:"Sign-in service is temporarily unavailable. Please try again later."},503);
  if((count??0)>=10) return json({error:"Too many unsuccessful sign-in attempts. Please wait 15 minutes and try again."},429);

  let email:string|null=null;
  if(loginId.includes("@")){
    // Temporary transition support for existing users who have not yet been
    // assigned a Company ID. Remove this path after the ID rollout is complete.
    email=loginId.toLowerCase();
  }else{
    const normalized=loginId.toUpperCase();
    const {data:profile,error}=await admin.from("profiles").select("id,active").eq("employee_id",normalized).maybeSingle();
    if(error) return json({error:"Unable to look up this Company ID. Please contact the administrator."},503);
    if(profile && profile.active!==false){
      const {data:userData,error:userError}=await admin.auth.admin.getUserById(profile.id);
      if(userError) return json({error:"Unable to verify the employee account. Please contact the administrator."},503);
      email=userData.user?.email?.toLowerCase() ?? null;
    }
  }
  const auth=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=email?await auth.auth.signInWithPassword({email,password}):{data:null,error:{message:"Invalid login credentials."}};
  if(error||!data?.session){
    await admin.from("employee_login_attempts").insert({ip_fingerprint:ipFingerprint});
    return json({error:"Invalid Company ID or password."},401);
  }
  return json({ok:true,session:data.session});
});
