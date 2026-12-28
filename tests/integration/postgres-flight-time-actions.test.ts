import assert from "node:assert/strict";
import { spawn,spawnSync } from "node:child_process";
import { once } from "node:events";
import { before,test } from "node:test";
import { flightCertificationHash,verifyFlightCertification } from "../../lib/certification-integrity.ts";
import { ULL_BLOCK_REQUIRED } from "../../lib/easa-logbook.ts";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { correctOpenedNow,editOpenedNow,sessionOpenedNow } from "./opened-record.ts";

// Behavioural tests of every server action that can change a flight or FSTD time. They run the
// real actions on the production-like schema: a stored time is what the pilot typed or reviewed,
// and the stored function time always belongs to the stored flight times.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,OTHER=9002;

type State={error?:string;success?:string;redirectTo?:string};
type Action=(state:State,form:FormData)=>Promise<State>;
type FlightAction=(id:number,state:State,form:FormData)=>Promise<State>;
let flights:{createFlight:Action;updateFlight:FlightAction;importKmlFlight:Action;attachKmlTrack:FlightAction;applyGpsTimes:FlightAction};
let fstd:{createFstdSession:Action;updateFstdSession:Action};
let startCorrection:(id:number,form:FormData)=>Promise<void>;
let certify:(userId:number,flightId:number)=>Promise<{status:string;issues?:Array<{code:string;message:string}>}>;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const count=(statement:string)=>Number(psql(`SELECT COUNT(*) FROM ${statement}`));
const row=(id:number)=>JSON.parse(psql(`SELECT row_to_json(f)::text FROM flights f WHERE id=${id}`)) as Record<string,unknown>;
const TIME_COLUMNS=["off_block","takeoff","landing","on_block","pic_minutes","copilot_minutes","dual_minutes","instructor_minutes","night_minutes","ifr_minutes"];
const times=(id:number)=>{const stored=row(id);return Object.fromEntries(TIME_COLUMNS.map(name=>[name,stored[name]]))};
const run=(action:Promise<State|undefined>)=>actionResult(action.then(state=>state??{}));

let next=9600;
function draft(columns:Record<string,string|number>={}){
  // Each draft has its own destination: the same route and start time twice would be the same flight.
  const id=++next,arrival=`LK${String.fromCharCode(65+Math.floor((id-9600)/26),65+(id-9600)%26)}`;
  const all:Record<string,string|number>={date:"2026-10-20",evidence:"EASA",registration:"OK-E2E",aircraft_type:"B23",aircraft_make:"BRM Aero",aircraft_model:"Bristell B23",
    aircraft_class:"SEP",regulatory_category:"AEROPLANE",operation_type:"SP",engine_type:"SE",departure:"LKLT",arrival,off_block:"10:00",takeoff:"10:05",
    landing:"11:24",on_block:"11:29",role:"PIC",pic_minutes:89,starts:1,landings_day:1,commander:"Browser Smoke Pilot",task:"Local flight",...columns};
  const values=Object.values(all).map(v=>typeof v==="number"?String(v):`'${v.replaceAll("'","''")}'`);
  psql(`INSERT INTO flights(id,user_id,${Object.keys(all).join(",")}) VALUES(${id},${PILOT},${values.join(",")})`);
  return id;
}
const ULL={evidence:"ULL",registration:"OK-ULL1",aircraft_type:"UL",aircraft_make:"",aircraft_model:"",aircraft_class:"ULL",regulatory_category:"ULL"};
const NO_TIMES={off_block:"",takeoff:"",landing:"",on_block:"",pic_minutes:0};

