import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";
import { before,beforeEach,test } from "node:test";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { correctOpenedNow,editOpenedNow } from "./opened-record.ts";
import { flightFingerprint } from "../../lib/flight-dedup.ts";
import { portableBackupDigest } from "../../lib/portable-backup.ts";
import { renderPage } from "./render-page.ts";

// One flight identity in every path that refuses duplicates: entry, GPS import, accepting a shared
// flight and Trash restore (backup restore uses the same key, see tests/flight-dedup.test.ts).
// Gliders are logged with take-off and landing only, so the take-off time must tell flights apart.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,OTHER=9002;
// Each test has its own day, because accepted flights keep immutable provenance and cannot be removed.
let DAY="2026-07-01",days=0;
type State={error?:string;success?:string;redirectTo?:string};
let flights:{createFlight:(state:State,form:FormData)=>Promise<State>;importKmlFlight:(state:State,form:FormData)=>Promise<State>;updateFlight:(id:number,state:State,form:FormData)=>Promise<State>;applyGpsTimes:(id:number,state:State,form:FormData)=>Promise<State>;attachKmlTrack:(id:number,state:State,form:FormData)=>Promise<State>};
let certification:{startCertifiedCorrection:(id:number,form:FormData)=>Promise<void>};
let backups:{restorePortableBackup:(state:object,form:FormData)=>Promise<{error?:string;preview?:{add:Record<string,number>;skip:Record<string,number>}}>};
let health:(userId:number)=>Promise<{quality:Record<string,unknown>;issues:Array<Record<string,unknown>>}>;
let lookup:(request:Request)=>Promise<Response>;
let sharing:{inviteCrewMember:(id:number,form:FormData)=>Promise<void>;acceptSharedFlight:(id:number)=>Promise<void>;signOnlyInstructorParticipation:(id:number,form:FormData)=>Promise<void>};
let trash:{moveFlightToTrash:(userId:number,id:number)=>Promise<boolean>;restoreDeletedFlightRecord:(userId:number,id:number)=>Promise<{flightId?:number;error?:string}>};
let overlaps:(userId:number,flight:Record<string,unknown>)=>Promise<{overlapping:Array<{id:number}>;untimed:Array<{id:number}>}>;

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
  flights={...flights,updateFlight:editOpenedNow(flights.updateFlight)};
  sharing=await importServerModule<typeof sharing>("app/(protected)/flights/shared-actions.ts");
  trash=await importServerModule<typeof trash>("lib/flight-trash.ts");
  certification=await importServerModule<typeof certification>("app/(protected)/flights/certification-actions.ts");
  certification={...certification,startCertifiedCorrection:correctOpenedNow(certification.startCertifiedCorrection)};
  backups=await importServerModule<typeof backups>("app/(protected)/export/actions.ts");
  ({getDatabaseData:health}=await importServerModule<{getDatabaseData:typeof health}>("lib/data/database.ts"));
  ({getFlightOverlaps:overlaps}=await importServerModule<{getFlightOverlaps:typeof overlaps}>("lib/data/flight-overlaps.ts"));
  registerHooks({resolve:(specifier,context,next)=>next(specifier==="next/server"?"next/server.js":specifier,context)});
  ({GET:lookup}=await importServerModule<{GET:typeof lookup}>("app/api/flights/overlaps/route.ts"));
});
const nextDay=()=>{DAY=new Date(Date.UTC(2026,5,1+2*days++)).toISOString().slice(0,10)};
beforeEach(()=>{
  if(!enabled)return;
  actAs(PILOT);
  nextDay();
});

test("a second glider flight of the day is saved and an exact repeat is refused",{skip:!enabled},async()=>{
  await create(glider("10:00","10:20"));
  await create(glider("11:30","11:55"));
  assert.equal(count(),2);
  assert.match((await run(flights.createFlight({},glider("11:30","11:55")))).error??"",/already in your logbook/);
  // Without any time nothing tells two records apart, so the second one is still refused.
  await create(glider("",""));
  assert.match((await run(flights.createFlight({},glider("","")))).error??"",/already in your logbook/);
  assert.equal(count(),3);
});

