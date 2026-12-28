import "server-only";
import { reminderStage,reminderTitle } from "@/lib/notification-reminders";
import { sql } from "@/lib/db";
import { instructorSignatureCounts } from "@/lib/recency-role";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { ensureV1353Schema } from "@/lib/v1353-schema";
import { ensureV151Schema } from "@/lib/v151-schema";
import { ensureV165Schema } from "@/lib/v165-schema";
import { credentialValidity } from "@/lib/credential-validity";
import { resolveMovementCompatibility } from "@/lib/legacy-movement";
import { parsePilotPreferences,type PilotPreferences } from "@/lib/logbook-print";
import { daysBetween,evaluateCustomRule,evaluateLaplA,flightMinutes,parseCustomRecencyRules,parseRecencyEvidence,type RecencyEvaluation,type RecencyFlight } from "@/lib/recency-engine";
import { recencyOutcome,type RecencyOutcome } from "@/lib/recency-status-view";
import { classRatingPrivileges,evaluatePassengerPrivilege,evaluateRevalidationPrivilege } from "@/lib/class-rating-privilege";
import { isAeroplaneIrQualification } from "@/lib/regulatory-qualification";
import { confirmedQualificationMatches,hasConfirmedQualificationStructure,qualificationLogicScope } from "@/lib/qualification-record";

const t=(value:unknown)=>String(value??"").trim();
const upper=(value:unknown)=>t(value).toUpperCase();
const todayIso=()=>new Date().toISOString().slice(0,10);
const aeroplaneIr=(row:Record<string,unknown>)=>hasConfirmedQualificationStructure(row)?confirmedQualificationMatches(row,"INSTRUMENT","AEROPLANE","PILOT")&&isAeroplaneIrQualification(qualificationLogicScope(row)):isAeroplaneIrQualification(row.qualification_type);
const aeroplaneNight=(row:Record<string,unknown>)=>hasConfirmedQualificationStructure(row)?confirmedQualificationMatches(row,"OPERATIONAL","AEROPLANE","PILOT")&&upper(qualificationLogicScope(row)).includes("NIGHT"):upper(row.qualification_type).includes("NIGHT");
const currentCredential=(row:Record<string,unknown>,today:string)=>{const state=credentialValidity({mode:row.validity_mode,validUntil:row.valid_until,recencyUntil:row.recency_until},today);return state.status!=="expired"&&state.status!=="incomplete"};
const LEGACY_MOVEMENT_NOTE="Certified legacy EASA flights that pre-date structured PF counters use a conservative compatibility rule: each historically recorded landing supplies one take-off and one approach. Structured-era records without PF movement evidence are never inferred.";
const annotateLegacyMovement=(item:RecencyEvaluation,legacyCount:number):RecencyEvaluation=>{
  if(!["FCL.060","FCL.140.A","FCL.740.A"].includes(item.code))return item;
  let note=item.note??"";
  note=note.replace("Record-based indicator uses certified flights with explicit take-off, approach and landing evidence. Older flights without structured movement evidence are not inferred.",`Record-based indicator uses certified flight evidence. ${LEGACY_MOVEMENT_NOTE}`);
  note=note.replace("FCL.740.A requires both 12 take-offs and 12 landings; FlyTally no longer substitutes landings for missing take-off evidence.",`FCL.740.A requires both 12 take-offs and 12 landings. ${LEGACY_MOVEMENT_NOTE}`);
  if(legacyCount>0&&!note.includes(LEGACY_MOVEMENT_NOTE))note=`${note} ${LEGACY_MOVEMENT_NOTE}`.trim();
  return{...item,note,meta:{...(item.meta??{}),legacyMovementFlights:legacyCount}};
};
export const BUILTIN_RECENCY_MONITORS=["lapl-fcl140a","sep-passenger-day","sep-passenger-night","tmg-passenger-day","tmg-passenger-night","sep-revalidation","tmg-revalidation","credential-deadlines"] as const;
export type RecencyMonitor={id:string;label:string;detail:string};
export type RecencyDeadline={label:string;state:ReturnType<typeof credentialValidity>};
/** "not-evaluated" means that no rule was evaluated. It is neither good nor bad news and is never shown as OK. */
export type RecencySnapshot={generatedAt:string;status:RecencyOutcome;evaluatedCount:number;reviewCount:number;dueSoonCount:number;nextDate?:string;label:string};
export type RecencyState={today:string;preferences:PilotPreferences;availableMonitors:RecencyMonitor[];enabled:Set<string>;evaluations:RecencyEvaluation[];deadlineItems:RecencyDeadline[];monitorDeadlines:boolean;reviewCount:number;dueSoonCount:number;notificationDays:number;evidence:ReturnType<typeof parseRecencyEvidence>;customIds:Set<string>};
type ServiceRecencyFlight=RecencyFlight&{legacyMovementInferred?:boolean;ullMovementInferred?:boolean};