/** A 10-second GPS log: stationary, airborne between the two UTC times, stationary again. */
function trackFile(takeoff:string,landing:string){
  const at=(time:string)=>Date.parse(`2026-10-20T${time}:00Z`),start=at(takeoff),end=at(landing),points:string[]=[];
  let lat=50;
  for(let time=start-120_000;time<=end+120_000;time+=10_000){
    const airborne=time>=start&&time<end;
    points.push(`<trkpt lat="${lat.toFixed(6)}" lon="14.0"><ele>${airborne?700:250}</ele><time>${new Date(time).toISOString()}</time></trkpt>`);
    if(airborne)lat+=0.0045; // about 180 km/h
  }
  return new File([`<gpx version="1.1"><trk><trkseg>${points.join("")}</trkseg></trk></gpx>`],"track.gpx",{type:"application/gpx+xml"});
}
function upload(file:File,replace=false){const form=new FormData();form.set("kml",file);if(replace)form.set("replace","on");return form}
/** The pilot also ticked "Fill blank fields from this track". */
function fillFrom(file:File,replace=false){const form=upload(file,replace);form.set("fillBlank","yes");return form}

/** What the ordinary edit form submits for a stored flight. */
function editForm(id:number){
  const stored=row(id),form=new FormData(),hm=(value:unknown)=>`${Math.floor(Number(value)/60)}:${String(Number(value)%60).padStart(2,"0")}`;
  const map={date:"date",registration:"registration",aircraftType:"aircraft_type",evidence:"evidence",aircraftClass:"aircraft_class",regulatoryCategory:"regulatory_category",role:"role",operationType:"operation_type",engineType:"engine_type",
    departure:"departure",arrival:"arrival",offBlock:"off_block",takeoff:"takeoff",landing:"landing",onBlock:"on_block",landingsDay:"landings_day",landingsNight:"landings_night",commander:"commander",instructor:"instructor",task:"task"};
  for(const [name,column] of Object.entries(map))form.set(name,String(stored[column]??""));
  form.set("nightTime",hm(stored.night_minutes));form.set("ifrTime",hm(stored.ifr_minutes));
  form.set("billingBasis","");form.set("billingShare","1");form.set("intent","draft");
  return form;
}
/** The stored minutes must be what saving the same flight through the form gives. */
async function matchesNormalSave(id:number){
  const after=times(id);
  const saved=await run(flights.updateFlight(id,{},editForm(id)));
  assert.equal(saved.error,undefined,saved.error);
  assert.deepEqual(after,times(id));
}

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
  flights=await importServerModule<typeof flights>("app/(protected)/flights/actions.ts");
  flights={...flights,updateFlight:editOpenedNow(flights.updateFlight)};
  fstd=await importServerModule<typeof fstd>("app/(protected)/fstd/actions.ts");
  fstd={...fstd,updateFstdSession:sessionOpenedNow(fstd.updateFstdSession)};
  const {certifyStoredFlight}=await importServerModule<{certifyStoredFlight:(userId:number,flightId:number,rowXmin:undefined,pilotFlying:"no")=>ReturnType<typeof certify>}>("lib/flight-certification.ts");
  // These tests are about times. The pilot has answered that they were not the pilot flying.
  certify=(userId,flightId)=>certifyStoredFlight(userId,flightId,undefined,"no");
  ({startCertifiedCorrection:startCorrection}=await importServerModule<{startCertifiedCorrection:typeof startCorrection}>("app/(protected)/flights/certification-actions.ts"));
  startCorrection=correctOpenedNow(startCorrection);
  actAs(PILOT);
});

test("a mistyped night time is not saved by the new or edit form",{skip:!enabled},async()=>{
  const id=draft(),stored=row(id),total=count("flights");
  for(const value of ["1,5","130","1.30","1:75"]){
    const form=editForm(id);form.set("nightTime",value);form.set("departure","LKTB");
    const created=await run(flights.createFlight({},form));
    assert.match(created.error??"",/^Night time/,`create ${value}`);
    const updated=await run(flights.updateFlight(id,{},form));
    assert.match(updated.error??"",/^Night time/,`update ${value}`);
  }
  assert.equal(count("flights"),total);
  assert.deepEqual(row(id),stored);
  const form=editForm(id);form.set("nightTime","1:05");
  assert.equal((await run(flights.updateFlight(id,{},form))).error,undefined);
  assert.equal(row(id).night_minutes,65);
});