test("with block times the identity is unchanged",{skip:!enabled},async()=>{
  await create(glider("10:05","10:20",{offBlock:"10:00",onBlock:"10:25"}));
  assert.match((await run(flights.createFlight({},glider("10:07","10:20",{offBlock:"10:00",onBlock:"10:25"})))).error??"",/already in your logbook/);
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
  for(const takeoff of ["10:00","11:30"])assert.match((await run(flights.importKmlFlight({},importForm(takeoff,takeoff.replace(/..$/,"45"))))).error??"",/already in your logbook/,takeoff);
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
  const at=(takeoff:string,landing:string,values:Record<string,unknown>={})=>overlaps(PILOT,{date:DAY,registration:" ok-1234",offBlock:"",takeoff,landing,onBlock:"",...values}).then(found=>found.overlapping.map(row=>row.id));
  assert.deepEqual(await at("10:25","10:28"),[first,second]);
  assert.deepEqual(await at("10:20","10:45",{id:second}),[first],"a flight never overlaps itself");
  assert.deepEqual(await at("10:45","11:00"),[]);
  assert.deepEqual(await at("10:25","10:28",{registration:"OK-E2E"}),[]);
  assert.deepEqual(await overlaps(OTHER,{date:DAY,registration:"OK-1234",offBlock:"",takeoff:"10:25",landing:"10:28",onBlock:""}),{overlapping:[],untimed:[]},"another pilot's flights stay private");
  const night=await create(glider("23:40","00:20",{date:"2026-08-05"}));
  assert.deepEqual(await at("00:10","00:30",{date:"2026-08-06"}),[night]);
});

test("a flight of the same day without any time is pointed out, never blocked",{skip:!enabled},async()=>{
  const untimed=await create(glider("","")),timed=await create(glider("10:00","10:30"));
  const found=async(values:Record<string,unknown>)=>{const {overlapping,untimed}=await overlaps(PILOT,{date:DAY,registration:"OK-1234",offBlock:"",takeoff:"",landing:"",onBlock:"",...values});return[overlapping,untimed].map(rows=>rows.map(row=>row.id))};
  assert.deepEqual(await found({id:timed,takeoff:"10:00",landing:"10:30"}),[[],[untimed]]);
  assert.deepEqual(await found({takeoff:"12:00"}),[[],[untimed]],"a start alone is enough");
  assert.deepEqual(await found({}),[[],[]]);
  const page=await renderPage("app/(protected)/flights/[id]/page.tsx",{},{id:String(timed)}),warning=page.slice(page.indexOf('data-flight-overlap'));
  assert.match(warning,/^data-flight-overlap="">.{0,40}A flight in this aircraft on this date has no times recorded/);
  assert.ok(warning.includes(`href="/flights/${untimed}"`));
});

test("the overlap lookup accepts any spelling of the registration and refuses malformed input",{skip:!enabled},async()=>{
  const id=await create(glider("10:00","10:30"));
  const ask=(values:Record<string,string>)=>lookup(new Request(`https://fly-tally.com/api/flights/overlaps?${new URLSearchParams({registration:"OK-1234",date:DAY,takeoff:"10:10",landing:"10:20",...values})}`));
  for(const registration of ["OK-1234","OK1234","ok 1234"]){
    const response=await ask({registration});
    assert.equal(response.status,200);
    assert.deepEqual((await response.json() as {overlapping:Array<{id:number}>}).overlapping.map(row=>row.id),[id],registration);
  }
  const nul=String.fromCharCode(0);
  for(const values of [{date:"2024-02-31"},{date:"2024-13-01"},{date:""},{registration:`OK${nul}1234`},{registration:""},{takeoff:"25:00"},{landing:`10:20${nul}`},{id:"x"},{id:"-1"}] as Array<Record<string,string>>)assert.equal((await ask(values)).status,400,JSON.stringify(values));
});

test("an old backup of recorded glider flights previews them as present",{skip:!enabled},async()=>{
  const ids=[await create(glider("10:00","10:20",{intent:"certify"})),await create(glider("11:30","11:55",{intent:"certify"}))];
  psql(`INSERT INTO flight_tracks(user_id,flight_id,file_name,point_count,distance_km,coordinates_json) VALUES(${PILOT},${ids[1]},'second.gpx',2,1,'[]')`);
  const rows=(table:string,where:string)=>JSON.parse(psql(`SELECT COALESCE(json_agg(t),'[]')::text FROM ${table} t WHERE ${where}`)) as unknown[];
  const arrays:Record<string,unknown[]>={flights:rows("flights",`id IN (${ids})`),aircraft:[],rates:[],airports:[],expiries:[],settings:[],flight_tracks:rows("flight_tracks",`flight_id=${ids[1]}`),track_points:[],audit_log:[]};
  const payload={format:"pilot-logbook-portable",version:5,exported_at:"2026-08-22T12:00:00.000Z",profile:{},counts:Object.fromEntries(Object.entries(arrays).map(([key,value])=>[key,value.length])),...arrays};
  const file=JSON.stringify({...payload,integrity:{algorithm:"SHA-256",payload_sha256:await portableBackupDigest(JSON.stringify(payload))}});
  const form=fields({intent:"preview"});form.set("backup",new File([file],"backup.json",{type:"application/json"}));
  const {preview,error}=await backups.restorePortableBackup({},form);
  assert.ok(preview,error);
  assert.deepEqual([preview.add.flights,preview.skip.flights,preview.add.flight_tracks,preview.skip.flight_tracks],[0,2,0,1]);
});