export function parseRecencyNotificationDays(value:unknown){const days=Math.round(Number(value)||0);return[7,14,30].includes(days)?days:0}
export function parseRecencySnapshot(value:unknown):RecencySnapshot|null{
  let raw:unknown=value;if(typeof raw==="string"){try{raw=JSON.parse(raw)}catch{return null}}
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
  const v=raw as Record<string,unknown>,status=t(v.status) as RecencySnapshot["status"],generatedAt=t(v.generatedAt),number=(item:unknown)=>Math.max(0,Math.round(Number(item)||0)),evaluatedCount=number(v.evaluatedCount);
  if(!["ok","warning","attention","not-evaluated"].includes(status)||!/^\d{4}-\d{2}-\d{2}/.test(generatedAt))return null;
  // Older snapshots said "ok" even when nothing had been evaluated. Without the count they prove nothing.
  if(status==="ok"&&!evaluatedCount)return null;
  return{generatedAt,status,evaluatedCount,reviewCount:number(v.reviewCount),dueSoonCount:number(v.dueSoonCount),nextDate:/^\d{4}-\d{2}-\d{2}$/.test(t(v.nextDate))?t(v.nextDate):undefined,label:t(v.label)||"Recency status"};
}
const daysUntil=(today:string,date?:string)=>date?daysBetween(today,date):Number.POSITIVE_INFINITY;

