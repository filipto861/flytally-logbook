"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { updatePreferences } from "@/lib/data/user-preferences";
import { alreadySaved } from "@/lib/data/add-once";
import type { FormResult } from "@/lib/form-result";
import { parseCustomRecencyRules,parseRecencyEvidence } from "@/lib/recency-engine";
import { BUILTIN_RECENCY_MONITORS,parseRecencyNotificationDays,refreshRecencySnapshot } from "@/lib/recency-service";

const s=(f:FormData,key:string)=>String(f.get(key)??"").trim();
const BUILTIN_MONITORS=new Set<string>(BUILTIN_RECENCY_MONITORS);
/** Adds the item unless one with the same values is there. The ids are random, so they do not count. */
const sameValues=(a:object,b:object)=>JSON.stringify({...a,id:""})===JSON.stringify({...b,id:""});
const EVIDENCE=["/credentials?view=recency&detail=1","recency rules and evidence"] as const;
async function save(userId:number,change:Parameters<typeof updatePreferences>[1]){await updatePreferences(userId,change);await refreshRecencySnapshot(userId);revalidatePath("/credentials");revalidatePath("/dashboard")}
export async function addRecencyRule(f:FormData):Promise<FormResult>{
  const{userId}=await requireUser(),candidate=parseCustomRecencyRules([{id:`custom-${randomUUID()}`,label:s(f,"label"),windowDays:Number(s(f,"window_days")),metric:s(f,"metric"),target:Number(s(f,"target")),evidence:s(f,"evidence"),aircraftClass:s(f,"aircraft_class"),role:s(f,"role")}])[0];
  if(!candidate)return{error:"Enter a name, a period in days and a target for this rule."};
  let known=false;
  await save(userId,preferences=>{const rules=parseCustomRecencyRules(preferences.recency_rules);known=rules.some(rule=>sameValues(rule,candidate));return known?null:{...preferences,recency_rules:[...rules,candidate].slice(-20)}});
  return known?alreadySaved(...EVIDENCE):{success:"Rule added."};
}
export async function deleteRecencyRule(f:FormData){const{userId}=await requireUser(),id=s(f,"id");await save(userId,preferences=>({...preferences,recency_rules:parseCustomRecencyRules(preferences.recency_rules).filter(rule=>rule.id!==id)}))}
export async function saveRecencyMonitors(f:FormData):Promise<FormResult>{const{userId}=await requireUser(),selected=f.getAll("monitor").map(value=>String(value).trim()).filter(value=>BUILTIN_MONITORS.has(value)),notificationDays=parseRecencyNotificationDays(s(f,"notification_days"));await save(userId,preferences=>({...preferences,recency_monitors:[...new Set(selected)],recency_notification_days:notificationDays}));return{success:"Monitoring saved."}}
export async function addRecencyEvidence(f:FormData):Promise<FormResult>{
  const{userId}=await requireUser(),date=s(f,"date").slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>new Date().toISOString().slice(0,10))return{error:"Enter the date of the evidence. It cannot be in the future."};
  const candidate=parseRecencyEvidence([{id:`evidence-${randomUUID()}`,kind:s(f,"kind"),aircraftClass:s(f,"aircraft_class"),date,minutes:Number(s(f,"minutes")),signer:s(f,"signer"),reference:s(f,"reference"),note:s(f,"note")}])[0];
  if(!candidate)return{error:"Enter the signer and the reference of this evidence, and check its type and class."};
  let known=false;
  await save(userId,preferences=>{const evidence=parseRecencyEvidence(preferences.recency_evidence);known=evidence.some(item=>sameValues(item,candidate));return known?null:{...preferences,recency_evidence:[candidate,...evidence].slice(0,50)}});
  return known?alreadySaved(...EVIDENCE):{success:"Evidence added."};
}
export async function deleteRecencyEvidence(f:FormData){const{userId}=await requireUser(),id=s(f,"id");await save(userId,preferences=>({...preferences,recency_evidence:parseRecencyEvidence(preferences.recency_evidence).filter(item=>item.id!==id)}))}
