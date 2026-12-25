import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before,beforeEach,test } from "node:test";
import { flightCertificationHash } from "../../lib/certification-integrity.ts";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";

// The real server actions on the production-like schema: who is named as PIC, whether the pilot
// answered "were you the pilot flying?", aircraft of class OTHER, and adding an aircraft.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,OTHER=9002,OWN="Browser Smoke Pilot";

type State={error?:string;success?:string;saved?:boolean;redirectTo?:string};
type Saved={ok:boolean;message:string;registration?:string};
let flights:{createFlight:(state:State,form:FormData)=>Promise<State>;updateFlight:(id:number,state:State,form:FormData)=>Promise<State>;importKmlFlight:(state:State,form:FormData)=>Promise<State>};
let certification:{certifyFlight:(id:number,form:FormData)=>Promise<void>;startCertifiedCorrection:(id:number,form:FormData)=>Promise<void>};
let addAircraft:(form:FormData)=>Promise<Saved>;
let entryDefaults:(userId:number)=>Promise<Record<string,unknown>>;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const count=(source:string)=>Number(psql(`SELECT COUNT(*) FROM ${source}`));
const row=(id:number)=>JSON.parse(psql(`SELECT row_to_json(f)::text FROM flights f WHERE id=${id}`)) as Record<string,unknown>;
const aircraft=()=>JSON.parse(psql(`SELECT COALESCE(json_agg(a ORDER BY a.id),'[]')::text FROM aircraft a`)) as Array<Record<string,unknown>>;
const rates=()=>psql("SELECT COALESCE(json_agg(r ORDER BY r.id),'[]')::text FROM rates r");
const run=(action:Promise<State|undefined>)=>actionResult(action.then(state=>state??{}));
const fields=(values:Record<string,string>)=>{const form=new FormData();for(const [name,value] of Object.entries(values))form.set(name,value);return form};
const savedId=(state:State)=>Number(/\/flights\/(\d+)/.exec(state.redirectTo??"")?.[1]??psql("SELECT MAX(id) FROM flights"));

let hour=0;
/** What the flight form submits. Each call is a different flight, so duplicate detection stays out of the way. */
function flightForm(values:Record<string,string>={}){
  const date=`2026-10-${String(1+Math.floor(hour/20)).padStart(2,"0")}`,at=(minute:string)=>`${String(hour%20).padStart(2,"0")}:${minute}`;hour+=1;
  return fields({date,registration:"OK-E2E",aircraftType:"Bristell B23",evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",role:"PIC",operationType:"SP",engineType:"SE",departure:"LKLT",arrival:"LKPR",
    offBlock:at("00"),takeoff:at("05"),landing:at("50"),onBlock:at("55"),landingsDay:"1",landingsNight:"0",takeoffsDay:"1",takeoffsNight:"0",approachesDay:"1",approachesNight:"0",commander:"",instructor:"",task:"Local flight",
    nightTime:"0:00",ifrTime:"0:00",billingBasis:"",billingShare:"1",intent:"draft",...values});
}
const ULL={registration:"OK-ULL1",aircraftType:"UL",evidence:"ULL",aircraftClass:"ULL",regulatoryCategory:"ULL"};
const COPILOT={role:"CO-PILOT",operationType:"MP"};
const confirm=()=>fields({confirm:"certify"});

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
  // The stored type of the fixture aircraft is what a flight form submits.
  psql("UPDATE aircraft SET aircraft_type='Bristell B23' WHERE registration='OK-E2E'");
  flights=await importServerModule<typeof flights>("app/(protected)/flights/actions.ts");
  certification=await importServerModule<typeof certification>("app/(protected)/flights/certification-actions.ts");
  ({saveAircraftWithResult:addAircraft}=await importServerModule<{saveAircraftWithResult:typeof addAircraft}>("app/(protected)/database/actions.ts"));
  ({getManualEntryDefaults:entryDefaults}=await importServerModule<{getManualEntryDefaults:typeof entryDefaults}>("lib/data/flights.ts"));
});
beforeEach(()=>{if(enabled)actAs(PILOT)});

test("a new flight names the pilot as commander only for roles in which the pilot is PIC",{skip:!enabled},async()=>{
  try{
    for(const [role,commander] of [["PIC",OWN],["SOLO",OWN],["INSTRUCTOR",OWN],["CO-PILOT",""],["DUAL",""],["PICUS",""],["SAFETY PILOT",""]]){
      psql(`UPDATE user_settings SET default_role='${role}' WHERE user_id=${PILOT}`);
      const defaults=await entryDefaults(PILOT);
      assert.deepEqual([defaults.role,defaults.commander],[role,commander]);
    }
  }finally{psql(`UPDATE user_settings SET default_role='PIC' WHERE user_id=${PILOT}`)}
});