test("GPS import and manual entry share the strict duration rule",{skip:!enabled},async()=>{
  const importForm=(night:string)=>{
    const form=upload(trackFile("12:05","12:55"));
    for(const [name,value] of Object.entries({registration:"OK-E2E",aircraftType:"B23",evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",role:"PIC",operationType:"SP",engineType:"SE",billingBasis:"",billingShare:"1",
      partCount:"1",part_0_roleCrew_mode:"INHERIT",splitIndices:"",gpsWarningReviewed:"yes",part_0_date:"2026-10-20",part_0_offBlock:"12:00",part_0_takeoff:"12:05",part_0_landing:"12:55",part_0_onBlock:"13:00",part_0_blockTimesConfirmed:"yes",part_0_departure:"LKLT",part_0_arrival:"LKPR",
      part_0_starts:"1",part_0_landingsDay:"1",part_0_landingsNight:"0",part_0_nightTime:night,part_0_ifrTime:""}))form.set(name,value);
    return form;
  };
  const total=count("flights");
  for(const value of ["130","1,5","1:75"])assert.match((await run(flights.importKmlFlight({},importForm(value)))).error??"",/^Flight 1: Night time/);
  assert.match((await run(flights.importKmlFlight({},importForm("1:01")))).error??"",/^Flight 1: Night time.*BLOCK/);
  const tooMany=importForm("");tooMany.set("part_0_starts","100");tooMany.set("part_0_landingsDay","99");
  assert.match((await run(flights.importKmlFlight({},tooMany))).error??"",/Flight 1/,"a total of 100 is not cut to 99");
  const longNote=importForm("");longNote.set("part_0_note","n".repeat(2001));
  assert.match((await run(flights.importKmlFlight({},longNote))).error??"",/^Flight 1: Notes/);
  assert.equal(count("flights"),total);
  const saved=await run(flights.importKmlFlight({},importForm("0:20")));
  const id=Number(/\/flights\/(\d+)/.exec(saved.redirectTo??"")?.[1]);
  assert.ok(id,JSON.stringify(saved));
  assert.equal(row(id).night_minutes,20);
  assert.equal(row(id).pic_minutes,60);
});

test("an invalid FSTD session time is reported and not stored",{skip:!enabled},async()=>{
  const form=(totalTime:string)=>{const data=new FormData();for(const [name,value] of Object.entries({sessionDate:"2026-10-20",deviceType:"FNPT II",qualificationNumber:"Q1",instruction:"IR training",remarks:"",totalTime}))data.set(name,value);return data};
  const total=count("fstd_sessions");
  for(const value of ["130","1.5","1,5","1:75","-1:30"])assert.match((await run(fstd.createFstdSession({},form(value)))).error??"",/session time/i,value);
  assert.match((await run(fstd.createFstdSession({},form("")))).error??"",/session time/i);
  assert.equal(count("fstd_sessions"),total);
  assert.equal((await run(fstd.createFstdSession({},form("1:30")))).error,undefined);
  const id=Number(psql("SELECT MAX(id) FROM fstd_sessions"));
  assert.equal(psql(`SELECT total_minutes FROM fstd_sessions WHERE id=${id}`),"90");
  const edit=form("200");edit.set("id",String(id));
  assert.match((await run(fstd.updateFstdSession({},edit))).error??"",/session time/i);
  assert.equal(psql(`SELECT total_minutes FROM fstd_sessions WHERE id=${id}`),"90");
  edit.set("totalTime","2:00");
  assert.equal((await run(fstd.updateFstdSession({},edit))).error,undefined);
  assert.equal(psql(`SELECT total_minutes FROM fstd_sessions WHERE id=${id}`),"120");
});

test("a session time the pilot did not type is never stored, however the FSTD action is called",{skip:!enabled},async()=>{
  // The action once took only the form. Calling it either way keeps this about the stored minutes, not the signature.
  const legacy=fstd.createFstdSession as unknown as (form:FormData)=>Promise<State|undefined>;
  const create=(form:FormData)=>run(fstd.createFstdSession.length===1?legacy(form):fstd.createFstdSession({},form));
  for(const totalTime of ["1.5","130","1:75","1.30"]){
    const form=new FormData(),deviceType=`Lenient ${totalTime}`;
    for(const [name,value] of Object.entries({sessionDate:"2026-10-20",deviceType,qualificationNumber:"Q1",instruction:"IR training",remarks:"",totalTime}))form.set(name,value);
    await create(form);
    assert.equal(psql(`SELECT total_minutes FROM fstd_sessions WHERE device_type='${deviceType}'`),"",`${totalTime} must not be stored as any number of minutes`);
  }
});