export async function getRecencyStateForUser(userId:number,preferencesOverride?:PilotPreferences):Promise<RecencyState>{
  await ensureDatabaseOptimizations();await Promise.all([ensureV1353Schema(),ensureV151Schema(),ensureV165Schema()]);
  const today=todayIso();
  const settingsPromise:Promise<Array<Record<string,unknown>>>=preferencesOverride?Promise.resolve([]):sql`SELECT preferences_json FROM user_settings WHERE user_id=${userId} LIMIT 1` as Promise<Array<Record<string,unknown>>>;
  const[settings,licences,qualifications,expiries]=await Promise.all([
    settingsPromise,
    sql`SELECT licence_type,validity_mode,valid_until::text valid_until,recency_until::text recency_until FROM pilot_licences WHERE user_id=${userId} AND active=TRUE` as Promise<Array<Record<string,unknown>>>,
    sql`SELECT q.id,l.licence_type,q.qualification_type,q.qualification_family,q.regulatory_category,q.qualification_scope,q.privilege_role,q.classification_source,q.validity_mode,q.valid_until::text valid_until,q.recency_until::text recency_until
      FROM pilot_qualifications q JOIN pilot_licences l ON l.id=q.licence_id AND l.user_id=q.user_id
      WHERE q.user_id=${userId} AND q.active=TRUE AND l.active=TRUE AND COALESCE(q.record_kind,'')<>'aircraft_training'` as Promise<Array<Record<string,unknown>>>,
    sql`SELECT label,expiry_date::text expiry_date,warning_days FROM user_expiries WHERE user_id=${userId} AND UPPER(TRIM(category))<>'LICENCE' AND active=1 AND expiry_date<'9999-01-01' ORDER BY expiry_date` as Promise<Array<Record<string,unknown>>>,
  ]);
  const preferences=preferencesOverride??parsePilotPreferences(settings[0]?.preferences_json),customRules=parseCustomRecencyRules(preferences.recency_rules),evidence=parseRecencyEvidence(preferences.recency_evidence),maxDays=Math.max(730,...customRules.map(rule=>rule.windowDays));
  const rows=await sql`SELECT f.date,f.starts,f.evidence,f.aircraft_class,f.role,f.off_block,f.on_block,f.landings_day,f.landings_night,f.movement_evidence_recorded,f.takeoffs_day,f.takeoffs_night,f.approaches_day,f.approaches_night,f.purpose_code,f.task,f.note,a.part_fcl_credit_class,a.part_fcl_credit_basis,a.part_fcl_credit_from,ARRAY(SELECT v.verification_role FROM flight_verifications v WHERE v.flight_id=f.id AND v.flight_user_id=f.user_id AND v.record_revision=COALESCE(f.record_revision,1) AND v.flight_hash=f.certification_hash AND v.status='signed') signed_roles,NOT EXISTS(SELECT 1 FROM flight_audit_log created_audit JOIN flytally_feature_migrations movement_migration ON movement_migration.migration_key='v1.35.3-fcl060-structured-movements' WHERE created_audit.flight_id=f.id AND created_audit.user_id=f.user_id AND created_audit.action='created' AND created_audit.changed_at>=movement_migration.applied_at) legacy_movement_candidate FROM flights f LEFT JOIN aircraft a ON a.user_id=f.user_id AND UPPER(TRIM(a.registration))=UPPER(TRIM(f.registration)) WHERE f.user_id=${userId} AND f.certified_at IS NOT NULL AND CASE WHEN f.date~'^\\d{4}-\\d{2}-\\d{2}$' THEN f.date::date ELSE NULL END>=CURRENT_DATE-(${maxDays}::int*INTERVAL '1 day') ORDER BY f.date DESC,f.id DESC` as Array<Record<string,unknown>>;
  const flights:ServiceRecencyFlight[]=rows.map(row=>{const movement=resolveMovementCompatibility({evidence:row.evidence,movementEvidenceRecorded:row.movement_evidence_recorded,legacyMovementCandidate:row.legacy_movement_candidate,starts:row.starts,landingsDay:row.landings_day,landingsNight:row.landings_night,takeoffsDay:row.takeoffs_day,takeoffsNight:row.takeoffs_night,approachesDay:row.approaches_day,approachesNight:row.approaches_night});return{date:t(row.date).slice(0,10),starts:Number(row.starts)||0,evidence:t(row.evidence),aircraftClass:t(row.aircraft_class),role:t(row.role),minutes:flightMinutes(row.off_block,row.on_block),landingsDay:Number(row.landings_day)||0,landingsNight:Number(row.landings_night)||0,movementEvidenceRecorded:movement.movementEvidenceRecorded,takeoffsDay:movement.takeoffsDay,takeoffsNight:movement.takeoffsNight,approachesDay:movement.approachesDay,approachesNight:movement.approachesNight,legacyMovementInferred:movement.legacyMovementInferred,ullMovementInferred:movement.ullMovementInferred,purposeCode:t(row.purpose_code),task:t(row.task),note:t(row.note),instructorSigned:instructorSignatureCounts(row.role,row.signed_roles),partFclCreditClass:t(row.part_fcl_credit_class),partFclCreditBasis:t(row.part_fcl_credit_basis),partFclCreditFrom:t(row.part_fcl_credit_from).slice(0,10)}});
  const legacyMovementCount=flights.filter(f=>f.legacyMovementInferred).length;
  const hasLapl=licences.some(row=>upper(row.licence_type)==="LAPL(A)"),privileges=classRatingPrivileges(licences.map(row=>row.licence_type),qualifications,today);
  const hasIr=qualifications.some(row=>aeroplaneIr(row)&&currentCredential(row,today)),hasNight=hasIr||qualifications.some(row=>aeroplaneNight(row)&&currentCredential(row,today));
  // One monitor per class covers SEP(land) and SEP(sea), so a saved monitor choice never hides one of them.
  const classes=(["SEP","TMG"] as const).flatMap(aircraftClass=>{const items=privileges.filter(item=>item.aircraftClass===aircraftClass);return items.length?[{aircraftClass,key:aircraftClass.toLowerCase(),items,expiries:items.flatMap(item=>item.dated?[item.dated.validUntil]:[])}]:[]});
  const availableMonitors:RecencyMonitor[]=[];
  if(hasLapl)availableMonitors.push({id:"lapl-fcl140a",label:"LAPL(A) flying privileges",detail:"FCL.140.A · rolling 2-year recency / proficiency check"});
  for(const{aircraftClass,key}of classes){
    availableMonitors.push({id:`${key}-passenger-day`,label:`${aircraftClass} passenger currency`,detail:"FCL.060 · 3 take-offs, approaches and landings as PF"});
    if(hasNight)availableMonitors.push({id:`${key}-passenger-night`,label:`${aircraftClass} night passenger currency`,detail:hasIr?"FCL.060 · PF movements + current IR":"FCL.060 · PF movements including one at night"});
  }
  for(const{aircraftClass,key,expiries}of classes)if(expiries.length)availableMonitors.push({id:`${key}-revalidation`,label:`${aircraftClass} class rating revalidation`,detail:`FCL.740.A · expiry ${expiries.join(" / ")}`});
  availableMonitors.push({id:"credential-deadlines",label:"Licence & document deadlines",detail:"Expiry and warning-window monitoring"});
  const savedRaw=preferences.recency_monitors,configured=Array.isArray(savedRaw),savedIds=new Set(configured?(savedRaw as unknown[]).map(value=>t(value)):availableMonitors.map(item=>item.id)),availableIds=new Set(availableMonitors.map(item=>item.id)),enabled=new Set([...savedIds].filter(id=>availableIds.has(id)));
  const evaluations:RecencyEvaluation[]=[];
  if(hasLapl&&enabled.has("lapl-fcl140a"))evaluations.push(evaluateLaplA(flights,today,evidence));
  for(const{key,items}of classes)for(const privilege of items){
    if(enabled.has(`${key}-passenger-day`))evaluations.push(evaluatePassengerPrivilege(flights,privilege,hasIr,today,"day"));
    if(hasNight&&enabled.has(`${key}-passenger-night`))evaluations.push(evaluatePassengerPrivilege(flights,privilege,hasIr,today,"night"));
  }
  for(const{key,items}of classes)if(enabled.has(`${key}-revalidation`))for(const privilege of items){const item=evaluateRevalidationPrivilege(privilege,privileges,flights,evidence,today);if(item)evaluations.push(item)}
  evaluations.push(...customRules.map(rule=>evaluateCustomRule(rule,flights,today)));
  for(let index=0;index<evaluations.length;index+=1)evaluations[index]=annotateLegacyMovement(evaluations[index],legacyMovementCount);
  const deadlineItems:RecencyDeadline[]=[...licences.map(row=>({label:t(row.licence_type),state:credentialValidity({mode:row.validity_mode,validUntil:row.valid_until,recencyUntil:row.recency_until},today)})),...qualifications.map(row=>({label:t(row.qualification_type),state:credentialValidity({mode:row.validity_mode,validUntil:row.valid_until,recencyUntil:row.recency_until},today)})),...expiries.map(row=>({label:t(row.label),state:credentialValidity({mode:"date",validUntil:row.expiry_date,warningDays:row.warning_days},today)}))].filter(item=>item.state.status==="warning"||item.state.status==="expired").sort((a,b)=>(a.state.daysRemaining??99999)-(b.state.daysRemaining??99999));
  const monitorDeadlines=enabled.has("credential-deadlines"),notificationDays=parseRecencyNotificationDays(preferences.recency_notification_days),dueSoonCount=notificationDays?evaluations.filter(item=>item.status==="current"&&item.forecastDate&&daysUntil(today,item.forecastDate)>=0&&daysUntil(today,item.forecastDate)<=notificationDays).length:0,reviewCount=evaluations.filter(item=>item.status!=="current").length+(monitorDeadlines?deadlineItems.length:0),customIds=new Set(customRules.map(rule=>rule.id));
  return{today,preferences,availableMonitors,enabled,evaluations,deadlineItems,monitorDeadlines,reviewCount,dueSoonCount,notificationDays,evidence,customIds};
}

