import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before,test } from "node:test";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { detectGpsFlight } from "../../lib/gps-flight-detection.ts";
import { flightEnvelope,parseTrackFile } from "../../lib/track-processing.ts";
import { certifyOpenedNow,editOpenedNow } from "./opened-record.ts";

// The real GPS import, attach and flight actions on the production-like schema. What a track suggests
// becomes a logbook value only when the pilot confirmed it, and the server checks that by itself.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001;

type State={error?:string;success?:string;redirectTo?:string;trackDateMismatch?:boolean};
type Action=(state:State,form:FormData)=>Promise<State>;
type FlightAction=(id:number,state:State,form:FormData)=>Promise<State>;
let flights:{createFlight:Action;updateFlight:FlightAction;importKmlFlight:Action;attachKmlTrack:FlightAction;applyGpsTimes:FlightAction;redetectFlightAirports:FlightAction;detectTrackAirports:(requests:unknown[])=>Promise<{parts:Array<{airfields:Array<{lat:number;lon:number;elevationM:number|null}>|null}>}>};
let certifyFlight:(id:number,form:FormData)=>Promise<void>;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const count=(statement:string)=>Number(psql(`SELECT COUNT(*) FROM ${statement}`));
const row=(id:number)=>JSON.parse(psql(`SELECT row_to_json(f)::text FROM flights f WHERE id=${id}`)) as Record<string,unknown>;
const run=(action:Promise<State|undefined>)=>actionResult(action.then(state=>state??{}));
const savedId=(state:State)=>{const id=Number(/\/flights\/(\d+)/.exec(state.redirectTo??"")?.[1]);assert.ok(id,JSON.stringify(state));return id};

let next=9800;
function draft(columns:Record<string,string|number>={}){
  const id=++next;
  const all:Record<string,string|number>={date:"2026-10-20",evidence:"EASA",registration:"OK-E2E",aircraft_type:"B23",aircraft_make:"BRM Aero",aircraft_model:"Bristell B23",
    aircraft_class:"SEP",regulatory_category:"AEROPLANE",operation_type:"SP",engine_type:"SE",departure:"",arrival:"",off_block:"",takeoff:"",
    landing:"",on_block:"",role:"PIC",pic_minutes:0,starts:1,landings_day:1,commander:"Browser Smoke Pilot",task:"Local flight",...columns};
  const values=Object.values(all).map(v=>typeof v==="number"?String(v):`'${v.replaceAll("'","''")}'`);
  psql(`INSERT INTO flights(id,user_id,${Object.keys(all).join(",")}) VALUES(${id},${PILOT},${values.join(",")})`);
  return id;
}