test("a co-pilot flight naming the pilot as PIC stays a draft until the real PIC is entered",{skip:!enabled},async()=>{
  for(const commander of [OWN,"browser  smoke PILOT"]){
    const form=flightForm({...COPILOT,commander,movementEvidenceRecorded:"no",intent:"certify"});
    await run(flights.createFlight({},form));
    const id=Number(psql("SELECT MAX(id) FROM flights"));
    assert.equal(row(id).commander,commander,"the draft keeps what was typed");
    assert.equal(row(id).certified_at,null,commander);
    form.set("commander","Eva Mala");
    const corrected=await run(flights.updateFlight(id,{},form));
    assert.match(corrected.redirectTo??"",/certified=1/,JSON.stringify(corrected));
    assert.ok(row(id).certified_at);
  }
});

test("Save & certify without a pilot-flying answer is refused and writes nothing",{skip:!enabled},async()=>{
  for(const aircraftFields of [{},ULL]){
    const total=count("flights"),refused=await run(flights.createFlight({},flightForm({...aircraftFields,intent:"certify"})));
    assert.match(refused.error??"",/pilot flying/i);
    assert.equal(count("flights"),total);
    for(const [answer,stored,takeoffs] of [["yes",true,1],["no",false,0]] as Array<[string,boolean,number]>){
      const saved=await run(flights.createFlight({},flightForm({...aircraftFields,movementEvidenceRecorded:answer,intent:"certify"}))),id=savedId(saved);
      assert.ok(row(id).certified_at,`${answer}: ${JSON.stringify(saved)}`);
      assert.deepEqual([row(id).movement_evidence_recorded,row(id).takeoffs_day],[stored,takeoffs]);
    }
  }
  const total=count("flights");
  assert.match((await run(flights.createFlight({},flightForm({movementEvidenceRecorded:"maybe"})))).error??"",/Yes or No/);
  assert.equal(count("flights"),total);
});

test("a draft saved without an answer cannot be certified later without one",{skip:!enabled},async()=>{
  for(const answer of ["yes","no"]){
    const form=flightForm(),id=savedId(await run(flights.createFlight({},form)));
    assert.equal(row(id).movement_evidence_recorded,false,"the draft is saved");
    await certification.certifyFlight(id,confirm());
    assert.equal(row(id).certified_at,null,"the flight page cannot certify it");
    const before=row(id);
    form.set("intent","certify");form.set("arrival","LKTB");
    assert.match((await run(flights.updateFlight(id,{},form))).error??"",/pilot flying/i);
    assert.deepEqual(row(id),before);
    form.set("movementEvidenceRecorded",answer);
    assert.match((await run(flights.updateFlight(id,{},form))).redirectTo??"",/certified=1/);
    assert.equal(row(id).movement_evidence_recorded,answer==="yes");
  }
});

test("a stored Yes is an answer, and the flight page certifies the draft",{skip:!enabled},async()=>{
  const id=savedId(await run(flights.createFlight({},flightForm({movementEvidenceRecorded:"yes"}))));
  await certification.certifyFlight(id,confirm());
  assert.ok(row(id).certified_at);
});

test("a flight without PF evidence rules is certified without the question",{skip:!enabled},async()=>{
  psql(`INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,default_price_per_hour,active) VALUES(${PILOT},'OK-1234','L-13','LET','L-13','GLIDER','SAILPLANE','EASA','PIC','',0,1)`);
  const saved=await run(flights.createFlight({},flightForm({registration:"OK-1234",aircraftType:"L-13",aircraftClass:"GLIDER",regulatoryCategory:"SAILPLANE",launchMethod:"WINCH",launches:"1",intent:"certify"})));
  assert.ok(row(savedId(saved)).certified_at,JSON.stringify(saved));
});

