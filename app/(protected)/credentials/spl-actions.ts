"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { addOnce,alreadySaved } from "@/lib/data/add-once";
import type { FormResult } from "@/lib/form-result";
import { ensureV162Schema } from "@/lib/v162-schema";

const text=(form:FormData,name:string,max=160)=>String(form.get(name)??"").trim().slice(0,max);
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
const refresh=()=>{revalidatePath("/credentials");revalidatePath("/dashboard")};

export async function addSplProficiencyEvidence(form:FormData):Promise<FormResult>{
  const{userId}=await requireUser();await ensureV162Schema();const context=text(form,"aircraft_context",20).toUpperCase(),date=text(form,"evidence_date",10),signer=text(form,"signer",120),reference=text(form,"reference",120),note=text(form,"note",300);
  if(!["SAILPLANE","TMG"].includes(context)||!validDate(date)||!signer||!reference)return{error:"Enter the aircraft context, date, signer and reference of this evidence."};
  const added=await addOnce(userId,sql`WITH added AS(
      INSERT INTO spl_recency_evidence(user_id,evidence_kind,aircraft_context,evidence_date,signer,reference,note)
      SELECT ${userId}::bigint,'PROFICIENCY_CHECK',${context}::text,${date}::date,${signer}::text,${reference}::text,${note}::text
      WHERE NOT EXISTS(SELECT 1 FROM spl_recency_evidence e WHERE e.user_id=${userId} AND e.evidence_kind='PROFICIENCY_CHECK' AND e.aircraft_context=${context} AND e.evidence_date=${date}::date AND e.signer=${signer} AND e.reference=${reference} AND e.note=${note})
      RETURNING id
    ) SELECT COUNT(*)::int added FROM added`);
  if(!added)return alreadySaved("/credentials?view=recency&detail=1","recency evidence");
  refresh();return{success:"Evidence added."};
}

export async function deleteSplProficiencyEvidence(form:FormData){
  const{userId}=await requireUser();await ensureV162Schema();const id=Number(form.get("id"));if(!Number.isSafeInteger(id)||id<=0)return;await sql`DELETE FROM spl_recency_evidence WHERE id=${id} AND user_id=${userId}`;refresh();
}