type Track={takeoff?:string;landing?:string;date?:string;timed?:boolean;route?:string;after?:number;/** Minutes after the take-off (before the landing) when the log starts (ends). */fromAir?:number;toAir?:number;/** Minutes after the take-off at which the log has a gap of seven minutes, low on both sides. */stopAt?:number;/** Minutes after the take-off that are missing. */lostClimb?:number;/** The log follows the descent, is lost, and ends with one altitude-0 sample this many minutes after the landing. */zeroAfter?:number};
/** A 10-second GPX log that ends near LKLT-like coordinates: standing, airborne, standing again. */
function gpx({takeoff="12:05",landing="12:55",date="2026-10-20",timed=true,route="",after=2,fromAir=0,toAir=0,stopAt=0,lostClimb=0,zeroAfter=0}:Track={}){
  const at=(time:string)=>Date.parse(`${date}T${time}:00Z`),start=at(takeoff),end=at(landing),points:string[]=[];let lat=50;
  for(let time=start-120_000;time<=end+after*60_000;time+=10_000){
    const airborne=time>=start&&time<end;
    // A descent, seven minutes without a sample in one place, and a climb.
    const beside=stopAt?Math.min(Math.abs(time-start-stopAt*60_000),Math.abs(time-start-(stopAt+7)*60_000))/1000:Infinity;
    if(stopAt&&time>start+stopAt*60_000&&time<start+(stopAt+7)*60_000)continue;
    if(lostClimb&&time>=start&&time<start+lostClimb*60_000){lat+=0.0045;continue}
    if(zeroAfter&&!airborne&&time>start&&time!==end+zeroAfter*60_000)continue;
    const height=airborne?Math.min(700,270+beside*4,zeroAfter?252+(end-time)/1000:700):zeroAfter&&time>start?0:250;
    if((!fromAir||time>=start+fromAir*60_000)&&(!toAir||time<=end-toAir*60_000))points.push(`<trkpt lat="${lat.toFixed(6)}" lon="14.0"><ele>${height}</ele>${timed?`<time>${new Date(time).toISOString()}</time>`:""}</trkpt>`);
    if(airborne)lat+=0.0045;
  }
  return new File([`<gpx version="1.1">${route}<trk><trkseg>${points.join("")}</trkseg></trk></gpx>`],"track.gpx",{type:"application/gpx+xml"});
}
function importForm(file:File,fields:Record<string,string>={}){
  const form=new FormData();form.set("kml",file);
  for(const [name,value] of Object.entries({registration:"OK-E2E",aircraftType:"B23",evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",role:"PIC",operationType:"SP",engineType:"SE",billingBasis:"",billingShare:"1",
    partCount:"1",part_0_roleCrew_mode:"INHERIT",splitIndices:"",gpsWarningReviewed:"yes",part_0_date:"2026-10-20",part_0_offBlock:"12:00",part_0_takeoff:"12:05",part_0_landing:"12:55",part_0_onBlock:"13:00",part_0_blockTimesConfirmed:"yes",
    part_0_departure:"LKLT",part_0_arrival:"LKPR",part_0_starts:"1",part_0_landingsDay:"1",part_0_landingsNight:"0",part_0_nightTime:"",part_0_ifrTime:"",...fields}))form.set(name,value);
  return form;
}
const pf=(takeoffsDay:number,takeoffsNight:number,approachesDay:number,approachesNight:number)=>({part_0_movementEvidenceRecorded:"yes",part_0_takeoffsDay:String(takeoffsDay),part_0_takeoffsNight:String(takeoffsNight),part_0_approachesDay:String(approachesDay),part_0_approachesNight:String(approachesNight)});
function attachForm(file:File,...ticked:string[]){const form=new FormData();form.set("kml",file);for(const name of ticked)form.set(name,"yes");return form}
function manualForm(fields:Record<string,string>={}){
  const form=new FormData();
  for(const [name,value] of Object.entries({date:"2026-10-21",registration:"OK-E2E",aircraftType:"B23",evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",role:"PIC",operationType:"SP",engineType:"SE",departure:"LKLT",arrival:"LKPR",
    offBlock:"08:00",takeoff:"08:05",landing:"08:55",onBlock:"09:00",landingsDay:"",landingsNight:"",movementEvidenceRecorded:"no",commander:"Browser Smoke Pilot",instructor:"",task:"Local flight",nightTime:"",ifrTime:"",billingBasis:"",billingShare:"1",intent:"draft",...fields}))form.set(name,value);
  return form;
}

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
  flights=await importServerModule<typeof flights>("app/(protected)/flights/actions.ts");
  flights={...flights,updateFlight:editOpenedNow(flights.updateFlight)};
  ({certifyFlight}=await importServerModule<{certifyFlight:typeof certifyFlight}>("app/(protected)/flights/certification-actions.ts"));
  certifyFlight=certifyOpenedNow(certifyFlight);
  actAs(PILOT);
});

test("online tracks are owner-only, versioned and consumed with the reviewed flight",{skip:!enabled},async()=>{
  const inbox=await importServerModule<typeof import("../../lib/online/store")>("lib/online/store.ts");
  await inbox.ensureInbox();
  const aircraftId=Number(psql("SELECT id FROM aircraft WHERE user_id=9001 AND registration='OK-E2E'"));
  const connectionId=Number(psql(`INSERT INTO online_aircraft(aircraft_id,user_id,registration,registration_key,hex) VALUES(${aircraftId},9001,'OK-E2E','OKE2E','abcdef') RETURNING connection_id`));
  const watch={userId:PILOT,connectionId,registration:"OK-E2E",hex:"abcdef"};
  const day="2026-09-11",file=gpx({date:day});
  const points=parseTrackFile(await file.text(),file.name).map(p=>({...p,ms:Date.parse(p.time!),source:"adsb.lol" as const,kind:"adsb" as const,ground:false,stale:false,geometric:false}));
  await inbox.storePoints(watch,day,points);
  await inbox.storePoints(watch,day,points);
  const {days}=await inbox.listInbox(PILOT);
  assert.equal(days.length,1);
  const {id,revision}=days[0];
  assert.equal(revision,1);
  assert.equal(await inbox.getReview(9002,id,revision,0),null);
  assert.equal(await inbox.getReview(PILOT,id,revision+1,0),null);
  const review=await inbox.getReview(PILOT,id,revision,0);
  assert.ok(review);
  const form=importForm(file,{part_0_date:day,onlineId:id,onlineRevision:String(revision),onlineIndex:"0",...pf(1,0,1,0)});
  form.delete("kml");
  assert.match((await run(flights.importKmlFlight({},form))).error??"",/Confirm that you flew/);
  form.set("onlineParticipation","yes");
  const flightId=savedId(await run(flights.importKmlFlight({},form)));
  assert.equal(psql(`SELECT coordinates_json::jsonb->0->>'source' FROM flight_tracks WHERE flight_id=${flightId}`),"adsb.lol");
  assert.match((await run(flights.importKmlFlight({},form))).error??"",/changed or expired/);
  assert.equal((await inbox.listInbox(PILOT)).days[0].reviewed[0].state,"added");
  await assert.rejects(async()=>await inbox.consumeSection(PILOT,review.track,review.part,"added"));
});