export function recencySnapshotFromState(state:RecencyState):RecencySnapshot{
  const dates=[...state.evaluations.map(item=>item.forecastDate||item.deadline),...state.deadlineItems.map(item=>item.state.until)].filter((value):value is string=>typeof value==="string"&&value>=state.today).sort(),evaluatedCount=state.evaluations.length;
  const status=recencyOutcome({evaluatedCount,reviewCount:state.reviewCount,dueSoonCount:state.dueSoonCount});
  const label={attention:`${state.reviewCount} item${state.reviewCount===1?"":"s"} need review`,"not-evaluated":"No aeroplane recency evaluated",warning:`${state.dueSoonCount} item${state.dueSoonCount===1?"":"s"} due soon`,ok:"Recency OK"}[status];
  return{generatedAt:new Date().toISOString(),status,evaluatedCount,reviewCount:state.reviewCount,dueSoonCount:state.dueSoonCount,nextDate:dates[0],label};
}
/** Writes only recency_snapshot, so preferences the pilot saves at the same moment are kept. */
async function saveRecencySnapshot(userId:number,snapshot:RecencySnapshot){
  await sql`UPDATE user_settings SET preferences_json=jsonb_set(
      CASE jsonb_typeof(preferences_json::jsonb) WHEN 'object' THEN preferences_json::jsonb WHEN 'string' THEN (preferences_json::jsonb#>>'{}')::jsonb ELSE '{}'::jsonb END,
      '{recency_snapshot}',${JSON.stringify(snapshot)}::jsonb,TRUE),updated_at=NOW()
    WHERE user_id=${userId}`;
}
export async function refreshRecencyState(userId:number){const state=await getRecencyStateForUser(userId),snapshot=recencySnapshotFromState(state);await saveRecencySnapshot(userId,snapshot);return{state,snapshot}}
export async function refreshRecencySnapshot(userId:number){return(await refreshRecencyState(userId)).snapshot}
/**
 * Refreshes the overview after a change that is already committed. The change stays done when this fails: it is
 * logged and false is returned, and the daily run or the next visit of the recency page refreshes the overview.
 */
