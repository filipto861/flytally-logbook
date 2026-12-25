import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before,beforeEach,test } from "node:test";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { flightFingerprint } from "../../lib/flight-dedup.ts";

// One flight identity in every path that refuses duplicates: entry, GPS import, accepting a shared
// flight and Trash restore (backup restore uses the same key, see tests/flight-dedup.test.ts).
// Gliders are logged with take-off and landing only, so the take-off time must tell flights apart.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,OTHER=9002;
// Each test has its own day, because accepted flights keep immutable provenance and cannot be removed.
let DAY="2026-07-01",days=0;
type State={error?:string;redirectTo?:string};
let flights:{createFlight:(state:State,form:FormData)=>Promise<State>;importKmlFlight:(state:State,form:FormData)=>Promise<State>};
let sharing:{inviteCrewMember:(id:number,form:FormData)=>Promise<void>;acceptSharedFlight:(id:number)=>Promise<void>};
let trash:{moveFlightToTrash:(userId:number,id:number)=>Promise<boolean>;restoreDeletedFlightRecord:(userId:number,id:number)=>Promise<{flightId?:number;error?:string}>};
let overlaps:(userId:number,flight:Record<string,unknown>)=>Promise<Array<{id:number}>>;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const run=(action:Promise<State|undefined>)=>actionResult(action.then(state=>state??{}));
const fields=(values:Record<string,string>)=>{const form=new FormData();for(const [name,value] of Object.entries(values))form.set(name,value);return form};
const count=(user=PILOT)=>Number(psql(`SELECT COUNT(*) FROM flights WHERE user_id=${user} AND registration='OK-1234' AND date='${DAY}'`));
const newest=()=>Number(psql("SELECT MAX(id) FROM flights"));
const glider=(takeoff:string,landing:string,values:Record<string,string>={})=>fields({date:DAY,registration:"OK-1234",aircraftType:"L-13",evidence:"EASA",aircraftClass:"GLIDER",regulatoryCategory:"SAILPLANE",role:"PIC",departure:"LKLT",arrival:"LKLT",
  offBlock:"",takeoff,landing,onBlock:"",landingsDay:"1",landingsNight:"0",launchMethod:"WINCH",launches:"1",commander:"",instructor:"",task:"",nightTime:"0:00",ifrTime:"0:00",billingBasis:"",billingShare:"1",intent:"draft",...values});
const create=async(form:FormData)=>{const saved=await run(flights.createFlight({},form));assert.ok(saved.redirectTo,JSON.stringify(saved));return newest()};

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
  psql(`UPDATE pilot_connections SET status='accepted' WHERE id=7001;
    INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,default_price_per_hour,active) VALUES
    (${PILOT},'OK-1234','L-13','LET','L-13','GLIDER','SAILPLANE','EASA','PIC','',0,1),(${OTHER},'OK-1234','L-13','LET','L-13','GLIDER','SAILPLANE','EASA','PIC','',0,1)`);
  flights=await importServerModule<typeof flights>("app/(protected)/flights/actions.ts");
  sharing=await importServerModule<typeof sharing>("app/(protected)/flights/shared-actions.ts");
  trash=await importServerModule<typeof trash>("lib/flight-trash.ts");
  const loader=await importServerModule<{getFlightOverlaps:typeof overlaps}>("lib/data/flight-overlaps.ts").catch(()=>null);
  if(loader)overlaps=loader.getFlightOverlaps;
});
const nextDay=()=>{DAY=`2026-07-${String(1+2*days++).padStart(2,"0")}`};
beforeEach(()=>{
  if(!enabled)return;
  actAs(PILOT);
  nextDay();
});

test("a second glider flight of the day is saved and an exact repeat is refused",{skip:!enabled},async()=>{
  await create(glider("10:00","10:20"));
  await create(glider("11:30","11:55"));
  assert.equal(count(),2);
  assert.match((await run(flights.createFlight({},glider("11:30","11:55")))).error??"",/already exists/);
  // Without any time nothing tells two records apart, so the second one is still refused.
  await create(glider("",""));
  assert.match((await run(flights.createFlight({},glider("","")))).error??"",/already exists/);
  assert.equal(count(),3);
});