test("registration search previews two flights without adding to the fleet",{skip:!enabled},async()=>{
  const inbox=await importServerModule<typeof import("../../lib/online/store")>("lib/online/store.ts");
  const day=new Date(Date.now()-86400000).toISOString().slice(0,10);
  const trace=[0,3200].flatMap(start=>Array.from({length:80},(_,i)=>[start+i*10,50+0.0045*(start?79-i:i),14,1500+i*10,100,0,0]));
  const get=async(url:string)=>url.includes("adsbdb")?{response:{aircraft:{registration:"OK-NEW",mode_s:"123abc"}}}:
    {timestamp:Date.parse(day)/1000,icao:"123abc",r:"OKNEW",trace};
  const result=await inbox.requestSync(PILOT,"ok-new","",day,true,true,get);
  assert.ok(typeof result!=="string",JSON.stringify(result));
  const {days,watches}=await inbox.listInbox(PILOT,result.id);
  assert.equal(days[0].id,result.id);
  assert.equal(days[0].sections.length,2,result.report);
  assert.equal(days[0].sections[1].preview.peak,2290);
  assert.ok(days[0].sections[0].preview.samples.length>=3);
  assert.equal(watches.find(w=>w.registration==="OK-NEW")?.watching,false);
  assert.equal(psql("SELECT count(*) FROM aircraft WHERE registration='OK-NEW'"),"0");
  assert.equal(await inbox.getReview(9002,result.id,1,1),null);
  assert.equal((await inbox.getReview(PILOT,result.id,1,1))?.points.length,80);
});

test("PF take-offs are limited by the flight, approaches of a go-around are stored",{skip:!enabled},async()=>{
  const total=count("flights");
  assert.match((await run(flights.importKmlFlight({},importForm(gpx(),pf(2,0,1,0))))).error??"",/^Flight 1: PF take-offs \(2\)/);
  assert.match((await run(flights.importKmlFlight({},importForm(gpx(),pf(1,0,100,0))))).error??"",/explicit PF take-off and approach counts/);
  assert.equal(count("flights"),total);
  const id=savedId(await run(flights.importKmlFlight({},importForm(gpx(),{...pf(2,1,4,1),part_0_starts:"3",part_0_landingsDay:"2",part_0_landingsNight:"1"}))));
  const stored=row(id);
  assert.deepEqual([stored.starts,stored.landings_day,stored.landings_night,stored.takeoffs_day,stored.takeoffs_night,stored.approaches_day,stored.approaches_night],[3,2,1,2,1,4,1]);
});

test("estimated block times are stored only after the pilot confirmed or replaced them",{skip:!enabled},async()=>{
  const at={date:"2026-10-19"},file=()=>gpx(at),fields=(patch:Record<string,string>)=>({part_0_date:"2026-10-19",part_0_blockTimesConfirmed:"",...patch}),total=count("flights");
  for(const patch of [{},{part_0_offBlock:"11:57"},{part_0_onBlock:"13:03"}] as Array<Record<string,string>>)assert.match((await run(flights.importKmlFlight({},importForm(file(),fields(patch))))).error??"",/^Flight 1: Off-block and On-block are estimates/,JSON.stringify(patch));
  assert.equal(count("flights"),total);
  const corrected=savedId(await run(flights.importKmlFlight({},importForm(file(),fields({part_0_offBlock:"11:57",part_0_onBlock:"13:03"})))));
  assert.deepEqual([row(corrected).off_block,row(corrected).on_block,row(corrected).pic_minutes],["11:57","13:03",66]);
  const blank=savedId(await run(flights.importKmlFlight({},importForm(file(),fields({part_0_offBlock:"",part_0_onBlock:""})))));
  assert.deepEqual([row(blank).off_block,row(blank).on_block],["",""],"left out stays blank");
});

test("a planned route next to the track is not stored as flown",{skip:!enabled},async()=>{
  const plain=savedId(await run(flights.importKmlFlight({},importForm(gpx({date:"2026-10-17"}),{part_0_date:"2026-10-17"}))));
  const route='<rte><rtept lat="52.4" lon="17.5"><ele>300</ele></rtept><rtept lat="53.4" lon="18.5"><ele>300</ele></rtept></rte>';
  const planned=savedId(await run(flights.importKmlFlight({},importForm(gpx({date:"2026-10-16",route}),{part_0_date:"2026-10-16"}))));
  const track=(id:number)=>psql(`SELECT point_count||'|'||ROUND(distance_km::numeric,3) FROM flight_tracks WHERE flight_id=${id}`);
  assert.equal(track(planned),track(plain));
});

