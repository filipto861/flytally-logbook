"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { addOnce,alreadySaved } from "@/lib/data/add-once";
import type { FormResult } from "@/lib/form-result";
import { ensureV164Schema } from "@/lib/v164-schema";

const text=(form:FormData,name:string,max=160)=>String(form.get(name)??"").trim().slice(0,max);
const validDate=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(new Date(`${value}T00:00:00Z`).getTime());
const classes=new Set(["HOT_AIR_BALLOON","GAS_BALLOON","HOT_AIR_AIRSHIP","MIXED_BALLOON"]),groups=new Set(["","A","B","C","D"]);
const refresh=()=>{revalidatePath("/credentials");revalidatePath("/dashboard")};

export async function addBalloonProficiencyEvidence(form:FormData):Promise<FormResult>{
  const{userId}=await requireUser();await ensureV164Schema();const balloonClass=text(form,"balloon_class",24).toUpperCase(),rawGroup=text(form,"balloon_group",1).toUpperCase(),balloonGroup=balloonClass==="HOT_AIR_BALLOON"?rawGroup:"",date=text(form,"evidence_date",10),signer=text(form,"signer",120),reference=text(form,"reference",120),note=text(form,"note",300);
  if(!classes.has(balloonClass)||!groups.has(balloonGroup)||balloonClass==="HOT_AIR_BALLOON"&&!balloonGroup||!validDate(date)||!signer||!reference)return{error:"Enter the balloon class and group, date, signer and reference of this evidence."};
  const added=await addOnce(userId,sql`WITH added AS(
      INSERT INTO bpl_recency_evidence(user_id,evidence_kind,balloon_class,balloon_group,evidence_date,signer,reference,note)
      SELECT ${userId}::bigint,'PROFICIENCY_CHECK',${balloonClass}::text,${balloonGroup}::text,${date}::date,${signer}::text,${reference}::text,${note}::text
      WHERE NOT EXISTS(SELECT 1 FROM bpl_recency_evidence e WHERE e.user_id=${userId} AND e.evidence_kind='PROFICIENCY_CHECK' AND e.balloon_class=${balloonClass} AND e.balloon_group=${balloonGroup} AND e.evidence_date=${date}::date AND e.signer=${signer} AND e.reference=${reference} AND e.note=${note})
      RETURNING id
    ) SELECT COUNT(*)::int added FROM added`);
  if(!added)return alreadySaved("/credentials?view=recency&detail=1","recency evidence");
  refresh();return{success:"Evidence added."};
}

export async function deleteBalloonProficiencyEvidence(form:FormData){
  const{userId}=await requireUser();await ensureV164Schema();const id=Number(form.get("id"));if(!Number.isSafeInteger(id)||id<=0)return;await sql`DELETE FROM bpl_recency_evidence WHERE id=${id} AND user_id=${userId}`;refresh();
}
