import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before,beforeEach,test } from "node:test";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { requestFrom,useRequestStubs } from "./request-context.ts";

// Runs the real recency services, the reminder cron and the void action on the real schema.
// Every case is a pilot who was told something wrong about their recency.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,FRIEND=9002;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const day=(offset:number)=>new Date(Date.now()+offset*86400000).toISOString().slice(0,10);
const literal=(value:unknown)=>typeof value==="number"||typeof value==="boolean"?String(value):`'${String(value).replaceAll("'","''")}'`;

let next=9700;
/** A certified flight, 60 minutes, three PF take-offs, approaches and landings by day. */
function flight(columns:Record<string,unknown>={},signed=false){
  const id=++next;
  const all:Record<string,unknown>={date:day(-5),evidence:"EASA",registration:`OK-R${id}`,aircraft_class:"SEP",aircraft_model:"B23",regulatory_category:"AEROPLANE",role:"PIC",off_block:"10:00",takeoff:"10:00",landing:"11:00",on_block:"11:00",
    starts:3,landings_day:3,takeoffs_day:3,approaches_day:3,movement_evidence_recorded:true,certified_at:new Date().toISOString(),certification_hash:`hash-${id}`,locked_at:new Date().toISOString(),...columns};
  psql(`INSERT INTO flights(id,user_id,${Object.keys(all).join(",")}) VALUES(${id},${PILOT},${Object.values(all).map(literal).join(",")})`);
  if(signed)psql(`INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,status,signed_at) VALUES(${id},${PILOT},${FRIEND},'INSTRUCTOR',1,'hash-${id}','signed',NOW())`);
  return id;
}
function licence(type:string,active=true){
  return Number(psql(`INSERT INTO pilot_licences(user_id,licence_type,licence_number,validity_mode,active) VALUES(${PILOT},'${type}','CZ-${++next}','unlimited',${active}) RETURNING id`));
}
function rating(licenceId:number,type:string,validUntil?:string,mode=validUntil?"date":"unlimited"){
  return Number(psql(`INSERT INTO pilot_qualifications(licence_id,user_id,qualification_type,certificate_reference,validity_mode,valid_until) VALUES(${licenceId},${PILOT},'${type}','ref-${++next}','${mode}',${validUntil?`'${validUntil}'`:"NULL"}) RETURNING id`));
}

type Evaluation={id:string;title:string;status:string;badge?:string;summary:string;forecastDate?:string;requirements:Array<{id:string;met:boolean;current:number}>};
type State={evaluations:Evaluation[];availableMonitors:Array<{id:string}>};
type RecencyService={getRecencyStateForUser:(id:number)=>Promise<State>;recencySnapshotFromState:(state:State)=>{status:string;label:string};parseRecencySnapshot:(value:unknown)=>{status:string}|null;recencyAlertsFromState:(state:State)=>unknown[]};
let recency:RecencyService;
const evaluation=async(id:string)=>(await recency.getRecencyStateForUser(PILOT)).evaluations.find(item=>item.id===id);

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
  recency=await importServerModule<RecencyService>("lib/recency-service.ts");
});
beforeEach(()=>{
  if(!enabled)return;
  psql(`BEGIN;ALTER TABLE flights DISABLE TRIGGER USER;DELETE FROM flight_verifications;DELETE FROM flights;ALTER TABLE flights ENABLE TRIGGER USER;
    DELETE FROM pilot_qualifications;DELETE FROM pilot_licences;DELETE FROM user_notifications;UPDATE user_settings SET preferences_json='{}'::jsonb;COMMIT;`);
});

