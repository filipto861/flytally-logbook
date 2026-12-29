"use server";

import { redirect } from "next/navigation";
import { saveAircraftWithResult } from "../../database/actions";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { consumeSection, ensureInbox, getReview, requestSync } from "@/lib/online/store";

export async function searchFlights(_:string,form:FormData){
  const {userId}=await requireUser();
  let id:string;
  try{
    const result=await requestSync(userId,String(form.get("registration")??""),String(form.get("hex")??"").trim().toLowerCase(),
      String(form.get("day")??""),form.get("mode")!=="other"&&form.get("watch")==="yes",form.get("mode")==="other");
    if(typeof result==="string")return result;
    id=result.id;
    revalidatePath("/flights/inbox");

  }catch{return "Could not finish the search. Check the aircraft and try again."}
  redirect("/flights/inbox?result="+id);
}

export async function saveInboxAircraft(form:FormData){
  const {userId}=await requireUser();
  form.delete("id");
  const result=await saveAircraftWithResult(form);
  if(result.ok){
    await ensureInbox();
    await sql`UPDATE online_aircraft o SET aircraft_id=a.id FROM aircraft a
      WHERE o.user_id=${userId} AND a.user_id=o.user_id AND a.active=1 AND o.aircraft_id IS NULL
      AND a.registration=o.registration AND o.registration=${result.registration}`;
    revalidatePath("/flights/inbox");
  }
  return result;
}

export async function changeInbox(form:FormData){
  const {userId}=await requireUser();
  const id=String(form.get("id")??""),op=form.get("op");
  if(!/^[1-9]\d{0,17}$/.test(id))return;
  await ensureInbox();
  if(op==="disconnect"){
    await sql`DELETE FROM online_aircraft WHERE user_id=${userId} AND connection_id=${id}`;
  }else if(op==="dismiss"){
    const review=await getReview(userId,id,Number(form.get("revision")),Number(form.get("index")));
    if(review)await consumeSection(userId,review.track,review.part,"dismissed");
  }else if(op==="restore"){
    const revision=Number(form.get("revision")),start=Number(form.get("start"));
    if(!Number.isSafeInteger(revision)||!Number.isSafeInteger(start))return;
    await sql`UPDATE online_days SET revision=revision+1,reviewed=COALESCE((
      SELECT jsonb_agg(r) FROM jsonb_array_elements(reviewed) AS r
      WHERE r->>'state'<>'dismissed' OR (r->>'start')::bigint<>${start}), '[]'::jsonb)
      WHERE id=${id} AND user_id=${userId} AND revision=${revision}`;
  }
  revalidatePath("/flights/inbox");
}