test("files the server cannot use are refused with the reason",{skip:!enabled},async()=>{
  const id=draft(),total=count("flights"),large=new File([new Uint8Array(3.5*1024*1024+1)],"large.gpx"),planned=new File(['<gpx><rte><rtept lat="50" lon="14"></rtept><rtept lat="51" lon="14"></rtept></rte></gpx>'],"plan.gpx");
  for(const [file,reason] of [[large,/3\.6 MB.*up to 3\.5 MB/],[planned,/only a planned route/]] as Array<[File,RegExp]>){
    assert.match((await run(flights.importKmlFlight({},importForm(file)))).error??"",reason);
    assert.match((await run(flights.attachKmlTrack(id,{},attachForm(file)))).error??"",reason);
  }
  assert.match((await run(flights.importKmlFlight({},importForm(gpx({timed:false}))))).error??"",/no usable times.*Enter the flight manually/);
  assert.equal(count("flights"),total);
  assert.equal(count(`flight_tracks WHERE flight_id=${id}`),0);
});

test("a file without times can be kept with a flight as a route and changes nothing else",{skip:!enabled},async()=>{
  const id=draft(),before=row(id);
  assert.match((await run(flights.attachKmlTrack(id,{},attachForm(gpx({timed:false}),"fillBlank")))).error??"",/no usable UTC times/);
  assert.equal(count(`flight_tracks WHERE flight_id=${id}`),0);
  assert.match((await run(flights.attachKmlTrack(id,{},attachForm(gpx({timed:false}))))).success??"",/route only/);
  assert.equal(psql(`SELECT start_utc IS NULL FROM flight_tracks WHERE flight_id=${id}`),"t");
  assert.deepEqual(row(id),before);
  assert.match((await run(flights.applyGpsTimes(id,{},new FormData()))).error??"",/no usable UTC times/);
});

test("a track of another date is attached only on request and never supplies values",{skip:!enabled},async()=>{
  const id=draft({date:"2026-05-01"}),before=row(id);
  for(const ticked of [[],["fillBlank"],["fillBlank","attachOtherDate"]]){
    const refused=await run(flights.attachKmlTrack(id,{},attachForm(gpx(),...ticked)));
    assert.match(refused.error??"",/2026-10-20 12:05 UTC.*2026-05-01/,ticked.join("+"));
    assert.equal(refused.trackDateMismatch,true);
    assert.doesNotMatch(refused.error??"",/local date/);
  }
  assert.equal(count(`flight_tracks WHERE flight_id=${id}`),0);
  assert.match((await run(flights.attachKmlTrack(id,{},attachForm(gpx(),"attachOtherDate")))).success??"",/track only/);
  assert.equal(count(`flight_tracks WHERE flight_id=${id}`),1);
  assert.deepEqual(row(id),before,"no time, airport or function time was taken from it");
  assert.match((await run(flights.applyGpsTimes(id,{},new FormData()))).error??"",/not applied.*2026-10-20 12:05 UTC.*2026-05-01/);
  assert.deepEqual(row(id),before);
});

test("a flight dated by local date does not get UTC times of the day before",{skip:!enabled},async()=>{
  const late={takeoff:"22:30",landing:"23:10",date:"2026-10-19"},local=draft({date:"2026-10-20"}),utc=draft({date:"2026-10-19"});
  const refused=await run(flights.attachKmlTrack(local,{},attachForm(gpx(late),"fillBlank")));
  assert.equal(refused.trackDateMismatch,true);
  assert.match(refused.error??"",/local date can be one day off.*to the UTC date, or attach the file as a track only/);
  await run(flights.attachKmlTrack(local,{},attachForm(gpx(late),"attachOtherDate")));
  assert.match((await run(flights.applyGpsTimes(local,{},new FormData()))).error??"",/not applied.*local date can be one day off/);
  assert.equal(row(local).off_block,"");
  assert.equal((await run(flights.attachKmlTrack(utc,{},attachForm(gpx(late),"fillBlank")))).error,undefined);
  assert.deepEqual([row(utc).off_block,row(utc).on_block,row(utc).pic_minutes],["22:25","23:15",50]);
});

test("a matching track changes the flight only when the pilot asks for it",{skip:!enabled},async()=>{
  const id=draft(),before=row(id);
  assert.match((await run(flights.attachKmlTrack(id,{},attachForm(gpx())))).success??"",/not changed/);
  assert.deepEqual(row(id),before);
  const filled=await run(flights.attachKmlTrack(id,{},attachForm(gpx(),"fillBlank")));
  assert.match(filled.success??"",/Off-block 12:00 and On-block 13:00 UTC are estimates/);
  assert.deepEqual([row(id).off_block,row(id).takeoff,row(id).landing,row(id).on_block,row(id).pic_minutes],["12:00","12:05","12:55","13:00",60]);
});