test("a pilot with nothing to evaluate is never told that recency is OK",{skip:!enabled},async()=>{
  const state=await recency.getRecencyStateForUser(PILOT);
  assert.deepEqual(state.evaluations,[]);
  const snapshot=recency.recencySnapshotFromState(state);
  assert.equal(snapshot.status,"not-evaluated");
  assert.doesNotMatch(snapshot.label,/ok|current/i);
  assert.equal(recency.parseRecencySnapshot(JSON.stringify(snapshot))?.status,"not-evaluated","the stored snapshot keeps the state");
  assert.deepEqual(recency.recencyAlertsFromState({...state,notificationDays:30} as State),[]);
  // Snapshots written before this state existed say "ok" without saying what was evaluated.
  assert.equal(recency.parseRecencySnapshot({generatedAt:new Date().toISOString(),status:"ok",reviewCount:0,dueSoonCount:0,label:"Recency OK"}),null);
  licenceWithCurrentSep();
  const evaluated=recency.recencySnapshotFromState(await recency.getRecencyStateForUser(PILOT));
  assert.equal(evaluated.status,"ok");
  assert.equal(recency.parseRecencySnapshot(evaluated)?.status,"ok");
});
function licenceWithCurrentSep(){const id=licence("PPL(A)");rating(id,"SEP(land)",day(500));flight();return id}

test("a rating on an archived licence neither grants nor supports anything",{skip:!enabled},async()=>{
  const current=licenceWithCurrentSep();
  rating(current,"NIGHT(A)");
  const night=await evaluation("fcl060-sep-night");
  assert.equal(night?.status,"not-current","no night movement is recorded");
  rating(licence("CPL(A)",false),"IR(A)",day(300));
  const withArchivedIr=await evaluation("fcl060-sep-night");
  assert.equal(withArchivedIr?.status,"not-current","an archived IR must not remove the night requirement");
  assert.ok(withArchivedIr?.requirements.some(item=>item.id==="night-landings"));
  psql(`UPDATE pilot_licences SET active=FALSE WHERE id=${current}`);
  const state=await recency.getRecencyStateForUser(PILOT);
  assert.deepEqual(state.evaluations,[],"the archived PPL(A) has no recency any more");
});

test("the SPL and helicopter services ignore ratings on archived licences",{skip:!enabled},async()=>{
  const spl=await importServerModule<{getSplRecencyStateForUser:(id:number)=>Promise<{hasTmgPrivilege:boolean;partFclTmgPrivilege:boolean;configuredLaunchMethods:string[]}|null>}>("lib/spl-recency-service.ts");
  const helicopter=await importServerModule<{getHelicopterRecencyStateForUser:(id:number)=>Promise<{hasIrH:boolean;hasNightPrivilege:boolean}|null>}>("lib/helicopter-recency-service.ts");
  licence("SPL");licence("PPL(H)");
  rating(licence("PPL(A)",false),"TMG",day(300));
  const archivedSpl=licence("SPL",false);rating(archivedSpl,"TMG");rating(archivedSpl,"Winch launch");
  const archivedHelicopter=licence("CPL(H)",false);rating(archivedHelicopter,"IR(H)",day(300));rating(archivedHelicopter,"NIGHT(H)");
  const splState=await spl.getSplRecencyStateForUser(PILOT);
  assert.deepEqual([splState?.hasTmgPrivilege,splState?.partFclTmgPrivilege,splState?.configuredLaunchMethods],[false,false,[]]);
  const helicopterState=await helicopter.getHelicopterRecencyStateForUser(PILOT);
  assert.deepEqual([helicopterState?.hasIrH,helicopterState?.hasNightPrivilege],[false,false]);
});

test("passenger recency is not CURRENT on an expired or undated class rating",{skip:!enabled},async()=>{
  const ppl=licence("PPL(A)"),sep=rating(ppl,"SEP(land)",day(-1));flight();
  const expired=await evaluation("fcl060-sep-day");
  assert.equal(expired?.status,"not-current");
  assert.equal(expired?.badge,"RATING EXPIRED");
  assert.match(expired!.summary,new RegExp(day(-1)));
  assert.equal(expired?.forecastDate,undefined);
  assert.ok(expired?.requirements.every(item=>item.met),"the movements stay visible");
  psql(`UPDATE pilot_qualifications SET valid_until=NULL WHERE id=${sep}`);
  const undated=await evaluation("fcl060-sep-day");
  assert.deepEqual([undated?.status,undated?.badge],["attention","DATE NEEDED"]);
  psql(`UPDATE pilot_qualifications SET valid_until='${day(0)}' WHERE id=${sep}`);
  const lastDay=await evaluation("fcl060-sep-day");
  assert.equal(lastDay?.status,"current","the rating is valid through its last day");
  assert.equal(lastDay?.forecastDate,day(1),"the forecast stops with the rating, not with the 90-day window");
});