test("applying GPS times re-allocates function time exactly like a normal save",{skip:!enabled},async()=>{
  for(const [columns,expected] of [
    [{},{pic_minutes:29}],
    [{role:"DUAL",instructor:"Test Instructor",pic_minutes:0,dual_minutes:89},{pic_minutes:0,dual_minutes:29}],
    [{role:"INSTRUCTOR",instructor_minutes:89},{pic_minutes:29,instructor_minutes:29}],
    [{...ULL},{pic_minutes:29}],
  ] as Array<[Record<string,string|number>,Record<string,number>]>){
    const id=draft(columns);
    assert.equal((await run(flights.attachKmlTrack(id,{},upload(trackFile("10:05","10:24"))))).error,undefined);
    assert.equal(row(id).on_block,"11:29","attaching a track keeps times that are already recorded");
    assert.equal(row(id).pic_minutes,columns.pic_minutes??89);
    const applied=await run(flights.applyGpsTimes(id,{},new FormData()));
    assert.equal(applied.error,undefined,applied.error);
    const stored=times(id);
    assert.deepEqual([stored.off_block,stored.takeoff,stored.landing,stored.on_block],["10:00","10:05","10:24","10:29"]);
    for(const [name,value] of Object.entries(expected))assert.equal(stored[name],value,`${JSON.stringify(columns)} ${name}`);
    await matchesNormalSave(id);
  }
});

test("GPS times that no longer cover the stored night or IFR time are refused with a reason",{skip:!enabled},async()=>{
  for(const [column,label] of [["night_minutes","Night time"],["ifr_minutes","IFR time"]]){
    const id=draft({[column]:80});
    await run(flights.attachKmlTrack(id,{},upload(trackFile("10:05","10:24"))));
    const before=row(id),result=await run(flights.applyGpsTimes(id,{},new FormData()));
    assert.match(result.error??"",new RegExp(`${label}.*BLOCK.*Logbook data`));
    assert.deepEqual(row(id),before);
  }
});

test("a track that fills blank times also allocates function time, and is refused as a whole when it cannot fit",{skip:!enabled},async()=>{
  const id=draft({...ULL,...NO_TIMES});
  const attached=await run(flights.attachKmlTrack(id,{},fillFrom(trackFile("10:05","11:15"))));
  assert.equal(attached.error,undefined,attached.error);
  assert.deepEqual([row(id).off_block,row(id).on_block,row(id).pic_minutes],["10:00","11:20",80]);
  await matchesNormalSave(id);
  assert.equal((await certify(PILOT,id)).status,"certified");

  const partly=draft({off_block:"",on_block:"",takeoff:"10:06",landing:"",pic_minutes:0});
  assert.equal((await run(flights.attachKmlTrack(partly,{},fillFrom(trackFile("10:05","11:15"),true)))).error,undefined);
  assert.deepEqual([row(partly).off_block,row(partly).takeoff,row(partly).landing,row(partly).pic_minutes],["10:00","10:06","11:15",80]);

  // Night time that does not fit, and a typed time from another part of the day.
  for(const columns of [{...NO_TIMES,night_minutes:200},{...NO_TIMES,off_block:"04:00"}]){
    const blocked=draft(columns),before=row(blocked);
    const result=await run(flights.attachKmlTrack(blocked,{},fillFrom(trackFile("10:05","11:15"))));
    assert.match(result.error??"",/Logbook data/);
    assert.deepEqual(row(blocked),before);
    assert.equal(count(`flight_tracks WHERE flight_id=${blocked}`),0,"nothing is saved");
  }
});