test("a flight without an entered landing count can be drafted but not certified",{skip:!enabled},async()=>{
  const total=count("flights");
  assert.match((await run(flights.createFlight({},manualForm({intent:"certify"})))).error??"",/Enter the landings/);
  assert.equal(count("flights"),total,"nothing is written");

  const id=savedId(await run(flights.createFlight({},manualForm())));
  assert.equal(row(id).starts,0);
  const confirm=new FormData();confirm.set("confirm","certify");
  psql(`UPDATE flights SET movement_evidence_recorded=true WHERE id=${id}`);
  await certifyFlight(id,confirm);
  assert.equal(row(id).certified_at,null,"a stored zero is not an entered zero");
  assert.match((await run(flights.updateFlight(id,{},manualForm({intent:"certify"})))).error??"",/Enter the landings/);

  assert.match((await run(flights.updateFlight(id,{},manualForm({intent:"certify",landingsDay:"0",landingsNight:"0"})))).redirectTo??"",/certified=1/);
  assert.equal(row(id).starts,0,"an entered zero is certified as zero");
});

test("a sailplane flight needs an entered launch count",{skip:!enabled},async()=>{
  psql(`INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,default_price_per_hour,active) VALUES(${PILOT},'OK-GLD1','L-13','LET','L-13','GLIDER','SAILPLANE','EASA','PIC','',0,1)`);
  const glider=(launches:string)=>manualForm({date:"2026-10-14",registration:"OK-GLD1",aircraftType:"L-13",aircraftClass:"GLIDER",regulatoryCategory:"SAILPLANE",launchMethod:"WINCH",launches,landingsDay:"1",landingsNight:"0",intent:"certify"}),total=count("flights");
  for(const launches of ["","0"])assert.match((await run(flights.createFlight({},glider(launches)))).error??"",/at least one sailplane launch/);
  assert.equal(count("flights"),total);
  const saved=await run(flights.createFlight({},glider("2"))),id=savedId(saved);
  assert.equal(row(id).launches,2);
  assert.ok(row(id).certified_at,JSON.stringify(saved));
});

test("a zero landing total needs an explicit 0 in every field, a blank beside a landing is 0",{skip:!enabled},async()=>{
  const total=count("flights"),counts=(landingsDay:string,landingsNight:string,date="2026-10-13")=>manualForm({date,intent:"certify",landingsDay,landingsNight});
  for(const [day,night] of [["","0"],["0",""],["",""]])assert.match((await run(flights.createFlight({},counts(day,night)))).error??"",/Enter the landings/,`${day}/${night}`);
  assert.equal(count("flights"),total);
  for(const [day,night,date,stored] of [["0","0","2026-10-13",[0,0]],["1","","2026-10-08",[1,0]],["","2","2026-10-07",[0,2]]] as Array<[string,string,string,number[]]>){
    const id=savedId(await run(flights.createFlight({},counts(day,night,date))));
    assert.deepEqual([row(id).landings_day,row(id).landings_night],stored);
    assert.ok(row(id).certified_at,`${day}/${night}`);
  }

  const stored=draft({date:"2026-10-12",movement_evidence_recorded:"true"});
  assert.match((await run(flights.updateFlight(stored,{},counts("","0","2026-10-12")))).error??"",/Enter the landings/);
  assert.deepEqual([row(stored).landings_day,row(stored).certified_at],[1,null],"the stored flight is unchanged");
});

test("a cleared sailplane landing field is not certified as zero",{skip:!enabled},async()=>{
  psql(`INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,default_price_per_hour,active) VALUES(${PILOT},'OK-GLD2','L-13','LET','L-13','GLIDER','SAILPLANE','EASA','PIC','',0,1)`);
  const glider=(landingsDay:string,patch:Record<string,string>={})=>{const form=manualForm({date:"2026-10-11",registration:"OK-GLD2",aircraftType:"L-13",aircraftClass:"GLIDER",regulatoryCategory:"SAILPLANE",launchMethod:"WINCH",launches:"1",landingsDay,...patch});if(!("landingsNight" in patch))form.delete("landingsNight");return form};
  const id=savedId(await run(flights.createFlight({},glider("1"))));
  // The second form is what an open page of the previous version still sends.
  for(const form of [glider("",{intent:"certify"}),glider("",{intent:"certify",landingsNight:"0"})])assert.match((await run(flights.updateFlight(id,{},form))).error??"",/Enter the landings/);
  assert.deepEqual([row(id).landings_day,row(id).certified_at],[1,null]);
  assert.match((await run(flights.updateFlight(id,{},glider("0",{intent:"certify"})))).redirectTo??"",/certified=1/);
  assert.deepEqual([row(id).landings_day,row(id).starts],[0,1]);
});