test("data health counts and lists the pairs that entry refuses",{skip:!enabled},async()=>{
  const full=await create(glider("10:05","10:20",{offBlock:"10:00",onBlock:"10:25"})),before=Number((await health(PILOT)).quality.duplicate_flights);
  assert.match((await run(flights.createFlight({},glider("","",{offBlock:"10:00",onBlock:"10:25"})))).error??"",/already in your logbook/);
  const second=Number(psql(`INSERT INTO flights(user_id,date,registration,evidence,off_block,on_block,departure,arrival,role) SELECT user_id,date,registration,evidence,off_block,on_block,departure,arrival,role FROM flights WHERE id=${full} RETURNING id`));
  await create(glider("15:00","15:20"));await create(glider("16:00","16:20"));
  const after=await health(PILOT),listed=after.issues.filter(issue=>issue.code==="exact_duplicate").map(issue=>Number(issue.id));
  assert.equal(Number(after.quality.duplicate_flights),before+1);
  assert.ok(listed.includes(second)&&!listed.includes(full));
});

const DUPLICATE=/already exists/;
test("a flight cannot be edited into another one",{skip:!enabled},async()=>{
  await create(glider("10:00","10:20"));
  const second=await create(glider("11:30","11:55")),stored=()=>psql(`SELECT takeoff||' '||note FROM flights WHERE id=${second}`);
  const edit=(id:number,takeoff:string,landing:string,values:Record<string,string>={})=>run(flights.updateFlight(id,{},glider(takeoff,landing,values)));
  assert.match((await edit(second,"10:00","10:20")).error??"",DUPLICATE);
  assert.equal(stored(),"11:30");
  assert.ok((await edit(second,"11:30","11:50",{note:"kept"})).success,"the same identity stays editable");
  assert.equal(stored(),"11:30 kept");
  assert.ok((await edit(second,"12:00","12:20")).success);
  // A correction of a certified flight follows the same rule.
  const certified=await create(glider("14:00","14:20",{intent:"certify"}));
  await actionResult(certification.startCertifiedCorrection(certified,fields({reason:"Wrong take-off time entered"})).then(()=>({})));
  assert.equal(psql(`SELECT certified_at IS NULL FROM flights WHERE id=${certified}`),"t");
  assert.match((await edit(certified,"10:00","10:20")).error??"",DUPLICATE);
  assert.ok((await edit(certified,"14:05","14:20")).success);
  // Two old duplicates can still be corrected.
  const twin=Number(psql(`INSERT INTO flights(user_id,date,registration,aircraft_type,evidence,aircraft_class,regulatory_category,takeoff,landing,departure,arrival,role) SELECT user_id,date,registration,aircraft_type,evidence,aircraft_class,regulatory_category,takeoff,landing,departure,arrival,role FROM flights WHERE id=${second} RETURNING id`));
  assert.ok((await edit(twin,"12:00","12:20",{note:"twin"})).success);
});

test("GPS times cannot turn a flight into another one",{skip:!enabled},async()=>{
  const track=await create(glider("","")),form=new FormData();
  form.set("kml",trackFile("16:00"));form.set("fillBlank","yes");
  const saved=await run(flights.attachKmlTrack(track,{},form));
  assert.ok(saved.success,JSON.stringify(saved));
  const [off,takeoff]=psql(`SELECT off_block||','||takeoff FROM flights WHERE id=${track}`).split(",");
  psql(`UPDATE flights SET off_block='08:00',on_block='08:30' WHERE id=${track}`);
  await create(glider(takeoff,"16:20",{offBlock:off,onBlock:"16:30"}));
  assert.match((await run(flights.applyGpsTimes(track,{},new FormData()))).error??"",DUPLICATE);
  assert.equal(psql(`SELECT off_block FROM flights WHERE id=${track}`),"08:00");
  const blank=await create(glider("",""));
  const again=new FormData();again.set("kml",trackFile("16:00"));again.set("fillBlank","yes");
  assert.match((await run(flights.attachKmlTrack(blank,{},again))).error??"",DUPLICATE);
  assert.equal(psql(`SELECT COUNT(*) FROM flight_tracks WHERE flight_id=${blank}`),"0");
});

