"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { addOnce,alreadySaved } from "@/lib/data/add-once";
import { CHANGED_BEFORE_CERTIFYING,formVersion,staleRecord,type FormResult } from "@/lib/form-result";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { parseDurationInput } from "@/lib/duration-input";
import { blockingComplianceIssues,fstdCompliance } from "@/lib/fcl050-compliance";
import { fstdCertificationHash } from "@/lib/certification-integrity";

export type FstdActionState=FormResult;

const text=(form:FormData,key:string,max=500)=>String(form.get(key)??"").trim().slice(0,max);
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const revalidateFstd=()=>{revalidatePath("/fstd");revalidatePath("/certification");revalidatePath("/print");};
const formRecord=(form:FormData)=>{const sessionDate=text(form,"sessionDate",10),deviceType=text(form,"deviceType",120),qualificationNumber=text(form,"qualificationNumber",120),instruction=text(form,"instruction",300),remarks=text(form,"remarks",2000),sessionTime=parseDurationInput(form.get("totalTime"),"Total session time"),totalMinutes=sessionTime.minutes??0;return{timeError:sessionTime.error,sessionDate,deviceType,qualificationNumber,instruction,remarks,totalMinutes,draft:{session_date:sessionDate,device_type:deviceType,qualification_number:qualificationNumber,instruction,total_minutes:totalMinutes,remarks}}};

const draftError=(value:ReturnType<typeof formRecord>)=>value.timeError??(!validDate(value.sessionDate)?"Enter a valid session date.":blockingComplianceIssues(fstdCompliance(value.draft)).map(item=>item.message).join(" "));

export async function createFstdSession(_:FstdActionState,form:FormData):Promise<FstdActionState>{
  const {userId}=await requireUser();await ensureDatabaseOptimizations();const value=formRecord(form);
  const error=draftError(value);if(error)return{error};
  const added=await addOnce(userId,sql`WITH added AS(
      INSERT INTO fstd_sessions(user_id,session_date,device_type,qualification_number,instruction,total_minutes,remarks,created_at,updated_at)
      SELECT ${userId}::bigint,${value.sessionDate}::date,${value.deviceType}::text,${value.qualificationNumber}::text,${value.instruction}::text,${value.totalMinutes}::integer,${value.remarks}::text,NOW(),NOW()
      WHERE NOT EXISTS(SELECT 1 FROM fstd_sessions s WHERE s.user_id=${userId} AND s.session_date=${value.sessionDate}::date AND s.device_type=${value.deviceType} AND s.qualification_number=${value.qualificationNumber} AND s.instruction=${value.instruction} AND s.total_minutes=${value.totalMinutes} AND s.remarks=${value.remarks})
      RETURNING id
    ) SELECT COUNT(*)::int added FROM added`);
  if(!added)return alreadySaved("/fstd","FSTD sessions","If this is a second session, say so in the remarks.");
  revalidateFstd();return{success:"FSTD session saved."};
}

export async function updateFstdSession(_:FstdActionState,form:FormData):Promise<FstdActionState>{
  const {userId}=await requireUser();await ensureDatabaseOptimizations();const id=Number(form.get("id")),value=formRecord(form);if(!Number.isSafeInteger(id)||id<=0)return{error:"Invalid FSTD session."};
  const error=draftError(value);if(error)return{error};
  const updated=await sql`UPDATE fstd_sessions SET session_date=${value.sessionDate},device_type=${value.deviceType},qualification_number=${value.qualificationNumber},instruction=${value.instruction},total_minutes=${value.totalMinutes},remarks=${value.remarks},updated_at=NOW() WHERE id=${id} AND user_id=${userId} AND certified_at IS NULL AND xmin::text=${formVersion(form)} RETURNING xmin::text row_xmin` as Array<{row_xmin:string}>;
  if(!updated[0])return staleRecord("FSTD session");
  revalidateFstd();return{success:"FSTD session saved.",version:updated[0].row_xmin};
}