test("a PF total of zero is certified only when every field says 0",{skip:!enabled},async()=>{
  const counts={takeoffsDay:"1",takeoffsNight:"0",approachesDay:"1",approachesNight:"0"},form=(patch:Record<string,string>)=>manualForm({date:"2026-10-10",landingsDay:"1",landingsNight:"0",movementEvidenceRecorded:"yes",...counts,...patch}),total=count("flights");
  for(const pair of ["takeoffs","approaches"])for(const [day,night] of [["","0"],["0",""],["",""]])assert.match((await run(flights.createFlight({},form({intent:"certify",[`${pair}Day`]:day,[`${pair}Night`]:night})))).error??"",/Enter the take-offs and approaches/,`${pair} ${day}/${night}`);
  assert.equal(count("flights"),total);
  const beside=savedId(await run(flights.createFlight({},form({date:"2026-10-06",intent:"certify",landingsNight:"",takeoffsNight:"",approachesDay:"",approachesNight:"1"}))));
  assert.deepEqual([row(beside).takeoffs_day,row(beside).takeoffs_night,row(beside).approaches_day,row(beside).approaches_night],[1,0,0,1]);
  assert.ok(row(beside).certified_at);
  // A draft may leave them blank. The stored zeros are then not certified without the form.
  const id=savedId(await run(flights.createFlight({},form({takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:""})))),confirm=new FormData();confirm.set("confirm","certify");
  await certifyFlight(id,confirm);
  assert.equal(row(id).certified_at,null);
  assert.match((await run(flights.updateFlight(id,{},form({intent:"certify",takeoffsDay:"0",approachesDay:"0"})))).redirectTo??"",/certified=1/);
  assert.deepEqual([row(id).takeoffs_day,row(id).approaches_day],[0,0],"entered zeros are certified");
});

test("a take-off just after midnight is not refused as another date",{skip:!enabled},async()=>{
  const file=()=>gpx({date:"2026-10-20",takeoff:"00:02",landing:"00:45"}),apply=(id:number)=>run(flights.applyGpsTimes(id,{},new FormData()));
  const unknown=draft(),before=row(unknown);
  assert.match((await run(flights.attachKmlTrack(unknown,{},attachForm(file(),"fillBlank")))).error??"",/estimated Off-block 23:57 falls on the previous UTC day\. Enter Off-block yourself.*2026-10-19/);
  assert.equal(count(`flight_tracks WHERE flight_id=${unknown}`),0);
  assert.match((await run(flights.attachKmlTrack(unknown,{},attachForm(file())))).success??"",/not changed/);
  assert.match((await apply(unknown)).error??"",/not applied.*estimated Off-block 23:57 falls on the previous UTC day/);
  assert.deepEqual(row(unknown),before);

  const recorded=draft({off_block:"00:00",takeoff:"00:01",landing:"00:44",on_block:"00:52",pic_minutes:52});
  assert.equal((await run(flights.attachKmlTrack(recorded,{},attachForm(file())))).error,undefined);
  assert.match((await apply(recorded)).success??"",/Off-block 00:00 and On-block 00:52 UTC were kept/);
  assert.deepEqual([row(recorded).off_block,row(recorded).takeoff,row(recorded).landing,row(recorded).on_block,row(recorded).pic_minutes],["00:00","00:02","00:45","00:52",52]);

  // The other way round: the pilot left before midnight, the estimate is after it.
  const long=draft({date:"2026-10-19",off_block:"23:50",on_block:"00:55",pic_minutes:65});
  assert.equal((await run(flights.attachKmlTrack(long,{},attachForm(gpx({date:"2026-10-20",takeoff:"00:08",landing:"00:45"}))))).error,undefined);
  assert.match((await apply(long)).success??"",/Off-block 23:50 and On-block 00:55 UTC were kept/);
  assert.deepEqual([row(long).off_block,row(long).takeoff,row(long).pic_minutes],["23:50","00:08",65]);
});

test("airports are detected only from a track of the flight's date",{skip:!enabled},async()=>{
  psql(`INSERT INTO airports(user_id,ident,name,latitude_deg,longitude_deg,source,active) VALUES(${PILOT},'ZZDEP','Test departure',50,14,'custom',1)`);
  const detect=(id:number)=>run(flights.redetectFlightAirports(id,{},new FormData()));
  const right=draft();
  await run(flights.attachKmlTrack(right,{},attachForm(gpx())));
  assert.match((await detect(right)).success??"",/ZZDEP/);
  assert.equal(row(right).departure,"ZZDEP");

  const other=draft({date:"2026-05-01",departure:"LKLT"}),before=row(other);
  await run(flights.attachKmlTrack(other,{},attachForm(gpx(),"attachOtherDate")));
  assert.match((await detect(other)).error??"",/Airports were not detected\. The track takes off on 2026-10-20 12:05 UTC, but this flight is recorded on 2026-05-01/);
  const route=draft(),routeBefore=row(route);
  await run(flights.attachKmlTrack(route,{},attachForm(gpx({timed:false}))));
  assert.match((await detect(route)).error??"",/no usable UTC times/);
  assert.deepEqual([row(other),row(route)],[before,routeBefore]);
});