const detail=(id:number)=>renderPage("app/(protected)/flights/[id]/page.tsx",{},{id:String(id)});
const invite=(id:number,to:number,role:string)=>actionResult(sharing.inviteCrewMember(id,fields({participant_id:String(to),participant_role:role})).then(()=>({})));
const invitations=(id:number)=>Number(psql(`SELECT COUNT(*) FROM flight_participations WHERE source_flight_id=${id} AND status='pending'`));
test("the page offers a PIC invitation exactly when the action sends it",{skip:!enabled},async()=>{
  const shared=await create(glider("10:00","10:20",{intent:"certify"}));
  await invite(shared,OTHER,"OBSERVER");
  // The other pilot's own later flight in the same glider is not the shared one.
  actAs(OTHER);
  const own=await create(glider("15:00","15:20",{intent:"certify"}));
  assert.match(await detail(own),/<option>PIC<\/option>/);
  assert.equal((await invite(own,PILOT,"PIC")).redirectTo,undefined);
  assert.equal(invitations(own),1);
  // The same flight entered by the invited pilot counts as shared: no offer, and the action says why.
  const same=await create(glider("10:00","10:20",{intent:"certify"})),page=await detail(same);
  assert.doesNotMatch(page,/<option>PIC<\/option>/);
  assert.match(page,/PIC re-sharing is unavailable/);
  assert.equal((await invite(same,PILOT,"PIC")).redirectTo,`/flights/${same}?invite=blocked`);
  assert.equal(invitations(same),0);
  assert.match(await renderPage("app/(protected)/flights/[id]/page.tsx",{invite:"blocked"},{id:String(same)}),/role="alert">The invitation was not sent/);
});

test("a flight with an unknown role cannot be shared as PIC",{skip:!enabled},async()=>{
  const columns="date,registration,aircraft_type,evidence,aircraft_class,regulatory_category,landing,departure,arrival,certified_at,certified_by_user_id,certification_hash,certification_version,record_revision,locked_at";
  const id=await create(glider("10:00","10:20",{intent:"certify"})),copy=(takeoff:string,role:string)=>Number(psql(`INSERT INTO flights(user_id,takeoff,role,${columns}) SELECT user_id,'${takeoff}','${role}',${columns} FROM flights WHERE id=${id} RETURNING id`));
  const unknown=copy("09:00","CAPTAIN"),known=copy("09:10","PIC");
  assert.equal((await invite(unknown,OTHER,"PIC")).redirectTo,`/flights/${unknown}?invite=blocked`);
  assert.equal(invitations(unknown),0);
  await invite(known,OTHER,"PIC");
  assert.equal(invitations(known),1);
});

test("an instructor's signature reaches the printed page",{skip:!enabled},async()=>{
  const id=await create(glider("10:00","10:20",{role:"DUAL",instructor:"Browser Friend",commander:"Browser Friend",intent:"certify"}));
  assert.notEqual(psql(`SELECT COALESCE(certified_at::text,'') FROM flights WHERE id=${id}`),"");
  const print=()=>renderPage("app/(protected)/print/page.tsx",{from:DAY,to:DAY});
  assert.doesNotMatch(await print(),/FI SIGNED/);
  psql("UPDATE pilot_connections SET relationship=CASE WHEN requester_user_id=9001 THEN 'recipient_instructor' ELSE 'requester_instructor' END,requester_label=CASE WHEN requester_user_id=9001 THEN 'instructor' ELSE 'student' END,recipient_label=CASE WHEN requester_user_id=9001 THEN 'student' ELSE 'instructor' END WHERE id=7001");
  await invite(id,OTHER,"INSTRUCTOR");
  const invitation=Number(psql(`SELECT id FROM flight_participations WHERE source_flight_id=${id}`)),signer=psql(`SELECT display_name FROM users WHERE id=${OTHER}`);
  actAs(OTHER);
  await actionResult(sharing.signOnlyInstructorParticipation(invitation,new FormData()).then(()=>({})));
  actAs(PILOT);
  assert.ok((await print()).includes(`data-print-marker="">FI SIGNED: ${signer}<`));
});
