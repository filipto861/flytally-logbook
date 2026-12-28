// Two connected pilots (9001 and 9002) and a third pilot (9003) on the real schema, with the real
// server actions for signing, sharing, removing and restoring a flight. Used by the suites about
// signature history and about removing a shared copy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { flightCertificationHash } from "../../lib/certification-integrity.ts";
import { allocatedFunctionTimes } from "../../lib/easa-logbook.ts";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { renderPage } from "./render-page.ts";
import { certifyOpenedNow,correctOpenedNow } from "./opened-record.ts";

export const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
export const PILOT=9001,FRIEND=9002,THIRD=9003;
export const PILOT_NAME="Browser Smoke Pilot",FRIEND_NAME="Browser Friend";
export type Row=Record<string,unknown>;
type FormAction=(form:FormData)=>Promise<unknown>;
type IdFormAction=(id:number,form:FormData)=>Promise<unknown>;
type IdAction=(id:number)=>Promise<unknown>;

export function tryPsql(statement:string){
  const result=spawnSync("psql",["-d",process.env.DATABASE_URL??"","-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  return result;
}
export function psql(statement:string){
  const result=tryPsql(statement);
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
export const rows=(query:string)=>JSON.parse(psql(`SELECT COALESCE(json_agg(r),'[]')::text FROM (${query}) r`)) as Row[];
export const count=(from:string)=>Number(psql(`SELECT COUNT(*) FROM ${from}`));
export const flight=(id:number)=>rows(`SELECT * FROM flights WHERE id=${id}`)[0];
export const request=(id:number)=>rows(`SELECT * FROM flight_participations WHERE id=${id}`)[0];
export const provenance=(flightId:number)=>rows(`SELECT * FROM flight_source_provenance WHERE participant_flight_id=${flightId}`)[0];
export const fields=(values:Record<string,string|number>={})=>{const form=new FormData();for(const [name,value] of Object.entries(values))form.set(name,String(value));return form};
/** Where the action sent the pilot, or an empty string when it stayed on the page. */
export const run=async(action:Promise<unknown>)=>(await actionResult(action.then(state=>(state??{}) as object))).redirectTo??"";
export const flightIdOf=(target:string)=>Number(/^\/flights\/(\d+)$/.exec(target)?.[1])||0;

export let shared:{inviteCrewMember:IdFormAction;acceptSharedFlight:IdAction;signOnlyInstructorParticipation:IdFormAction;signAndAddInstructorParticipation:IdFormAction;addApprovedFlightToLogbook:IdAction};
export let instructor:{requestInstructorApproval:IdFormAction;approveInstructorFlight:IdFormAction;revokeFlightVerification:FormAction};
export let certification:{certifyFlight:IdFormAction;startCertifiedCorrection:IdFormAction;voidCertifiedFlight:(id:number,state:object,form:FormData)=>Promise<{error?:string}>};
export let deleteFlight:IdAction;
export let restore:(userId:number,trashId:number)=>Promise<{flightId?:number;error?:string}>;

export async function prepare(){
  process.env.SIGNING_SECRET??="integration-test-signing-secret-0123456789";
  bootstrapProductionSchema();
  psql(`INSERT INTO users(id,email,display_name,active) VALUES(${THIRD},'browser-third@example.test','Third Pilot',1);
    INSERT INTO user_settings(user_id) VALUES(${PILOT}),(${FRIEND}),(${THIRD}) ON CONFLICT DO NOTHING`);
  connect();
  shared=await importServerModule("app/(protected)/flights/shared-actions.ts");
  instructor=await importServerModule("app/(protected)/flights/instructor-actions.ts");
  // The actions need the version the pilot was shown; these tests act on the record as it is stored now.
  const actions=await importServerModule("app/(protected)/flights/certification-actions.ts") as typeof certification;
  certification={...actions,certifyFlight:certifyOpenedNow(actions.certifyFlight),startCertifiedCorrection:correctOpenedNow(actions.startCertifiedCorrection)};
  ({deleteFlight}=await importServerModule<{deleteFlight:IdAction}>("app/(protected)/flights/actions.ts"));
  ({restoreDeletedFlightRecord:restore}=await importServerModule<{restoreDeletedFlightRecord:typeof restore}>("lib/flight-trash.ts"));
}
/** PILOT is the student and FRIEND the instructor. */
export function connect(){
  psql(`DELETE FROM pilot_connections WHERE ${PILOT} IN (requester_user_id,recipient_user_id) AND ${FRIEND} IN (requester_user_id,recipient_user_id);
    INSERT INTO pilot_connections(requester_user_id,recipient_user_id,relationship,status,requester_label,recipient_label,accepted_at) VALUES(${PILOT},${FRIEND},'recipient_instructor','accepted','instructor','student',NOW())`);
}

let slot=0;
/** A complete, certified flight. Every call is another day and hour, so duplicate detection stays out of the way. */
export function certifiedFlight(role="PIC",values:Row={},owner=PILOT){
  const day=new Date(Date.UTC(2026,3,1+Math.floor(slot/20))).toISOString().slice(0,10),hour=String(slot%20).padStart(2,"0"),next=String(slot%20+1).padStart(2,"0");slot+=1;
  const times=allocatedFunctionTimes(role,60),name=owner===PILOT?PILOT_NAME:FRIEND_NAME;
  const row:Row={user_id:owner,date:day,registration:"OK-E2E",evidence:"EASA",aircraft_class:"SEP",regulatory_category:"AEROPLANE",operation_type:"SP",aircraft_type:"B23",aircraft_make:"BRM Aero",aircraft_model:"Bristell B23",engine_type:"SE",departure:"LKLT",arrival:"LKPR",
    off_block:`${hour}:00`,takeoff:`${hour}:00`,landing:`${next}:00`,on_block:`${next}:00`,role,starts:1,landings_day:1,commander:["PIC","SOLO"].includes(role)?name:"",instructor:role==="DUAL"?FRIEND_NAME:"",task:"Local",
    pic_minutes:times.picMinutes,copilot_minutes:times.copilotMinutes,dual_minutes:times.dualMinutes,instructor_minutes:times.instructorMinutes,movement_evidence_recorded:"true",takeoffs_day:1,approaches_day:1,...values};
  const literal=(value:unknown)=>value===null?"NULL":typeof value==="number"?String(value):`'${String(value).replaceAll("'","''")}'`;
  const id=Number(psql(`INSERT INTO flights(${Object.keys(row).join(",")}) VALUES(${Object.values(row).map(literal).join(",")}) RETURNING id`));
  certifyRow(id);
  return id;
}
/** Certifies the stored row as the application would, without its completeness questions. */
export function certifyRow(id:number){
  const stored=flight(id),owner=Number(stored.user_id);
  psql(`UPDATE flights SET certified_at=NOW(),certified_by_user_id=${owner},certification_hash='${flightCertificationHash({...stored,certification_version:8},owner,8)}',certification_version=8,locked_at=NOW(),locked_by_user_id=${owner} WHERE id=${id}`);
}
const requestOf=(source:number,to=FRIEND)=>Number(psql(`SELECT id FROM flight_participations WHERE source_flight_id=${source} AND participant_user_id=${to} ORDER BY id DESC LIMIT 1`))||0;
/** The invitation that the source pilot sends for the current revision. */
export async function invite(source:number,role:string,to=FRIEND){
  actAs(Number(flight(source).user_id));
  await run(shared.inviteCrewMember(source,fields({participant_id:to,participant_role:role})));
  return requestOf(source,to);
}
/** The verification request that a student sends to the connected instructor. */
export async function requestSignature(source:number){
  actAs(PILOT);await instructor.requestInstructorApproval(source,fields({instructor_id:FRIEND}));
  return requestOf(source);
}
/** Invites FRIEND, who accepts. Returns the new draft in FRIEND's logbook. */
export async function acceptedCopy(source:number,role="OBSERVER"){
  const id=await invite(source,role);actAs(FRIEND);
  const copy=flightIdOf(await run(role==="INSTRUCTOR"?shared.signAndAddInstructorParticipation(id,fields()):shared.acceptSharedFlight(id)));
  assert.ok(copy,"the copy was added");
  return{request:id,copy};
}
/** Opens the certified flight for correction, changes it and certifies the next revision. */
export async function correctFlight(id:number,change="note='Corrected'"){
  actAs(Number(flight(id).user_id));
  await run(certification.startCertifiedCorrection(id,fields({reason:"Wrong value recorded"})));
  psql(`UPDATE flights SET ${change} WHERE id=${id}`);certifyRow(id);
}
export const voidFlight=(id:number)=>run(certification.voidCertifiedFlight(id,{},fields({reason:"Entered by mistake"})));
/** The page as the signed-in pilot sees it, or null when it does not exist for that pilot. */
export async function page(file:string,params:Record<string,string>={},query:Record<string,string>={}){
  try{return(await renderPage(`app/(protected)/${file}/page.tsx`,query,params)).replaceAll("&#x27;","'").replaceAll("&amp;","&")}
  catch(error){if(error instanceof Error&&error.message==="NEXT_NOT_FOUND")return null;throw error}
}
/** Text without markup, for reading whole sentences. */
export const plain=(html:string|null)=>(html??"").replace(/<[^>]+>/g," ").replace(/\s+/g," ");
/** While this is in force, saving a recency snapshot fails, as it would during a short database problem. */
export async function withoutRecencyRefresh<T>(work:()=>Promise<T>):Promise<T>{
  psql(`CREATE FUNCTION test_refuse_recency() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'recency refresh failed'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER test_refuse_recency BEFORE UPDATE ON user_settings FOR EACH ROW EXECUTE FUNCTION test_refuse_recency()`);
  const log=console.error;console.error=()=>{};
  try{return await work()}finally{console.error=log;psql("DROP TRIGGER test_refuse_recency ON user_settings;DROP FUNCTION test_refuse_recency()")}
}