test("times that the track does not contain stay blank",{skip:!enabled},async()=>{
  const apply=(id:number)=>run(flights.applyGpsTimes(id,{},new FormData())),times=(id:number)=>[row(id).off_block,row(id).takeoff,row(id).landing,row(id).on_block];
  const late=draft();
  const filled=await run(flights.attachKmlTrack(late,{},attachForm(gpx({fromAir:10}),"fillBlank")));
  assert.match(filled.success??"",/starts in flight, so it does not contain the take-off\. The times and airports it cannot give were left blank/);
  assert.deepEqual(times(late),["","","12:55","13:00"]);
  assert.equal(row(late).departure,"","the first point is in the air, so no airport near it is the departure");
  assert.match((await apply(late)).error??"",/not applied\. The track starts in flight/);
  assert.deepEqual(times(late),["","","12:55","13:00"]);

  const early=draft({off_block:"11:58",takeoff:"12:04"});
  await run(flights.attachKmlTrack(early,{},attachForm(gpx({toAir:10}),"fillBlank")));
  assert.deepEqual(times(early),["11:58","12:04","",""]);
  assert.match((await apply(early)).error??"",/ends in flight, so it does not contain the landing/);
  assert.deepEqual(times(early),["11:58","12:04","",""]);
});

test("a coverage gap at the take-off leaves the time blank and still fills the airport",{skip:!enabled},async()=>{
  psql(`INSERT INTO airports(user_id,ident,name,latitude_deg,longitude_deg,elevation_ft,source,active) VALUES(${PILOT},'ZZSTA','Strip',50,14,820,'custom',1)`);
  try{
    // Another test may have left a strip of its own at the same place.
    const here=/^ZZ(?:STA|DEP)$/,attached=draft({date:"2026-10-10"});
    const filled=await run(flights.attachKmlTrack(attached,{},attachForm(gpx({date:"2026-10-10",lostClimb:6}),"fillBlank")));
    assert.match(filled.success??"",/has a gap at the take-off/,JSON.stringify(filled));
    assert.deepEqual([row(attached).takeoff,row(attached).off_block,row(attached).landing],["","","12:55"]);
    assert.match(String(row(attached).departure),here);
    const fields={part_0_date:"2026-10-11",part_0_takeoff:"12:05",part_0_entered:"takeoff,offBlock",part_0_departure:""};
    const imported=savedId(await run(flights.importKmlFlight({},importForm(gpx({date:"2026-10-11",lostClimb:6}),fields))));
    assert.match(String(row(imported).departure),here);
  }finally{psql("DELETE FROM airports WHERE ident='ZZSTA'")}
});

test("a ground sample long after the landing is not stored as the landing time",{skip:!enabled},async()=>{
  // The airfield under the last point in the air: 50 minutes at 0.0045 degrees every 10 seconds.
  psql(`INSERT INTO airports(user_id,ident,name,latitude_deg,longitude_deg,elevation_ft,source,active) VALUES(${PILOT},'ZZEND','Strip',51.35,14,820,'custom',1)`);
  try{
    const file=()=>gpx({after:11,zeroAfter:11}),raw=flightEnvelope(parseTrackFile(await file().text(),"track.gpx"));
    assert.equal(raw.landingUtc?.slice(11,16),"13:06","without the elevation the last sample looks like the landing");
    const applied=draft({departure:"LKLT",arrival:"LKPR",off_block:"12:00",takeoff:"12:05",landing:"12:50",on_block:"12:58",pic_minutes:58});
    await run(flights.attachKmlTrack(applied,{},attachForm(file())));
    const state=await run(flights.applyGpsTimes(applied,{},new FormData()));
    assert.ok(state.success,JSON.stringify(state));
    assert.deepEqual([row(applied).takeoff,row(applied).landing,row(applied).on_block],["12:05","12:54","12:59"]);
    const filled=draft();
    await run(flights.attachKmlTrack(filled,{},attachForm(file(),"fillBlank")));
    assert.equal(row(filled).landing,"12:54");
    // The review shows 12:59 as the estimated On-block, so that value needs the confirmation.
    const date="2026-10-09",dated=()=>gpx({date,after:11,zeroAfter:11}),shown={part_0_date:date,part_0_offBlock:"11:57",part_0_landing:"12:54",part_0_onBlock:"12:59"},before=count("flights");
    assert.match((await run(flights.importKmlFlight({},importForm(dated(),{...shown,part_0_blockTimesConfirmed:""})))).error??"",/^Flight 1: Off-block and On-block are estimates/);
    assert.equal(count("flights"),before);
    assert.equal(row(savedId(await run(flights.importKmlFlight({},importForm(dated(),shown))))).on_block,"12:59");
  }finally{psql("DELETE FROM airports WHERE ident='ZZEND'")}
});