test("with block times the identity is unchanged",{skip:!enabled},async()=>{
  await create(glider("10:05","10:20",{offBlock:"10:00",onBlock:"10:25"}));
  assert.match((await run(flights.createFlight({},glider("10:07","10:20",{offBlock:"10:00",onBlock:"10:25"})))).error??"",/already exists/);
  await create(glider("10:00","10:20"));
  assert.equal(count(),2,"take-off 10:00 is not off-block 10:00");
});

function trackFile(takeoff:string){
  const start=Date.parse(`${DAY}T${takeoff}:00Z`),end=start+20*60_000,points:string[]=[];let lat=50;
  for(let time=start-120_000;time<=end+120_000;time+=10_000){
    const airborne=time>=start&&time<end;
    points.push(`<trkpt lat="${lat.toFixed(6)}" lon="14.0"><ele>${airborne?700:250}</ele><time>${new Date(time).toISOString()}</time></trkpt>`);
    if(airborne)lat+=0.0045;
  }
  return new File([`<gpx version="1.1"><trk><trkseg>${points.join("")}</trkseg></trk></gpx>`],"track.gpx",{type:"application/gpx+xml"});
}
const importForm=(takeoff:string,landing:string)=>{
  const form=fields({registration:"OK-1234",aircraftType:"L-13",evidence:"EASA",aircraftClass:"GLIDER",regulatoryCategory:"SAILPLANE",role:"PIC",billingBasis:"",billingShare:"1",partCount:"1",part_0_roleCrew_mode:"INHERIT",splitIndices:"",gpsWarningReviewed:"yes",
    part_0_date:DAY,part_0_offBlock:"",part_0_takeoff:takeoff,part_0_landing:landing,part_0_onBlock:"",part_0_departure:"LKLT",part_0_arrival:"LKLT",part_0_starts:"1",part_0_landingsDay:"1",part_0_landingsNight:"0",part_0_launchMethod:"WINCH",part_0_launches:"1",part_0_nightTime:"",part_0_ifrTime:""});
  form.set("kml",trackFile(takeoff));return form;
};
test("GPS import uses the same identity",{skip:!enabled},async()=>{
  await create(glider("10:00","10:20"));
  const second=await run(flights.importKmlFlight({},importForm("11:30","11:50")));
  assert.ok(second.redirectTo,JSON.stringify(second));
  assert.equal(count(),2);
  for(const takeoff of ["10:00","11:30"])assert.match((await run(flights.importKmlFlight({},importForm(takeoff,takeoff.replace(/..$/,"45"))))).error??"",/already exists/,takeoff);
  assert.equal(count(),2);
});

test("accepting a shared flight uses the same identity",{skip:!enabled},async()=>{
  const share=async(takeoff:string,landing:string)=>{
    actAs(PILOT);
    const id=await create(glider(takeoff,landing,{intent:"certify"}));
    assert.notEqual(psql(`SELECT certified_at FROM flights WHERE id=${id}`),"","the shared flight is certified");
    await sharing.inviteCrewMember(id,fields({participant_id:String(OTHER),participant_role:"OBSERVER"}));
    const invitation=Number(psql(`SELECT id FROM flight_participations WHERE source_flight_id=${id} AND status='pending'`));
    actAs(OTHER);
    await actionResult(sharing.acceptSharedFlight(invitation).then(()=>({})));
    return Number(psql(`SELECT COALESCE(participant_flight_id,0) FROM flight_participations WHERE id=${invitation}`));
  };
  actAs(OTHER);
  const own=await create(glider("13:00","13:20"));
  const second=await share("14:00","14:20");
  assert.ok(second&&second!==own,"another flight of the day becomes its own record");
  assert.equal(count(OTHER),2);
  await share("13:00","13:20").catch(()=>0);
  assert.equal(count(OTHER),2,"the flight that is already recorded is not added again");
});