test("a LAPL(A) has no class rating date, so an old saved date does not switch it off",{skip:!enabled},async()=>{
  rating(licence("LAPL(A)"),"SEP(land)",day(-400));flight();
  assert.equal((await evaluation("fcl060-sep-day"))?.status,"current");
});

test("a valid SEP(sea) does not hide an expired SEP(land), and unattributed flights credit neither",{skip:!enabled},async()=>{
  const ppl=licence("PPL(A)");rating(ppl,"SEP(land)",day(-30));const sea=rating(ppl,"SEP(sea)",day(60));
  for(let index=0;index<12;index+=1)flight({date:day(-5-index)});
  const state=await recency.getRecencyStateForUser(PILOT),by=(id:string)=>state.evaluations.find(item=>item.id===id);
  assert.equal(by("fcl740a-sep")?.badge,"EXPIRED");
  assert.equal(by("fcl060-sep-day")?.badge,"RATING EXPIRED");
  assert.equal(by("fcl060-sep-sea-day")?.status,"attention");
  assert.match(by("fcl060-sep-sea-day")!.summary,/land or sea/i);
  assert.notEqual(by("fcl740a-sep-sea")?.status,"current");
  // With only one SEP rating held there is nothing to distinguish.
  psql(`UPDATE pilot_qualifications SET active=FALSE WHERE id=${sea}`);
  psql(`UPDATE pilot_qualifications SET valid_until='${day(60)}' WHERE qualification_type ILIKE 'SEP(land)'`);
  assert.equal((await evaluation("fcl060-sep-day"))?.status,"current");
});

test("flights stored with role FI count like INSTRUCTOR in the PIC time and the movements",{skip:!enabled},async()=>{
  rating(licence("PPL(A)"),"SEP(land)",day(60));
  for(let index=0;index<12;index+=1)flight({date:day(-5-index),role:index%2?"FI":"INSTRUCTOR"});
  const value=(item:Evaluation|undefined,id:string)=>item?.requirements.find(requirement=>requirement.id===id)?.current;
  const revalidation=await evaluation("fcl740a-sep");
  assert.deepEqual([value(revalidation,"flight-time"),value(revalidation,"pic-time"),value(revalidation,"landings")],[12,12,36]);
  psql("BEGIN;ALTER TABLE flights DISABLE TRIGGER USER;DELETE FROM flights WHERE role='INSTRUCTOR';ALTER TABLE flights ENABLE TRIGGER USER;COMMIT;");
  assert.equal((await evaluation("fcl060-sep-day"))?.status,"current");
});

test("a helicopter passenger item follows the type rating saved for that helicopter",{skip:!enabled},async()=>{
  const {getHelicopterRecencyStateForUser}=await importServerModule<{getHelicopterRecencyStateForUser:(id:number)=>Promise<{passengerEvaluations:Evaluation[]}|null>}>("lib/helicopter-recency-service.ts");
  const passenger=async()=>(await getHelicopterRecencyStateForUser(PILOT))?.passengerEvaluations.map(item=>[item.status,item.badge]);
  const ppl=licence("PPL(H)");
  flight({aircraft_class:"HELICOPTER",regulatory_category:"HELICOPTER",aircraft_make:"ROBINSON",aircraft_model:"R-44 Raven",aircraft_type:"R44"});
  const missing=(await getHelicopterRecencyStateForUser(PILOT))!.passengerEvaluations[0];
  assert.deepEqual([missing.status,missing.badge],["attention","LIMITED DATA"]);
  assert.match(missing.summary,/^No saved type rating matches R-44 Raven\. Add it in Records/);
  const r44=rating(ppl,"R44",day(100));
  const [valid]=(await getHelicopterRecencyStateForUser(PILOT))!.passengerEvaluations;
  assert.equal(valid.status,"current");
  psql(`UPDATE pilot_qualifications SET valid_until='${day(-1)}' WHERE id=${r44}`);
  assert.deepEqual(await passenger(),[["not-current","RATING EXPIRED"]]);
  // The aircraft profile's ICAO code is enough when the model has its own name.
  psql(`DELETE FROM pilot_qualifications;INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,icao_type,aircraft_class,regulatory_category,evidence,active) VALUES(${PILOT},'OK-HYO','Yo-Yo','AERO ELI','Yo-Yo','R22','HELICOPTER','HELICOPTER','EASA',1)`);
  try{
    rating(ppl,"R22",day(100));
    flight({registration:"OK-HYO",aircraft_class:"HELICOPTER",regulatory_category:"HELICOPTER",aircraft_make:"AERO ELI",aircraft_model:"Yo-Yo"});
    const states=Object.fromEntries((await getHelicopterRecencyStateForUser(PILOT))!.passengerEvaluations.map(item=>[item.title.includes("Yo-Yo")?"yoyo":"r44",item.status]));
    assert.deepEqual(states,{yoyo:"current",r44:"attention"});
  }finally{psql("DELETE FROM aircraft WHERE registration='OK-HYO'")}
});

