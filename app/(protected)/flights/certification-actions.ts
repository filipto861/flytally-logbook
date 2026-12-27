"use server";

import { redirect } from "next/navigation";

import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { ensureV132Schema } from "@/lib/v132-schema";
import { refreshRecencyAfter } from "@/lib/recency-service";
import { ensureFlightSharingSchema } from "@/lib/flight-sharing";
import { certifyStoredFlight } from "@/lib/flight-certification";
import { revalidateFlightCertificationViews,revalidateFlightVoidViews } from "@/lib/flight-revalidation";
import { voidCertifiedFlightRecord } from "@/lib/flight-voiding";
import { CHANGED_BEFORE_CERTIFYING,formVersion,staleRecord,type FormResult } from "@/lib/form-result";

const text=(value:unknown)=>String(value??"").trim();
/** Certifies exactly the copy of the flight that was shown. */
export async function certifyFlight(flightId:number,form:FormData):Promise<FormResult>{
  const {userId}=await requireUser(),version=formVersion(form),changed={error:CHANGED_BEFORE_CERTIFYING("flight"),stale:true};
  if(!Number.isSafeInteger(flightId)||flightId<=0||text(form.get("confirm"))!=="certify")return{error:"Invalid flight."};
  if(version===null)return changed;
  let result=await certifyStoredFlight(userId,flightId,version);
  if(result.status==="locked"){
    const unlocked=await sql`UPDATE flights SET locked_at=NULL,locked_by_user_id=NULL WHERE id=${flightId} AND user_id=${userId} AND certified_at IS NULL AND locked_at IS NOT NULL AND xmin::text=${version} RETURNING xmin::text row_xmin` as Array<{row_xmin:string}>;
    if(!unlocked[0])return changed;
    result=await certifyStoredFlight(userId,flightId,unlocked[0].row_xmin);
  }
  if(result.status==="certified"||result.status==="already-certified")revalidateFlightCertificationViews(flightId);
  if(result.status==="certified"&&result.recencyPending)redirect(`/flights/${flightId}?recency=later`);
  if(result.status==="blocked")return{error:result.issues.map(issue=>issue.message).join(" ")};
  if(result.status==="not-found")return{error:"Flight not found or access denied."};
  return result.status==="certified"||result.status==="already-certified"?{success:"Flight certified."}:changed;
}
export async function startCertifiedCorrection(flightId:number,form:FormData):Promise<FormResult>{
  const {userId}=await requireUser();await ensureDatabaseOptimizations();await Promise.all([ensureV132Schema(),ensureFlightSharingSchema()]);if(!Number.isSafeInteger(flightId)||flightId<=0)return{error:"Invalid flight."};const reason=text(form.get("reason")).slice(0,1000);if(reason.length<8)return{error:"Enter a reason of at least 8 characters."};
  const rows=await sql`SELECT certified_at,certification_hash,record_revision FROM flights WHERE id=${flightId} AND user_id=${userId} LIMIT 1` as Array<Record<string,unknown>>;const current=rows[0];if(!current)return{error:"Flight not found or access denied."};
  // Only the revision the pilot was looking at is opened. A repeated submission finds it already open.
  const revision=Number(current.record_revision)||1;if(!current.certified_at||formVersion(form,"recordRevision")!==String(revision))return staleRecord("flight");
  await sql.transaction([
    sql`INSERT INTO user_notifications(user_id,kind,title,body,href,dedupe_key) SELECT participant_user_id,'request_outdated','Flight request outdated','The source pilot opened this flight for correction. A new request is required for the new revision.','/connections','participation-outdated:'||id FROM flight_participations WHERE source_flight_id=${flightId} AND source_user_id=${userId} AND source_revision=${revision} AND status='pending' ON CONFLICT(user_id,dedupe_key) DO UPDATE SET created_at=NOW(),read_at=NULL`,
    sql`INSERT INTO flight_certified_revisions(flight_id,user_id,revision_number,snapshot_data,certification_hash,certification_version,certified_at,certified_by_user_id,superseded_at,superseded_by_user_id,correction_reason) SELECT f.id,f.user_id,COALESCE(f.record_revision,1),to_jsonb(f),COALESCE(f.certification_hash,''),COALESCE(f.certification_version,1),f.certified_at,f.certified_by_user_id,NOW(),${userId},${reason} FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=${revision} ON CONFLICT(user_id,flight_id,revision_number) DO NOTHING`,
    sql`UPDATE flights SET record_revision=COALESCE(record_revision,1)+1,correction_reason=${reason},correction_opened_at=NOW(),correction_opened_by_user_id=${userId},certified_at=NULL,certified_by_user_id=NULL,certification_hash='',locked_at=NULL,locked_by_user_id=NULL WHERE id=${flightId} AND user_id=${userId} AND certified_at IS NOT NULL AND COALESCE(record_revision,1)=${revision}`,
    sql`UPDATE flight_participations SET status='superseded',superseded_at=NOW(),responded_at=NOW(),decision_note='Source flight opened for correction.' WHERE source_flight_id=${flightId} AND source_user_id=${userId} AND source_revision=${revision} AND status='pending'`,
    sql`UPDATE instructor_flight_approvals SET status='superseded',decided_at=NOW(),decision_note='Source flight opened for correction.' WHERE flight_id=${flightId} AND student_user_id=${userId} AND record_revision=${revision} AND status='pending'`,
    sql`UPDATE flight_verifications SET status='superseded' WHERE flight_id=${flightId} AND flight_user_id=${userId} AND record_revision=${revision} AND status='pending'`,
    sql`UPDATE flight_public_shares SET revoked_at=NOW() WHERE user_id=${userId} AND flight_id=${flightId} AND revoked_at IS NULL`,
  ]);const refreshed=await refreshRecencyAfter("correction",userId);revalidateFlightCertificationViews(flightId);
  if(!refreshed)redirect(`/flights/${flightId}?recency=later`);
  return{success:`Correction R${revision+1} is open.`};
}
export type VoidCertifiedFlightActionState={error?:string;voided?:boolean;tombstoneId?:number};
export async function voidCertifiedFlight(flightId:number,_previous:VoidCertifiedFlightActionState,form:FormData):Promise<VoidCertifiedFlightActionState>{
  const {userId}=await requireUser();
  const reason=text(form.get("reason")).slice(0,1000);
  let result;
  try{
    result=await voidCertifiedFlightRecord(userId,flightId,reason);
  }catch(error){
    console.error("certified-flight-void-failed",{flightId,userId,error});
    return{error:"The certified flight could not be removed. Existing logbook data is unchanged."};
  }
  if(result.status==="voided"||result.status==="already-voided"){
    revalidateFlightVoidViews(flightId);
    redirect(`/flights?voided=1&audit=${result.tombstoneId}${result.status==="voided"&&result.recencyPending?"&recency=later":""}`);
  }
  if(result.status==="invalid-reason")return{error:"Enter a reason of at least 8 characters."};
  if(result.status==="not-certified")return{error:"Only a currently certified flight can be removed this way."};
  if(result.status==="evidence-incomplete")return{error:"Removal is blocked because protected sharing evidence is incomplete."};
  if(result.status==="stale")return{error:"The flight changed while removal was being prepared. Reload and try again."};
  return{error:"The certified flight was not found."};
}