/** A 10-second GPS log: stationary, airborne for 40 minutes, stationary again. */
function trackFile(day:string){
  const start=Date.parse(`${day}T12:05:00Z`),end=start+40*60_000,points:string[]=[];let lat=50;
  for(let time=start-120_000;time<=end+120_000;time+=10_000){
    const airborne=time>=start&&time<end;
    points.push(`<trkpt lat="${lat.toFixed(6)}" lon="14.0"><ele>${airborne?700:250}</ele><time>${new Date(time).toISOString()}</time></trkpt>`);
    if(airborne)lat+=0.0045;
  }
  return new File([`<gpx version="1.1"><trk><trkseg>${points.join("")}</trkseg></trk></gpx>`],"track.gpx",{type:"application/gpx+xml"});
}
test("GPS import follows the same pilot-flying rule",{skip:!enabled},async()=>{
  const importForm=(day:string,values:Record<string,string>)=>{
    const form=fields({registration:"OK-E2E",aircraftType:"Bristell B23",evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",role:"PIC",operationType:"SP",engineType:"SE",billingBasis:"",billingShare:"1",
      partCount:"1",part_0_roleCrew_mode:"INHERIT",splitIndices:"",gpsWarningReviewed:"yes",part_0_date:day,part_0_offBlock:"12:00",part_0_takeoff:"12:05",part_0_landing:"12:45",part_0_onBlock:"12:50",part_0_departure:"LKLT",part_0_arrival:"LKPR",
      part_0_starts:"1",part_0_landingsDay:"1",part_0_landingsNight:"0",part_0_takeoffsDay:"1",part_0_takeoffsNight:"0",part_0_approachesDay:"1",part_0_approachesNight:"0",part_0_nightTime:"",part_0_ifrTime:"",...values});
    form.set("kml",trackFile(day));return form;
  };
  const total=count("flights");
  assert.match((await run(flights.importKmlFlight({},importForm("2026-09-01",{intent:"certify"})))).error??"",/pilot flying/i);
  assert.match((await run(flights.importKmlFlight({},importForm("2026-09-01",{part_0_movementEvidenceRecorded:"maybe"})))).error??"",/Yes or No/);
  assert.equal(count("flights"),total);
  const draft=savedId(await run(flights.importKmlFlight({},importForm("2026-09-02",{}))));
  assert.equal(row(draft).movement_evidence_recorded,false);
  await certification.certifyFlight(draft,confirm());
  assert.equal(row(draft).certified_at,null);
  for(const [day,answer] of [["2026-09-03","no"],["2026-09-04","yes"]]){
    const saved=await run(flights.importKmlFlight({},importForm(day,{part_0_movementEvidenceRecorded:answer,intent:"certify"}))),id=savedId(saved);
    assert.ok(row(id).certified_at,`${answer}: ${JSON.stringify(saved)}`);
    assert.deepEqual([row(id).movement_evidence_recorded,row(id).takeoffs_day],[answer==="yes",answer==="yes"?1:0]);
  }
});

test("an aircraft of class OTHER never becomes an aeroplane, and stored flights with it stay as they are",{skip:!enabled},async()=>{
  const values={registration:"OK-ODD",aircraft_make:"Custom",aircraft_model:"Gyro",evidence:"EASA",aircraft_class:"OTHER",regulatory_category:"AEROPLANE",billing_basis:"",billing_share:"1"};
  assert.equal((await addAircraft(fields(values))).ok,true);
  assert.equal(psql("SELECT regulatory_category FROM aircraft WHERE registration='OK-ODD'"),"OTHER");
  // An aircraft and a flight stored before this rule.
  psql("UPDATE aircraft SET regulatory_category='AEROPLANE' WHERE registration='OK-ODD'");
  const odd={registration:"OK-ODD",aircraftType:"Gyro",aircraftClass:"OTHER"},total=count("flights");
  for(const category of ["AEROPLANE","OTHER"]){
    const refused=await run(flights.createFlight({},flightForm({...odd,regulatoryCategory:category})));
    assert.match(refused.error??"",/category that FlyTally supports/,category);
  }
  assert.equal(count("flights"),total);
  const insert=(minute:string)=>Number(psql(`INSERT INTO flights(user_id,date,evidence,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,operation_type,engine_type,departure,arrival,off_block,on_block,role,pic_minutes,starts,landings_day,commander,task,movement_evidence_recorded,takeoffs_day,approaches_day)
    VALUES(${PILOT},'2026-08-01','EASA','OK-ODD','Gyro','Custom','Gyro','OTHER','AEROPLANE','SP','SE','LKLT','LKPR','10:${minute}','11:${minute}','PIC',60,1,1,'${OWN}','Local',true,1,1) RETURNING id`));
  const edit=(id:number,values:Record<string,string>={})=>{const stored=row(id);return flightForm({...odd,regulatoryCategory:"AEROPLANE",date:String(stored.date),offBlock:String(stored.off_block),onBlock:String(stored.on_block),takeoff:"",landing:"",commander:OWN,movementEvidenceRecorded:"yes",...values})};

  const draft=insert("00");
  assert.equal((await run(flights.updateFlight(draft,{},edit(draft,{arrival:"LKTB"})))).error,undefined);
  assert.deepEqual([row(draft).arrival,row(draft).aircraft_class,row(draft).regulatory_category],["LKTB","OTHER","AEROPLANE"],"still editable, context untouched");
  await certification.certifyFlight(draft,confirm());
  assert.equal(row(draft).certified_at,null);

  // A flight certified before this rule stays sealed, and its correction can be certified again.
  const sealed=insert("30"),hash=flightCertificationHash({...row(sealed),certification_version:8},PILOT,8);
  psql(`UPDATE flights SET certified_at=NOW(),certified_by_user_id=${PILOT},certification_hash='${hash}',certification_version=8,locked_at=NOW(),locked_by_user_id=${PILOT} WHERE id=${sealed}`);
  await certification.startCertifiedCorrection(sealed,fields({reason:"Wrong arrival"}));
  assert.match((await run(flights.updateFlight(sealed,{},edit(sealed,{arrival:"LKTB",intent:"certify"})))).redirectTo??"",/certified=1/);
  assert.deepEqual([row(sealed).aircraft_class,row(sealed).regulatory_category],["OTHER","AEROPLANE"]);
});