test("the TMG extension of an SPL does not answer for the aeroplane TMG rating",{skip:!enabled},async()=>{
  const spl=licence("SPL");rating(spl,"TMG");
  flight({aircraft_class:"TMG"});
  const only=await recency.getRecencyStateForUser(PILOT);
  assert.deepEqual(only.evaluations,[],"SPL passengers stay under SFCL.160");
  assert.equal(recency.recencySnapshotFromState(only).status,"not-evaluated");
  psql("UPDATE pilot_qualifications SET validity_mode='date',valid_until=NULL");
  assert.deepEqual((await recency.getRecencyStateForUser(PILOT)).evaluations,[],"an undated extension asks for no aeroplane rating date");
  psql("UPDATE pilot_qualifications SET validity_mode='unlimited'");
  rating(licence("PPL(A)"),"TMG",day(-1));
  assert.equal((await evaluation("fcl060-tmg-day"))?.badge,"RATING EXPIRED");
});

test("night items need a night privilege, movements need full evidence, aircraft training is no rating",{skip:!enabled},async()=>{
  const ppl=licence("PPL(A)");rating(ppl,"SEP(land)",day(60));
  const old=flight({movement_evidence_recorded:false,takeoffs_day:0,approaches_day:0,certified_at:"2020-01-01T00:00:00Z"});
  assert.equal(await evaluation("fcl060-sep-night"),undefined);
  assert.notEqual((await evaluation("fcl060-sep-day"))?.status,"current",`landings alone are not enough (flight ${old})`);
  const training=rating(ppl,"NIGHT(A)");psql(`UPDATE pilot_qualifications SET record_kind='aircraft_training' WHERE id=${training}`);
  assert.equal(await evaluation("fcl060-sep-night"),undefined,"aircraft training is evidence, not a privilege");
  psql(`UPDATE pilot_qualifications SET record_kind='rating' WHERE id=${training}`);
  assert.notEqual(await evaluation("fcl060-sep-night"),undefined);
});

test("a signed SFCL.160 training flight saved in the logbook reaches the SPL recency",{skip:!enabled},async()=>{
  const spl=await importServerModule<{getSplRecencyStateForUser:(id:number)=>Promise<{evaluations:Evaluation[]}|null>}>("lib/spl-recency-service.ts");
  rating(licence("SPL"),"Sailplane");
  const glider={aircraft_class:"GLIDER",regulatory_category:"SAILPLANE",launch_method:"WINCH",launches:8,off_block:"10:00",takeoff:"10:00",landing:"13:00",on_block:"13:00"};
  for(const offset of[-10,-20])flight({...glider,date:day(offset),role:"DUAL",instructor:"Browser Friend",task:"SFCL.160 training flight",purpose_code:"SPL_SFCL160_TRAINING"},true);
  const sailplane=(await spl.getSplRecencyStateForUser(PILOT))?.evaluations.find(item=>item.id==="spl-sailplane-sfcl160");
  assert.equal(sailplane?.requirements.find(item=>item.id==="training-flights")?.current,2);
  assert.equal(sailplane?.status,"current");
});