test("Trash restore uses the same identity, with and without a stored currency",{skip:!enabled},async()=>{
  for(const money of ["NULL,price_currency_minor_units=NULL,price_per_hour_decimal=NULL,price_per_hour=0,billing_basis=''","'CZK',price_currency_minor_units=2,price_per_hour_decimal=900,price_per_hour=900,billing_basis='AIR'"]){
    nextDay();
    const first=await create(glider("10:00","10:20"));
    psql(`UPDATE flights SET price_currency_code=${money} WHERE id=${first}`);
    const archived=async(id:number)=>{assert.equal(await trash.moveFlightToTrash(PILOT,id),true);return Number(psql(`SELECT id FROM deleted_flights WHERE user_id=${PILOT} ORDER BY id DESC LIMIT 1`))};
    const archive=await archived(first);
    await create(glider("11:30","11:55"));
    const restored=await trash.restoreDeletedFlightRecord(PILOT,archive);
    assert.ok(restored.flightId,JSON.stringify(restored));
    assert.equal(psql(`SELECT takeoff||' '||COALESCE(price_currency_code,'-') FROM flights WHERE id=${restored.flightId}`),`10:00 ${money.startsWith("NULL")?"-":"CZK"}`);
    // The same flight was entered again meanwhile: the restore is refused and the archive stays.
    const again=await archived(restored.flightId!);
    await create(glider("10:00","10:20"));
    assert.ok((await trash.restoreDeletedFlightRecord(PILOT,again)).error);
    assert.equal(psql(`SELECT COUNT(*) FROM deleted_flights WHERE id=${again}`),"1");
    assert.equal(count(),2);
  }
});

test("the Trash restore lock is the fingerprint the other paths lock",{skip:!enabled},async()=>{
  const {readFileSync}=await import("node:fs"),source=readFileSync(new URL("../../lib/flight-trash.ts",import.meta.url),"utf8");
  const lock=/concat_ws\('\|'[\s\S]*?(?=\s*,\s*0\)\))/.exec(source)?.[0];
  assert.ok(lock,"lock text");
  for(const [off,takeoff] of [["",""],["","10:00"],["09:50","10:00"],["09:50",""]]){
    const data={date:DAY,registration:"ok-1234",off_block:off,takeoff,departure:"lklt",arrival:"LKLT"};
    const text=psql(`SELECT ${lock.replace(/\$\{userId\}/g,String(PILOT))} FROM (SELECT ${PILOT}::bigint user_id,'${JSON.stringify(data)}'::jsonb flight_data) d`);
    assert.equal(text,flightFingerprint(PILOT,{...data,offBlock:off}));
  }
});

test("overlapping flights in the same aircraft are named, never blocked",{skip:!enabled},async()=>{
  const first=await create(glider("10:00","10:30")),second=await create(glider("10:20","10:45"));
  const at=(takeoff:string,landing:string,values:Record<string,unknown>={})=>overlaps(PILOT,{date:DAY,registration:" ok-1234",offBlock:"",takeoff,landing,onBlock:"",...values}).then(rows=>rows.map(row=>row.id));
  assert.deepEqual(await at("10:25","10:28"),[first,second]);
  assert.deepEqual(await at("10:20","10:45",{id:second}),[first],"a flight never overlaps itself");
  assert.deepEqual(await at("10:45","11:00"),[]);
  assert.deepEqual(await at("10:25","10:28",{registration:"OK-E2E"}),[]);
  assert.deepEqual(await overlaps(OTHER,{date:DAY,registration:"OK-1234",offBlock:"",takeoff:"10:25",landing:"10:28",onBlock:""}),[],"another pilot's flights stay private");
  const night=await create(glider("23:40","00:20",{date:"2026-08-05"}));
  assert.deepEqual(await at("00:10","00:30",{date:"2026-08-06"}),[night]);
});