test("the browser gets the airfields near its positions, with the pilot's own and nobody else's",{skip:!enabled},async()=>{
  const place={lat:-48.2,lon:-120.4},ask=async(airfieldPoints:unknown)=>(await flights.detectTrackAirports([{departureCandidates:[],arrivalCandidates:[],airfieldPoints}])).parts[0].airfields;
  assert.deepEqual(await ask([place]),[],"open ocean");
  const other=Number(psql("SELECT MIN(id) FROM users WHERE id<>9001"));assert.ok(other,"the fixture has a second user");
  const add=(user:number,ident:string,lat:number,columns="",values="")=>psql(`INSERT INTO airports(user_id,ident,name,latitude_deg,longitude_deg,elevation_ft,source,active${columns}) VALUES(${user},'${ident}','Strip',${lat},${place.lon},1000,'custom',1${values})`);
  try{
    add(PILOT,"ZZOWN",place.lat+.01);add(PILOT,"ZZFAR",place.lat+.05);add(PILOT,"ZZCLO",place.lat,",closed",",1");add(other,"ZZOTH",place.lat);
    const found=await ask([place]);
    assert.deepEqual(found?.map(({lat,elevationM})=>[lat,Math.round(elevationM??0)]),[[place.lat+.01,305]]);
  }finally{psql("DELETE FROM airports WHERE ident IN ('ZZOWN','ZZFAR','ZZCLO','ZZOTH')")}
  for(const broken of [undefined,[{lat:91,lon:0}],[null],Array.from({length:501},()=>place)])assert.equal(await ask(broken),null,"unknown is not the same as none");
});

test("the import checks times and possible landings itself, whatever the browser sent",{skip:!enabled},async()=>{
  const save=(file:File,fields:Record<string,string>)=>run(flights.importKmlFlight({},importForm(file,fields))),total=count("flights");
  // The track starts ten minutes after the take-off, so 12:15 is only its first point.
  const late=()=>gpx({date:"2026-10-12",fromAir:10}),time={part_0_date:"2026-10-12",part_0_offBlock:"",part_0_takeoff:"12:15"};
  assert.match((await save(late(),time)).error??"",/^Flight 1: The track starts in flight, so it does not contain the take-off\. Enter the Takeoff time yourself/);
  assert.match((await save(late(),{...time,part_0_takeoff:"",part_0_offBlock:"12:10"})).error??"",/Enter the Off-block time yourself/);
  assert.match((await save(late(),{...time,intent:"certify"})).error??"",/does not contain the take-off/);
  assert.match((await save(gpx({date:"2026-10-12",toAir:10}),{part_0_date:"2026-10-12",part_0_landing:"12:45",part_0_onBlock:""})).error??"",/ends in flight.*Enter the Landing time yourself/);
  assert.equal(count("flights"),total);
  const typed=savedId(await save(late(),{...time,part_0_entered:"offBlock,takeoff"}));
  assert.equal(row(typed).takeoff,"12:15","the pilot may enter the same minute");
  const other=savedId(await save(late(),{...time,part_0_takeoff:"12:04",part_0_departure:"",part_0_arrival:""}));
  assert.deepEqual([row(other).takeoff,row(other).departure],["12:04",""],"no airport is stored for a take-off the track does not contain");

  // A field in the middle of the route, where the log has a gap low above the ground.
  psql(`INSERT INTO airports(user_id,ident,name,latitude_deg,longitude_deg,elevation_ft,source,active) VALUES(${PILOT},'ZZMID','Strip',50.54,14,820,'custom',1)`);
  try{
    const stop=()=>gpx({date:"2026-10-13",stopAt:20}),fields=(patch:Record<string,string>={})=>({part_0_date:"2026-10-13",...patch}),before=count("flights");
    for(const patch of [{},{intent:"certify"},{part_0_starts:"2",part_0_landingsDay:"2"},{part_0_possibleLanding_0:"yes"}] as Array<Record<string,string>>)assert.match((await save(stop(),fields(patch))).error??"",/^Flight 1: the track shows a possible landing at 12:2\d UTC that was not reviewed/,JSON.stringify(patch));
    assert.equal(count("flights"),before);
    const [{airfields}]=(await flights.detectTrackAirports([{departureCandidates:[],arrivalCandidates:[],airfieldPoints:[{lat:50.54,lon:14}]}])).parts;
    const index=detectGpsFlight(parseTrackFile(await stop().text(),"track.gpx"),airfields).possible[0].index;
    const answered=savedId(await save(stop(),fields({[`part_0_possibleLanding_${index}`]:"yes",part_0_starts:"2",part_0_landingsDay:"2"})));
    assert.equal(row(answered).landings_day,2);
    const entered=savedId(await save(gpx({date:"2026-10-14",stopAt:20}),{part_0_date:"2026-10-14",part_0_entered:"starts"}));
    assert.equal(row(entered).landings_day,1);
    // The field of another pilot is not looked at.
    psql(`UPDATE airports SET user_id=(SELECT MIN(id) FROM users WHERE id<>${PILOT}) WHERE ident='ZZMID'`);
    savedId(await save(gpx({date:"2026-10-15",stopAt:20}),{part_0_date:"2026-10-15"}));
  }finally{psql("DELETE FROM airports WHERE ident='ZZMID'")}
});