test("a removed certified flight is reported as removed when only the recency refresh fails",{skip:!enabled},async()=>{
  const id=flight();
  const {voidCertifiedFlight}=await importServerModule<{voidCertifiedFlight:(id:number,state:object,form:FormData)=>Promise<{error?:string}>}>("app/(protected)/flights/certification-actions.ts");
  psql(`CREATE FUNCTION settings_down() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'settings unavailable'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER settings_down BEFORE UPDATE ON user_settings FOR EACH ROW EXECUTE FUNCTION settings_down();`);
  const log=console.error;console.error=()=>{};
  try{
    actAs(PILOT);
    const form=new FormData();form.set("reason","Duplicate of another entry");
    const result=await actionResult(voidCertifiedFlight(id,{},form));
    assert.equal(psql(`SELECT COUNT(*) FROM flights WHERE id=${id}`),"0","the flight was removed");
    assert.equal(result.error,undefined);
    assert.match(String(result.redirectTo),/^\/flights\?voided=1&audit=\d+&recency=later$/);
  }finally{console.error=log;psql("DROP TRIGGER settings_down ON user_settings;DROP FUNCTION settings_down()")}
});

test("the reminder run reaches pilots beyond the first 500, longest-waiting first, and stops in time",{skip:!enabled},async()=>{
  type Refresh=(userId:number)=>Promise<{state:unknown;snapshot:unknown}>;
  const {runRecencyRefresh}=await importServerModule<{runRecencyRefresh:(options:{now?:()=>number;refresh?:Refresh})=>Promise<{users:number;processed:number;failed:number;remaining:number}>}>("lib/recency-schedule.ts");
  psql(`INSERT INTO users(id,email,display_name) SELECT n,'recency-'||n||'@example.test','Synthetic pilot' FROM generate_series(20001,20600) n;
    INSERT INTO user_settings(user_id,preferences_json) SELECT n,jsonb_build_object('recency_snapshot',jsonb_build_object('generatedAt',(NOW()-(n-20000)*INTERVAL '1 minute')::text)) FROM generate_series(20001,20600) n
      ON CONFLICT(user_id) DO UPDATE SET preferences_json=EXCLUDED.preferences_json;`);
  try{
    const quiet={evaluations:[],deadlineItems:[],monitorDeadlines:false,notificationDays:0,today:day(0)},log=console.error;
    const seen:number[]=[];
    console.error=()=>{};
    try{
      const all=await runRecencyRefresh({refresh:async id=>{seen.push(id);if(id===20300)throw new Error("broken account");return{state:quiet,snapshot:{}}}});
      assert.deepEqual([all.users,all.processed,all.failed,all.remaining],[602,601,1,0]);
      assert.equal(new Set(seen).size,602,"every pilot exactly once");
      // PILOT has no snapshot at all; the highest numbers have waited longest.
      assert.ok(seen.indexOf(PILOT)<4);assert.ok(seen.indexOf(20600)<10);
      let clock=0;const late:number[]=[];
      const cut=await runRecencyRefresh({now:()=>clock,refresh:async id=>{late.push(id);clock+=60_000;return{state:quiet,snapshot:{}}}});
      assert.deepEqual([late.length,cut.processed,cut.remaining],[4,4,598]);
    }finally{console.error=log}
  }finally{psql("DELETE FROM user_settings WHERE user_id BETWEEN 20001 AND 20600;DELETE FROM users WHERE id BETWEEN 20001 AND 20600")}
});