const NEW_AIRCRAFT={registration:"OK-NEW",aircraft_make:"Tecnam",aircraft_model:"P2008",evidence:"EASA",aircraft_class:"SEP",regulatory_category:"AEROPLANE",default_operation_type:"SP",default_engine_type:"SE",billing_basis:"",billing_share:"1"};
test("adding an aircraft that is already listed changes nothing",{skip:!enabled},async()=>{
  assert.deepEqual(await addAircraft(fields({...NEW_AIRCRAFT,registration:" ok-new "})),{ok:true,message:"Aircraft added.",registration:"OK-NEW"});
  assert.equal(psql("SELECT aircraft_class||'/'||default_operation_type||'/'||default_engine_type FROM aircraft WHERE registration='OK-NEW'"),"SEP/SP/SE");
  const listed=aircraft(),pricing=rates();
  for(const registration of ["OK-NEW","ok-new"," OK NEW ","OKNEW"]){
    const refused=await addAircraft(fields({...NEW_AIRCRAFT,registration,aircraft_make:"Overwritten",aircraft_class:"MEP",initial_price_per_hour:"100",initial_currency:"EUR",initial_valid_from:"2026-10-01"}));
    assert.equal(refused.ok,false,registration);
    assert.match(refused.message,/OK-NEW is already in your aircraft list.*[Ee]dit it there/);
  }
  assert.deepEqual(aircraft(),listed);
  assert.equal(rates(),pricing);
  psql("UPDATE aircraft SET active=0 WHERE registration='OK-NEW'");
  assert.match((await addAircraft(fields(NEW_AIRCRAFT))).message,/deactivated/);
  assert.equal(psql("SELECT active FROM aircraft WHERE registration='OK-NEW'"),"0");
  // Another pilot's list is separate, and the edit form still saves.
  actAs(OTHER);assert.equal((await addAircraft(fields(NEW_AIRCRAFT))).ok,true);actAs(PILOT);
  const id=psql(`SELECT id FROM aircraft WHERE registration='OK-NEW' AND user_id=${PILOT}`);
  assert.equal((await addAircraft(fields({...NEW_AIRCRAFT,id,aircraft_variant:"JC"}))).ok,true);
  assert.equal(psql(`SELECT aircraft_variant FROM aircraft WHERE id=${id}`),"JC");
});

test("two simultaneous adds of one registration store one aircraft and one rate",{skip:!enabled},async()=>{
  const add=(make:string,price:string)=>addAircraft(fields({...NEW_AIRCRAFT,registration:"OK-RACE",aircraft_make:make,initial_price_per_hour:price,initial_currency:"EUR",initial_valid_from:"2026-10-01"}));
  const results=await Promise.all([add("First","100"),add("Second","200")]);
  assert.deepEqual(results.map(item=>item.ok).sort(),[false,true]);
  const winner=results[0].ok?"First|100":"Second|200";
  assert.equal(psql("SELECT a.aircraft_make||'|'||r.price_per_hour FROM aircraft a JOIN rates r USING(user_id,registration) WHERE a.registration='OK-RACE'"),winner);
});

test("a rate needs its currency and a valid date, and is optional",{skip:!enabled},async()=>{
  const add=(values:Record<string,string>)=>addAircraft(fields({...NEW_AIRCRAFT,registration:"OK-RATE",...values})),listed=aircraft(),pricing=rates();
  assert.match((await add({initial_price_per_hour:"100",initial_valid_from:"2026-10-01"})).message,/currency/);
  for(const date of ["","2026-13-01"])assert.match((await add({initial_price_per_hour:"100",initial_currency:"EUR",initial_valid_from:date})).message,/effective date/);
  assert.deepEqual(aircraft(),listed);
  assert.equal(rates(),pricing);
  assert.equal((await add({initial_price_per_hour:"100.50",initial_currency:"EUR",initial_valid_from:"2026-10-01"})).ok,true);
  assert.equal(psql("SELECT valid_from||'|'||currency_code||'|'||currency_minor_units||'|'||price_per_hour_decimal FROM rates WHERE registration='OK-RATE'"),"2026-10-01|EUR|2|100.50");
  assert.equal((await addAircraft(fields({...NEW_AIRCRAFT,registration:"OK-FREE",initial_currency:""}))).ok,true);
  assert.equal(count("rates WHERE registration='OK-FREE'"),0);
});