export async function refreshRecencyAfter(change:string,userId:number):Promise<boolean>{
  try{await refreshRecencySnapshot(userId);return true}catch(error){console.error(`recency-refresh-after-${change}-failed`,{userId,error});return false}
}
export function recencyAlertsFromState(state:RecencyState){
  if(!state.notificationDays)return[] as Array<{title:string;body:string;dedupeKey:string}>;
  const alerts:Array<{title:string;body:string;dedupeKey:string}>=[];
  for(const item of state.evaluations){
    const forecastDays=item.forecastDate?daysUntil(state.today,item.forecastDate):Number.POSITIVE_INFINITY,deadlineDays=item.deadline?daysUntil(state.today,item.deadline):Number.POSITIVE_INFINITY;
    if(item.status==="not-current"){
      alerts.push({title:item.title,body:item.summary,dedupeKey:`recency:${item.id}:not-current:${item.deadline||item.summary}`});
    }else if(item.status==="attention"&&deadlineDays<=state.notificationDays){
      const stage=reminderStage(deadlineDays,state.notificationDays);
      alerts.push({title:reminderTitle(item.title,deadlineDays),body:item.summary,dedupeKey:`recency:${item.id}:attention:${stage}:${item.deadline||"unknown"}`});
    }else if(item.status==="current"&&item.forecastDate&&forecastDays>=0&&forecastDays<=state.notificationDays){
      const stage=reminderStage(forecastDays,state.notificationDays);
      alerts.push({title:reminderTitle(item.title,forecastDays),body:`If no new qualifying activity is recorded, the current indication changes on ${item.forecastDate}.`,dedupeKey:`recency:${item.id}:forecast:${stage}:${item.forecastDate}`});
    }
  }
  if(state.monitorDeadlines){
    for(const item of state.deadlineItems){
      const days=item.state.daysRemaining??Number.POSITIVE_INFINITY;
      if(item.state.status==="expired"||days<=state.notificationDays){
        const stage=reminderStage(days,state.notificationDays);
        alerts.push({title:reminderTitle(item.label,days),body:item.state.label,dedupeKey:`recency:deadline:${item.label}:${stage}:${item.state.until||"unknown"}`});
      }
    }
  }
  return alerts;
}
