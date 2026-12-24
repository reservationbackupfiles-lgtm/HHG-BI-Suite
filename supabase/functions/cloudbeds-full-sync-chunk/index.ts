import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const BASE="https://api.cloudbeds.com/api/v1.3";
const out=(x:any,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"content-type,x-hhg-cron-secret","Access-Control-Allow-Methods":"POST,OPTIONS","Content-Type":"application/json"}});
const rowsFrom=(p:any):any[]=>Array.isArray(p?.data)?p.data:Array.isArray(p?.data?.reservations)?p.data.reservations:Array.isArray(p?.data?.items)?p.data.items:Array.isArray(p?.reservations)?p.reservations:Array.isArray(p?.items)?p.items:[];
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok");
 if(req.method!=="POST")return out({error:"POST required"},405);
 const secret=Deno.env.get("HHG_SYNC_CRON_SECRET");
 if(!secret||req.headers.get("x-hhg-cron-secret")!==secret)return out({error:"Unauthorized"},401);
 const url=Deno.env.get("SUPABASE_URL"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),key=Deno.env.get("CLOUDBEDS_GROUP_API_KEY");
 if(!url||!service||!key)return out({error:"Missing server configuration"},500);
 const body=await req.json().catch(()=>({}));const id=Number(body?.property_id);
 if(!Number.isInteger(id)||id<1)return out({error:"property_id required"},400);
 const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data:p}=await db.from("properties").select("id,name").eq("id",id).maybeSingle();
 const {data:m}=await db.from("cloudbeds_property_map").select("cloudbeds_property_id,mapping_status").eq("hhg_property_id",id).maybeSingle();
 if(!p||!m||m.mapping_status!=="verified")return out({error:"Verified property mapping missing",property_id:id},404);
 const stamp=new Date().toISOString();
 if(body?.reset===true){
   const {error}=await db.from("cloudbeds_full_sync_state").upsert({property_id:id,cloudbeds_property_id:String(m.cloudbeds_property_id),reservation_page:1,rate_page:1,reservation_done:false,rate_done:false,processing_after_id:null,processing_done:false,processing_rows:0,status:"running",reservations_fetched:0,rate_rows_fetched:0,last_run_at:stamp,completed_at:null,last_message:"Full Cloudbeds reconciliation reset.",updated_at:stamp},{onConflict:"property_id"});
   if(error)return out({error:error.message},500);
 }
 const {data:state,error:stateErr}=await db.from("cloudbeds_full_sync_state").select("*").eq("property_id",id).maybeSingle();
 if(stateErr)return out({error:stateErr.message},500);
 if(!state)return out({error:"Full sync has not been initialized. Call with reset:true first."},409);
 if(state.status==="complete")return out({ok:true,property_id:id,status:"already_complete",reservations_fetched:state.reservations_fetched,rate_rows_fetched:state.rate_rows_fetched});
 // Prevent overlapping cron invocations from repeatedly running the expensive
 // production-promotion RPC for the same property.
 const lastRunMs=Date.parse(String(state.last_run_at||state.updated_at||""))||0;
 const ageMs=lastRunMs?Date.now()-lastRunMs:Number.POSITIVE_INFINITY;
 if(state.status==="processing"&&!(state.reservation_done&&state.rate_done)&&ageMs<10*60*1000){
   return out({ok:true,property_id:id,status:"already_processing",retry_after_seconds:Math.ceil((10*60*1000-ageMs)/1000)});
 }
 // A failed promotion must not be retried by every minute-level cron tick.
 // A deliberate reset:true starts a fresh full reconciliation immediately.
 if(state.status==="failed"&&ageMs<15*60*1000&&!body?.reset){
   return out({ok:false,property_id:id,status:"retry_backoff",retry_after_seconds:Math.ceil((15*60*1000-ageMs)/1000),last_message:state.last_message||null},429);
 }
 let reservationPage=Number(state.reservation_page)||1,ratePage=Number(state.rate_page)||1;
 let reservationDone=Boolean(state.reservation_done),rateDone=Boolean(state.rate_done);
 let reservationCount=0,rateCount=0;const pageSize=100,pagesPerRun=2;
 try{
   for(let n=0;n<pagesPerRun&&!reservationDone;n++){
     const u=new URL(BASE+"/getReservations");u.searchParams.set("propertyID",String(m.cloudbeds_property_id));
     u.searchParams.set("pageNumber",String(reservationPage));u.searchParams.set("pageSize",String(pageSize));
     u.searchParams.set("sortByRecent","true");u.searchParams.set("checkInFrom",new Date(Date.now()-30*86400000).toISOString().slice(0,10));u.searchParams.set("checkInTo",new Date(Date.now()+450*86400000).toISOString().slice(0,10));u.searchParams.set("includeGuestsDetails","false");u.searchParams.set("includeCustomFields","false");
     const r=await fetch(u,{headers:{accept:"application/json","x-api-key":key},signal:AbortSignal.timeout(45000)});
     const raw=await r.text();let payload:any;try{payload=raw?JSON.parse(raw):null}catch{throw new Error("Reservations page returned invalid JSON")}
     if(!r.ok||payload?.success===false)throw new Error("getReservations page "+reservationPage+" HTTP "+r.status+": "+String(payload?.message||payload?.error||"request failed").slice(0,200));
     const batch=rowsFrom(payload);const total=Number(payload?.total??payload?.count??payload?.data?.total);
     const mapped=batch.flatMap((x:any)=>{
       const rid=String(x?.reservationID??"").trim();if(!rid)return[];
       return [{property_id:id,cloudbeds_property_id:String(m.cloudbeds_property_id),cloudbeds_reservation_id:rid,
         booking_created_at:x?.dateCreated==null?null:String(x.dateCreated),last_modified_at:x?.dateModified==null?null:String(x.dateModified),
         check_in:x?.reservationCheckIn||x?.startDate||null,check_out:x?.reservationCheckOut||x?.endDate||null,
         status:String(x?.status??x?.reservationStatus??"unknown"),adults:x?.adults==null?null:Number(x.adults),
         children:x?.children==null?null:Number(x.children),balance:x?.balance==null?null:Number(x.balance),
         source_name:x?.sourceName==null?null:String(x.sourceName),source_id:x?.sourceID==null?null:String(x.sourceID),
         raw_payload:x,last_synced_at:stamp}];
     });
     if(mapped.length){
       for(let off=0;off<mapped.length;off+=100){
         const {error:upErr}=await db.from("cloudbeds_reservation_staging").upsert(mapped.slice(off,off+100),{onConflict:"property_id,cloudbeds_reservation_id"});
         if(upErr)throw new Error("Reservation page upsert failed: "+upErr.message);
       }
     }
     reservationCount+=mapped.length;
     const done=batch.length<pageSize||(Number.isFinite(total)&&reservationPage*pageSize>=total);
     reservationPage++;reservationDone=done;
   }
   for(let n=0;n<pagesPerRun&&!rateDone;n++){
     const u=new URL(BASE+"/getReservationsWithRateDetails");u.searchParams.set("propertyID",String(m.cloudbeds_property_id));
     u.searchParams.set("pageNumber",String(ratePage));u.searchParams.set("pageSize",String(pageSize));
     u.searchParams.set("sortByRecent","true");u.searchParams.set("checkInFrom",new Date(Date.now()-30*86400000).toISOString().slice(0,10));u.searchParams.set("checkInTo",new Date(Date.now()+450*86400000).toISOString().slice(0,10));u.searchParams.set("includeGuestsDetails","false");u.searchParams.set("includeCustomFields","false");
     const r=await fetch(u,{headers:{accept:"application/json","x-api-key":key},signal:AbortSignal.timeout(18000)});
     const raw=await r.text();let payload:any;try{payload=raw?JSON.parse(raw):null}catch{throw new Error("Rate details page returned invalid JSON")}
     if(!r.ok||payload?.success===false)throw new Error("Rate details page "+ratePage+" HTTP "+r.status+": "+String(payload?.message||payload?.error||"request failed").slice(0,200));
     const batch=rowsFrom(payload);const total=Number(payload?.total??payload?.count??payload?.data?.total);
     const mapped=[...new Map(batch.map((x:any)=>[String(x?.reservationID??""),x]).filter((x:any)=>x[0])).values()].map((x:any)=>({
       property_id:id,cloudbeds_property_id:String(m.cloudbeds_property_id),cloudbeds_reservation_id:String(x.reservationID),
       last_modified_at:x?.dateModified==null?null:String(x.dateModified),check_in:x?.reservationCheckIn||x?.startDate||null,
       check_out:x?.reservationCheckOut||x?.endDate||null,status:String(x?.status??x?.reservationStatus??"unknown"),
       detailed_rates:x?.detailedRates&&typeof x.detailedRates==="object"?x.detailedRates:[],
       source_name:x?.sourceName==null?null:String(x.sourceName),source_id:x?.sourceID==null?null:String(x.sourceID),
       raw_field_names:Object.keys(x||{}),raw_payload:x,last_synced_at:stamp
     }));
     if(mapped.length){
       for(let off=0;off<mapped.length;off+=25){
         const {error:upErr}=await db.from("cloudbeds_reservation_rate_staging").upsert(mapped.slice(off,off+25),{onConflict:"property_id,cloudbeds_reservation_id"});
         if(upErr)throw new Error("Rate details page upsert failed: "+upErr.message);
       }
     }
     rateCount+=mapped.length;
     const done=batch.length<pageSize||(Number.isFinite(total)&&ratePage*pageSize>=total);
     ratePage++;rateDone=done;
   }
   const status=reservationDone&&rateDone?"processing":"running";
   const {error:updateErr}=await db.from("cloudbeds_full_sync_state").update({
     reservation_page:reservationPage,rate_page:ratePage,reservation_done:reservationDone,rate_done:rateDone,
     status,reservations_fetched:Number(state.reservations_fetched||0)+reservationCount,
     rate_rows_fetched:Number(state.rate_rows_fetched||0)+rateCount,last_run_at:stamp,
     last_message:"Chunk completed. Reservations pages and rate-details pages advance independently.",updated_at:stamp
   }).eq("property_id",id);
   if(updateErr)throw new Error("Progress update failed: "+updateErr.message);
   let processing:any=null;
   if(reservationDone&&rateDone){
     const {data:batchResult,error:batchErr}=await db.rpc("process_cloudbeds_reservation_staging_batch",{p_property_id:id,p_after_id:state.processing_after_id||null,p_batch_size:50});
     if(batchErr)throw new Error("Batched reservation promotion failed: "+batchErr.message);
     if(!batchResult?.ok)throw new Error("Batched promotion returned invalid result");
     const nextCursor=batchResult.last_id??state.processing_after_id??null;
     const totalProcessed=Number(state.processing_rows||0)+Number(batchResult.processed_rows||0);
     const processingDone=!Boolean(batchResult.has_more);
     const batchStamp=new Date().toISOString();
     const {error:checkpointErr}=await db.from("cloudbeds_full_sync_state").update({processing_after_id:nextCursor,processing_rows:totalProcessed,processing_done:processingDone,status:processingDone?"processing":"running",last_run_at:batchStamp,last_message:processingDone?"Reservation batches promoted; finalizing ADR and Pace.":"Reservation batch committed; more staged rows remain.",updated_at:batchStamp}).eq("property_id",id);
     if(checkpointErr)throw new Error("Batch checkpoint update failed: "+checkpointErr.message);
     processing={batch:batchResult,total_rows_promoted:totalProcessed,processing_done:processingDone};
     if(processingDone){
       const {data:adrProcessed,error:adrErr}=await db.rpc("sync_cloudbeds_adr_daily",{p_property_id:id});
       if(adrErr)throw new Error("ADR processing failed: "+adrErr.message);
       const {data:paceSnapshot,error:paceErr}=await db.rpc("snapshot_cloudbeds_pace",{p_snapshot_date:new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Manila"}),p_property_id:id});
       if(paceErr)throw new Error("Pace snapshot failed: "+paceErr.message);
       processing={...processing,adrProcessed,paceSnapshot};
       const {error:completeErr}=await db.from("cloudbeds_full_sync_state").update({status:"complete",completed_at:new Date().toISOString(),last_message:"Full reservation and rate-details reconciliation completed using resumable batches.",updated_at:new Date().toISOString()}).eq("property_id",id);
       if(completeErr)throw new Error("Completion state update failed: "+completeErr.message);
       const {error:syncErr}=await db.from("cloudbeds_sync_state").upsert({hhg_property_id:id,report_type:"reservations",credential_mode:"group",last_success_at:new Date().toISOString(),last_status:"success",last_message:"Full chunked Cloudbeds reconciliation completed.",updated_at:new Date().toISOString()},{onConflict:"hhg_property_id,report_type"});
       if(syncErr)throw new Error("Sync state update failed: "+syncErr.message);
     }
   }
   await db.from("cloudbeds_sync_log").insert({hhg_property_id:id,cloudbeds_property_id:String(m.cloudbeds_property_id),sync_type:"reservation_full_reconcile_chunk",endpoint:"/getReservations + /getReservationsWithRateDetails",rows_fetched:reservationCount+rateCount,status:"success",message:"Reservation rows "+reservationCount+"; rate-detail rows "+rateCount+"; pages now "+reservationPage+"/"+ratePage});
   return out({ok:true,property_id:id,status:reservationDone&&rateDone?(processing?.processing_done?"complete":"processing"):"running",reservation_page:reservationPage,rate_page:ratePage,reservation_done:reservationDone,rate_done:rateDone,rows_this_run:{reservations:reservationCount,rate_details:rateCount},processing});
 }catch(e){
   const msg=e instanceof Error?e.message:"Unknown error";
   await db.from("cloudbeds_full_sync_state").update({status:"failed",last_run_at:new Date().toISOString(),last_message:msg,updated_at:new Date().toISOString()}).eq("property_id",id);
   await db.from("cloudbeds_sync_log").insert({hhg_property_id:id,cloudbeds_property_id:String(m.cloudbeds_property_id),sync_type:"reservation_full_reconcile_chunk",endpoint:"/getReservations + /getReservationsWithRateDetails",status:"failed",message:msg.slice(0,1000)});
   return out({ok:false,property_id:id,status:"failed",error:msg},500);
 }
});