test("a flight edited while GPS times are being saved keeps the edit and nothing else is written",{skip:!enabled,timeout:60_000},async t=>{
  /** Holds an uncommitted edit of the flight while the action reads the old row and then waits to write. */
  const duringEdit=async(id:number,action:()=>Promise<State>)=>{
    const editor=spawn("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{stdio:["pipe","pipe","inherit"]}),closed=once(editor,"close");
    editor.stdin.end(`BEGIN;UPDATE flights SET role='DUAL',instructor='Edited meanwhile' WHERE id=${id};SELECT 'holding';SELECT pg_sleep(3);COMMIT;`);
    await once(editor.stdout,"data");
    const result=await action();
    assert.deepEqual(await closed,[0,null]);
    return result;
  };
  const applied=draft();
  await run(flights.attachKmlTrack(applied,{},upload(trackFile("10:05","10:24"))));
  assert.match((await duringEdit(applied,()=>run(flights.applyGpsTimes(applied,{},new FormData())))).error??"",/changed/);
  assert.deepEqual([row(applied).role,row(applied).on_block,row(applied).pic_minutes],["DUAL","11:29",89]);

  const attached=draft(NO_TIMES),logged:unknown[][]=[];
  t.mock.method(console,"error",(...line:unknown[])=>{logged.push(line)});
  assert.match((await duringEdit(attached,()=>run(flights.attachKmlTrack(attached,{},fillFrom(trackFile("10:05","10:24")))))).error??"",/^The flight changed while the track was being saved\. Reopen the flight and try again\.$/);
  assert.deepEqual(logged,[],"an edited flight is an expected outcome, not a transaction failure");
  assert.deepEqual([row(attached).role,row(attached).on_block,row(attached).pic_minutes],["DUAL","",0]);
  assert.equal(count(`flight_tracks WHERE flight_id=${attached}`),0);
});

test("a track upload that already read the flight waits for a deletion and leaves no orphan track",{skip:!enabled,timeout:60_000},async()=>{
  // The upload reads the parent without a lock, so it gets past that read while the deletion is still
  // uncommitted. Only the FOR UPDATE at the start of its transaction stops it. The deleting session
  // itself records that the upload was waiting on exactly that statement.
  const id=draft();
  const deleter=spawn("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{stdio:["pipe","pipe","inherit"]}),closed=once(deleter,"close");
  let output="";deleter.stdout.setEncoding("utf8").on("data",(chunk:string)=>{output+=chunk});
  deleter.stdin.end(`BEGIN;DELETE FROM flights WHERE id=${id};SELECT 'holding';SELECT pg_sleep(3);
    SELECT 'waiting:'||COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%SELECT f.id FROM flights f WHERE f.id=${id}%FOR UPDATE%';COMMIT;`);
  await once(deleter.stdout,"data");
  const result=await run(flights.attachKmlTrack(id,{},upload(trackFile("10:05","10:24"))));
  assert.deepEqual(await closed,[0,null]);
  assert.match(output,/waiting:1/);
  assert.match(result.error??"",/^The flight changed while the track was being saved/);
  assert.equal(count(`flight_tracks WHERE flight_id=${id}`),0);
});

test("a stored role that is no longer supported is named as the problem",{skip:!enabled},async()=>{
  const id=draft({...NO_TIMES,role:"INSTRUKTOR"}),before=row(id);
  const result=await run(flights.attachKmlTrack(id,{},fillFrom(trackFile("10:05","11:15"))));
  assert.match(result.error??"",/role “INSTRUKTOR”.*needs correcting.*Logbook data/);
  assert.doesNotMatch(result.error??"",/times/i);
  assert.deepEqual(row(id),before);
});

test("GPS actions stay scoped to the owner and leave locked flights alone",{skip:!enabled},async()=>{
  const id=draft();
  await run(flights.attachKmlTrack(id,{},upload(trackFile("10:05","10:24"))));
  const stored=row(id);
  actAs(OTHER);
  try{assert.ok((await run(flights.applyGpsTimes(id,{},new FormData()))).error);assert.ok((await run(flights.attachKmlTrack(id,{},upload(trackFile("10:05","10:24"))))).error)}finally{actAs(PILOT)}
  assert.deepEqual(row(id),stored);
  psql(`UPDATE flights SET locked_at=NOW(),locked_by_user_id=${PILOT} WHERE id=${id}`);
  const locked=row(id);
  assert.match((await run(flights.applyGpsTimes(id,{},new FormData()))).error??"",/unlock/i);
  assert.deepEqual(row(id),locked);
});

test("a ULL flight whose function time does not match its flight time cannot be certified",{skip:!enabled},async()=>{
  const id=draft({...ULL,off_block:"10:00",on_block:"11:20",landing:"11:15",pic_minutes:0});
  const blocked=await certify(PILOT,id);
  assert.equal(blocked.status,"blocked");
  assert.deepEqual(blocked.issues?.map(issue=>issue.code),["function_time_allocation"]);
  assert.match(blocked.issues?.[0].message??"",/PIC.*1:20/);
  assert.equal(row(id).certified_at,null);
  assert.equal(row(id).locked_at,null);
  // Saving the flight through the form repairs the allocation; no EASA-only field is demanded.
  assert.equal((await run(flights.updateFlight(id,{},editForm(id)))).error,undefined);
  assert.equal((await certify(PILOT,id)).status,"certified");
});

test("a ULL flight without block time can be drafted but certifies only once Off-block and On-block are entered",{skip:!enabled},async()=>{
  for(const times of [{off_block:"",on_block:"",landing:"11:15"},{off_block:"",takeoff:"",landing:"",on_block:""}] as Array<Record<string,string>>){
    const id=draft({...ULL,...times,pic_minutes:0});
    assert.equal((await run(flights.updateFlight(id,{},editForm(id)))).error,undefined,"the draft itself can be saved");
    assert.equal(row(id).pic_minutes,0,"AIR is never credited for ULL");
    const blocked=await certify(PILOT,id);
    assert.equal(blocked.status,"blocked");
    assert.deepEqual(blocked.issues?.map(issue=>issue.message),[ULL_BLOCK_REQUIRED]);
    assert.equal(row(id).certified_at,null);
    const form=editForm(id);form.set("offBlock","10:00");form.set("onBlock","11:20");
    assert.equal((await run(flights.updateFlight(id,{},form))).error,undefined);
    assert.equal((await certify(PILOT,id)).status,"certified");
    assert.equal(row(id).pic_minutes,80);
  }
});

test("correcting an old certified ULL flight without BLOCK keeps the original and needs both block times",{skip:!enabled},async()=>{
  // Sealed before the ULL gate existed.
  const id=draft({...ULL,off_block:"",on_block:"",landing:"11:15",pic_minutes:0});
  const hash=flightCertificationHash({...row(id),certification_version:8},PILOT,8);
  psql(`UPDATE flights SET certified_at=NOW(),certified_by_user_id=${PILOT},certification_hash='${hash}',certification_version=8,locked_at=NOW(),locked_by_user_id=${PILOT} WHERE id=${id}`);
  const sealed=row(id);
  assert.equal(verifyFlightCertification(sealed,PILOT).status,"verified");
  assert.deepEqual(await certify(PILOT,id),{status:"already-certified",flightId:id});

  const reason=new FormData();reason.set("reason","Wrong landing count");
  await startCorrection(id,reason);
  const archived=JSON.parse(psql(`SELECT snapshot_data::text FROM flight_certified_revisions WHERE flight_id=${id} AND revision_number=1`));
  assert.equal(archived.certification_hash,hash,"the certified original stays in the history");
  assert.equal(row(id).record_revision,2);
  assert.equal(row(id).certified_at,null);
  assert.deepEqual((await certify(PILOT,id)).issues?.map(issue=>issue.message),[ULL_BLOCK_REQUIRED]);

  const form=editForm(id);form.set("offBlock","10:00");form.set("onBlock","11:20");
  assert.equal((await run(flights.updateFlight(id,{},form))).error,undefined);
  assert.equal((await certify(PILOT,id)).status,"certified");
});