test("a pilot whose refresh always fails or hangs delays nobody else, night after night",{skip:!enabled},async()=>{
  type Refresh=(userId:number)=>Promise<{state:unknown;snapshot:unknown}>;
  const {runRecencyRefresh,recencyOrder}=await importServerModule<{recencyOrder:(waiting:number[],day:number)=>number[];runRecencyRefresh:(options:{now?:()=>number;pilotLimitMs?:number;refresh?:Refresh})=>Promise<{processed:number;failed:number;remaining:number}>}>("lib/recency-schedule.ts");
  // The second queue starts somewhere else each day, and every pilot comes exactly once.
  const waiting=Array.from({length:10},(_,index)=>index+1);
  assert.deepEqual(recencyOrder(waiting,0),waiting);
  assert.deepEqual(recencyOrder(waiting,1),[1,10,2,3,4,5,6,7,8,9]);
  const orders=Array.from({length:10},(_,date)=>recencyOrder(waiting,date));
  for(const order of orders)assert.deepEqual([...order].sort((a,b)=>a-b),waiting);
  assert.deepEqual([...new Set(orders.map(order=>order[1]))].sort((a,b)=>a-b),waiting.slice(1),"within ten days every place comes up second");
  assert.deepEqual(recencyOrder([],5),[]);

  psql(`INSERT INTO users(id,email,display_name) SELECT n,'night-'||n||'@example.test','Synthetic pilot' FROM generate_series(21001,21004) n;
    INSERT INTO user_settings(user_id,preferences_json) SELECT n,'{}'::jsonb FROM generate_series(21001,21004) n ON CONFLICT(user_id) DO UPDATE SET preferences_json='{}'::jsonb`);
  const quiet={evaluations:[],deadlineItems:[],monitorDeadlines:false,notificationDays:0,today:day(0)},log=console.error,start=Date.now();
  console.error=()=>{};
  try{
    for(const broken of ["fails","hangs"])for(let night=1;night<=4;night+=1){
      const now=start+night*86_400_000,done:number[]=[];
      const run=await runRecencyRefresh({now:()=>now,pilotLimitMs:40,refresh:id=>{
        if(id===PILOT)return broken==="hangs"?new Promise(()=>{}):Promise.reject(new Error("broken account"));
        done.push(id);
        psql(`UPDATE user_settings SET preferences_json=jsonb_set(preferences_json,'{recency_snapshot}','{"generatedAt":"${new Date(now).toISOString()}"}') WHERE user_id=${id}`);
        return Promise.resolve({state:quiet,snapshot:{}});
      }});
      assert.deepEqual([done.sort((a,b)=>a-b),run.failed,run.remaining],[[FRIEND,21001,21002,21003,21004],1,0],`${broken}, night ${night}`);
    }
  }finally{console.error=log;psql("DELETE FROM user_settings WHERE user_id BETWEEN 21001 AND 21004;DELETE FROM users WHERE id BETWEEN 21001 AND 21004")}
});

test("the reminder cron writes only its own key, even when a pilot saves while it runs",{skip:!enabled},async()=>{
  // Last test in the file: from here on, modules load with the request stand-ins.
  useRequestStubs();requestFrom("203.0.113.9");
  process.env.CRON_SECRET="test-only-cron-secret-0123456789";
  psql(`UPDATE user_settings SET preferences_json='{"default_evidence":"ULL"}'::jsonb`);
  // FRIEND saves a new rule at the moment the cron has just finished PILOT.
  psql(`CREATE FUNCTION friend_saves() RETURNS trigger AS $$ BEGIN
      IF NEW.user_id=${PILOT} THEN UPDATE user_settings SET preferences_json='{"default_evidence":"EASA","recency_notification_days":14}'::jsonb WHERE user_id=${FRIEND}; END IF;
      RETURN NULL; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER friend_saves AFTER UPDATE ON user_settings FOR EACH ROW EXECUTE FUNCTION friend_saves();`);
  try{
    const {GET}=await importServerModule<{GET:(request:Request)=>Promise<Response>}>("app/api/cron/recency/route.ts");
    const response=await GET(new Request("http://localhost/api/cron/recency",{headers:{authorization:`Bearer ${process.env.CRON_SECRET}`}}));
    assert.equal(response.status,200);
    assert.equal((await response.json()).processed,2);
  }finally{psql("DROP TRIGGER friend_saves ON user_settings;DROP FUNCTION friend_saves()")}
  const saved=(id:number)=>JSON.parse(psql(`SELECT preferences_json FROM user_settings WHERE user_id=${id}`));
  assert.equal(saved(PILOT).default_evidence,"ULL");
  assert.deepEqual([saved(FRIEND).default_evidence,saved(FRIEND).recency_notification_days],["EASA",14]);
  assert.equal(saved(FRIEND).recency_snapshot.status,"not-evaluated");
});