export async function deleteFstdSession(form:FormData){
  const {userId}=await requireUser();await ensureDatabaseOptimizations();const id=Number(form.get("id"));if(!Number.isSafeInteger(id)||id<=0)return;
  await sql`DELETE FROM fstd_sessions s WHERE s.id=${id} AND s.user_id=${userId} AND s.certified_at IS NULL AND NOT EXISTS(SELECT 1 FROM fstd_certified_revisions r WHERE r.user_id=s.user_id AND r.fstd_session_id=s.id)`;
  revalidateFstd();
}

/** Certifies exactly the session that was shown: the hash and the update belong to the same version of the row. */
export async function certifyFstdSession(form:FormData):Promise<FormResult>{
  const {userId}=await requireUser();await ensureDatabaseOptimizations();const id=Number(form.get("id")),version=formVersion(form),changed={error:CHANGED_BEFORE_CERTIFYING("FSTD session"),stale:true};if(!Number.isSafeInteger(id)||id<=0||text(form,"confirm",20)!=="certify")return{error:"Invalid FSTD session."};
  const rows=await sql`SELECT id,xmin::text row_xmin,session_date::text session_date,device_type,qualification_number,instruction,total_minutes,remarks,certified_at,certification_version,record_revision,correction_reason FROM fstd_sessions WHERE id=${id} AND user_id=${userId} LIMIT 1` as Array<Record<string,unknown>>;
  const row=rows[0];if(!row)return{error:"This FSTD session was not found."};if(version===null||row.row_xmin!==version||row.certified_at)return changed;
  const issues=blockingComplianceIssues(fstdCompliance(row));if(issues.length)return{error:issues.map(item=>item.message).join(" ")};
  const certificationHash=fstdCertificationHash({...row,certification_version:2},userId,2);
  const certified=await sql`UPDATE fstd_sessions SET certified_at=NOW(),certified_by_user_id=${userId},certification_hash=${certificationHash},certification_version=2,updated_at=NOW() WHERE id=${id} AND user_id=${userId} AND certified_at IS NULL AND xmin::text=${version} RETURNING id`;
  if(!certified[0])return changed;
  revalidateFstd();return{success:"FSTD session certified."};
}

export async function startFstdCorrection(form:FormData):Promise<FormResult>{
  const {userId}=await requireUser();await ensureDatabaseOptimizations();const id=Number(form.get("id")),reason=text(form,"reason",1000);if(!Number.isSafeInteger(id)||id<=0)return{error:"Invalid FSTD session."};if(reason.length<8)return{error:"Enter a reason of at least 8 characters."};
  const rows=await sql`SELECT certified_at,record_revision FROM fstd_sessions WHERE id=${id} AND user_id=${userId} LIMIT 1` as Array<Record<string,unknown>>;const current=rows[0];if(!current)return{error:"This FSTD session was not found."};
  const revision=Number(current.record_revision)||1;if(!current.certified_at||formVersion(form,"recordRevision")!==String(revision))return staleRecord("FSTD session");
  await sql.transaction([
    sql`INSERT INTO fstd_certified_revisions(fstd_session_id,user_id,revision_number,snapshot_data,certification_hash,certification_version,certified_at,certified_by_user_id,superseded_at,superseded_by_user_id,correction_reason)
      SELECT s.id,s.user_id,COALESCE(s.record_revision,1),to_jsonb(s),COALESCE(s.certification_hash,''),COALESCE(s.certification_version,1),s.certified_at,s.certified_by_user_id,NOW(),${userId},${reason}
      FROM fstd_sessions s WHERE s.id=${id} AND s.user_id=${userId} AND s.certified_at IS NOT NULL AND COALESCE(s.record_revision,1)=${revision}
      ON CONFLICT(user_id,fstd_session_id,revision_number) DO NOTHING`,
    sql`UPDATE fstd_sessions SET record_revision=COALESCE(record_revision,1)+1,correction_reason=${reason},correction_opened_at=NOW(),correction_opened_by_user_id=${userId},certified_at=NULL,certified_by_user_id=NULL,certification_hash='' WHERE id=${id} AND user_id=${userId} AND certified_at IS NOT NULL AND COALESCE(record_revision,1)=${revision}`,
  ]);
  revalidateFstd();return{success:`Correction R${revision+1} is open.`};
}
