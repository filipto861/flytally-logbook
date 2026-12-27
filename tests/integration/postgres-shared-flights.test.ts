import assert from "node:assert/strict";
import { spawn,spawnSync,type ChildProcess } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { afterEach,before,beforeEach,test } from "node:test";
import { verificationCryptographicStatus } from "../../lib/authority-verification.ts";
import { flightCertificationHash } from "../../lib/certification-integrity.ts";
import { allocatedFunctionTimes } from "../../lib/easa-logbook.ts";
import { blockingComplianceIssues,flightCertificationCompliance } from "../../lib/fcl050-compliance.ts";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { correctOpenedNow } from "./opened-record.ts";
import { renderPage } from "./render-page.ts";

// Sharing a certified flight between two connected pilots, through the real pages and server actions:
// who can open it, what the copy contains, and what ends together with the connection.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const SHARER=9001,FRIEND=9002,THIRD=9003,LINK=7001;
const SHARER_NAME="Browser Smoke Pilot",FRIEND_NAME="Browser Friend";
const ROLES=["CO-PILOT","SAFETY PILOT","INSTRUCTOR","EXAMINER","OBSERVER","PIC"];
const REQUEST_STATES=["pending","accepted","declined","cancelled","superseded"];
const CONNECTIONS=["accepted","pending","declined","cancelled","none"];
const SHARED="app/(protected)/flights/shared-actions.ts",LINKS="app/(protected)/connections/actions.ts";

type Row=Record<string,unknown>;
type FormAction=(form:FormData)=>Promise<void>;
type IdFormAction=(id:number,form:FormData)=>Promise<void>;
let shared:{inviteConnectedPic:(id:number)=>Promise<void>;inviteCrewMember:IdFormAction;acceptSharedFlight:(id:number)=>Promise<void>;signOnlyInstructorParticipation:IdFormAction;signAndAddInstructorParticipation:IdFormAction;addApprovedFlightToLogbook:(id:number)=>Promise<void>};
let instructor:{requestInstructorApproval:IdFormAction;approveInstructorFlight:IdFormAction;revokeFlightVerification:FormAction};
let links:{removeConnection:FormAction;updateConnection:FormAction;requestConnection:(state:object,form:FormData)=>Promise<{error?:string;sent?:boolean}>;acceptConnection:FormAction};
let planes:{shareAircraftProfile:(state:object,form:FormData)=>Promise<{ok:boolean;message:string}>;acceptAircraftProfileShare:IdFormAction};
let certify:(userId:number,flightId:number,expected?:string,pilotFlying?:string)=>Promise<{status:string;issues?:unknown}>;
let correct:IdFormAction;
let deleteFlight:(id:number)=>Promise<void>;
let voidFlight:(id:number,state:object,form:FormData)=>Promise<object>;
let pendingActions:{getPendingActions:(userId:number)=>Promise<Array<{kind:string;entityId:number}>>;getPendingActionCount:(userId:number)=>Promise<number>};

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const rows=(query:string)=>JSON.parse(psql(`SELECT COALESCE(json_agg(r),'[]')::text FROM (${query}) r`)) as Row[];
const flight=(id:number)=>rows(`SELECT * FROM flights WHERE id=${id}`)[0];
const status=(table:string,id:number)=>psql(`SELECT status FROM ${table} WHERE id=${id}`);
const fields=(values:Record<string,string|number>={})=>{const form=new FormData();for(const [name,value] of Object.entries(values))form.set(name,String(value));return form};
const run=(action:Promise<unknown>)=>actionResult(action.then(()=>({})));
const flightIdOf=(outcome:{redirectTo?:string})=>Number(/\/flights\/(\d+)$/.exec(outcome.redirectTo??"")?.[1])||0;
/** Everything a pilot has gained from others: compared before and after an action that must not add anything. */
const holdings=(userId:number)=>psql(`SELECT (SELECT COUNT(*) FROM flights WHERE user_id=${userId})||'/'||(SELECT COUNT(*) FROM aircraft WHERE user_id=${userId})||'/'||(SELECT COUNT(*) FROM flight_tracks WHERE user_id=${userId})||'/'||(SELECT COUNT(*) FROM flight_source_provenance WHERE participant_user_id=${userId})||'/'||(SELECT COUNT(*) FROM flight_verifications WHERE signer_user_id=${userId})`);

/** FRIEND is the instructor of SHARER unless a test says otherwise: only an instructor can be asked for a signature. */
function connection(state:string,labels:[string,string]=["instructor","student"]){
  psql(`DELETE FROM pilot_connections WHERE id=${LINK} OR LEAST(requester_user_id,recipient_user_id)=${SHARER} AND GREATEST(requester_user_id,recipient_user_id)=${FRIEND}`);
  if(state==="none")return;
  const relationship=labels[0]==="instructor"?"recipient_instructor":labels[0]==="student"?"requester_instructor":"pilot";
  psql(`INSERT INTO pilot_connections(id,requester_user_id,recipient_user_id,relationship,status,requester_label,recipient_label,accepted_at) VALUES(${LINK},${SHARER},${FRIEND},'${relationship}','${state}','${labels[0]}','${labels[1]}',NOW())`);
}

const AIRCRAFT:Record<string,Row>={
  SP:{registration:"OK-E2E",evidence:"EASA",aircraft_class:"SEP",regulatory_category:"AEROPLANE",operation_type:"SP"},
  MP:{registration:"OK-E2E",evidence:"EASA",aircraft_class:"SEP",regulatory_category:"AEROPLANE",operation_type:"MP"},
  ULL:{registration:"OK-ULL1",evidence:"ULL",aircraft_class:"ULL",regulatory_category:"ULL",operation_type:"SP"},
  GLIDER:{registration:"OK-1234",evidence:"EASA",aircraft_class:"GLIDER",regulatory_category:"SAILPLANE",operation_type:"SP",launch_method:"WINCH",launches:1},
};
let slot=0;
/** A certified flight of `owner`. Every call is another day and hour, so duplicate detection stays out of the way. */
function certifiedFlight(role="PIC",values:Row={},owner=SHARER){
  const day=new Date(Date.UTC(2026,0,1+Math.floor(slot/20))).toISOString().slice(0,10),hour=String(slot%20).padStart(2,"0");slot+=1;
  const times=allocatedFunctionTimes(role,60),name=owner===SHARER?SHARER_NAME:FRIEND_NAME,self=["PIC","SOLO","INSTRUCTOR","EXAMINER","FI"].includes(role),supervised=["SPIC","PICUS"].includes(role);
  const row:Row={user_id:owner,date:day,...AIRCRAFT.SP,aircraft_type:"B23",aircraft_make:"BRM Aero",aircraft_model:"Bristell B23",engine_type:"SE",departure:"LKLT",arrival:"LKPR",
    off_block:`${hour}:00`,takeoff:`${hour}:00`,landing:"",on_block:"",role,starts:1,landings_day:1,commander:self?name:role==="DUAL"||supervised?"":"Eva Mala",instructor:role==="DUAL"?"Eva Mala":"",
    verification_name:supervised?"Eva Mala":"",verification_reference:supervised?"REF-1":"",task:"Local",note:"Private remark",pic_minutes:times.picMinutes,copilot_minutes:times.copilotMinutes,dual_minutes:times.dualMinutes,instructor_minutes:times.instructorMinutes,...values};
  const end=`${String(Number(hour)+1).padStart(2,"0")}:00`;
  row.landing=values.landing??end;row.on_block=values.on_block??end;
  const literal=(value:unknown)=>value===null?"NULL":typeof value==="number"?String(value):`'${String(value).replaceAll("'","''")}'`;
  const stored=JSON.parse(psql(`INSERT INTO flights(${Object.keys(row).join(",")}) VALUES(${Object.values(row).map(literal).join(",")}) RETURNING row_to_json(flights)::text`)) as Row,id=Number(stored.id);
  const issues=blockingComplianceIssues(flightCertificationCompliance(stored,name));
  assert.deepEqual(issues,[],`the ${role} fixture is a flight that can be certified`);
  psql(`UPDATE flights SET certified_at=NOW(),certified_by_user_id=${owner},certification_hash='${flightCertificationHash({...stored,certification_version:8},owner,8)}',certification_version=8,locked_at=NOW(),locked_by_user_id=${owner} WHERE id=${id}`);
  return id;
}
const requestOf=(sourceId:number)=>Number(psql(`SELECT id FROM flight_participations WHERE source_flight_id=${sourceId} ORDER BY id DESC LIMIT 1`))||0;
async function invite(sourceId:number,role:string,from=SHARER,to=FRIEND){
  actAs(from);
  const {redirectTo}=await run(shared.inviteCrewMember(sourceId,fields({participant_id:to,participant_role:role})));
  // A refused invitation is shown on the flight page, and there is no request.
  if(redirectTo){assert.equal(redirectTo,`/flights/${sourceId}?invite=blocked`);assert.equal(requestOf(sourceId),0)}
  return requestOf(sourceId);
}
const take=(request:number,role:string)=>run(role==="INSTRUCTOR"?shared.signAndAddInstructorParticipation(request,fields()):shared.acceptSharedFlight(request));
/** The page, or null when the pilot is told that it does not exist. */
async function open(file:string,id:number){
  try{return await renderPage(`app/(protected)/connections/${file}/[id]/page.tsx`,{},{id:String(id)})}
  catch(error){if(error instanceof Error&&error.message==="NEXT_NOT_FOUND")return null;throw error}
}
const shown=(html:string|null,label:string)=>new RegExp(`<dt>${label}</dt><dd>(.*?)</dd>`).exec(html??"")?.[1]?.replace(/<!-- -->/g,"");

before(async()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  process.env.SIGNING_SECRET??="integration-test-signing-secret-0123456789";
  bootstrapProductionSchema();
  psql(`INSERT INTO users(id,email,display_name,active) VALUES(${THIRD},'browser-third@example.test','Third Pilot',1);
    INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,active) VALUES(${SHARER},'OK-1234','L-13','LET','L-13','GLIDER','SAILPLANE','EASA','PIC','',1)`);
  shared=await importServerModule(SHARED);
  instructor=await importServerModule("app/(protected)/flights/instructor-actions.ts");
  links=await importServerModule(LINKS);
  planes=await importServerModule("app/(protected)/connections/aircraft-share-actions.ts");
  ({certifyStoredFlight:certify}=await importServerModule<{certifyStoredFlight:typeof certify}>("lib/flight-certification.ts"));
  ({startCertifiedCorrection:correct,voidCertifiedFlight:voidFlight}=await importServerModule<{startCertifiedCorrection:typeof correct;voidCertifiedFlight:typeof voidFlight}>("app/(protected)/flights/certification-actions.ts"));
  correct=correctOpenedNow(correct);
  ({deleteFlight}=await importServerModule<{deleteFlight:typeof deleteFlight}>("app/(protected)/flights/actions.ts"));
  pendingActions=await importServerModule("lib/pending-actions.ts");
});
beforeEach(()=>{if(enabled){connection("accepted");actAs(SHARER)}});

test("a shared flight can be reviewed and added only by its invitee, while it is open and the pilots are connected",{skip:!enabled},async()=>{
  for(const role of ROLES){
    connection("accepted");
    // Nothing comes of a request that is not available, so one flight serves for all of those cases.
    let request=await invite(certifiedFlight("PIC",AIRCRAFT.MP),role);
    for(const link of [...CONNECTIONS].reverse())for(const state of [...REQUEST_STATES].reverse()){
      if(link!=="accepted"&&!["pending","accepted"].includes(state))continue;
      const label=`${role}, request ${state}, connection ${link}`,allowed=link==="accepted"&&["pending","accepted"].includes(state);
      if(allowed&&state==="pending"){connection("accepted");request=await invite(certifiedFlight("PIC",AIRCRAFT.MP),role)}
      assert.ok(request,label);
      psql(`UPDATE flight_participations SET status='${state}' WHERE id=${request}`);connection(link);
      if(allowed)for(const other of [SHARER,THIRD]){
        actAs(other);const before=holdings(other);
        assert.equal(await open("shared",request),null,`${label}: another pilot`);
        assert.equal((await take(request,role)).redirectTo,"/connections?unavailable=1",label);
        assert.equal(holdings(other),before,label);
      }
      actAs(FRIEND);
      const html=await open("shared",request),before=holdings(FRIEND);
      if(allowed)assert.match(html??"",/OK-E2E/,label);else assert.equal(html,null,label);
      const outcome=await take(request,role),copy=flightIdOf(outcome);
      if(allowed)assert.equal(flight(copy).user_id,FRIEND,label);
      else{
        assert.equal(outcome.redirectTo,"/connections?unavailable=1",label);
        assert.equal(holdings(FRIEND),before,label);
        assert.equal(status("flight_participations",request),state,label);
      }
    }
  }
});

test("the review shows the flight as it will be copied, and nothing once the source is corrected",{skip:!enabled},async()=>{
  for(const [sourceRole,role,pic] of [["DUAL","OBSERVER","Eva Mala"],["PIC","SAFETY PILOT",SHARER_NAME],["PIC","EXAMINER","SELF"],["DUAL","INSTRUCTOR","SELF"],["PIC","PIC","SELF"]]){
    const label=`${sourceRole} to ${role}`,request=await invite(certifiedFlight(sourceRole),role);
    actAs(FRIEND);
    const html=await open("shared",request);
    assert.equal(shown(html,"Name PIC"),pic,label);
    const copy=flight(flightIdOf(await take(request,role)));
    assert.equal(copy.commander,pic==="SELF"?FRIEND_NAME:pic,label);
    assert.ok((html??"").replaceAll("&#x27;","'").includes(String(copy.note)),`${label}: the remarks of the copy are shown`);
    assert.equal((html??"").includes("Private remark"),role==="PIC",label);
  }
  const source=certifiedFlight(),request=await invite(source,"OBSERVER");
  psql(`UPDATE flight_participations SET status='accepted' WHERE id=${request}`);
  await correct(source,fields({reason:"Wrong arrival place"}));
  actAs(FRIEND);assert.equal(await open("shared",request),null);
  await certify(SHARER,source,undefined,"no");
  assert.equal(await open("shared",request),null,"another revision needs another invitation");
  const removed=certifiedFlight(),last=await invite(removed,"OBSERVER");
  actAs(SHARER);await actionResult(voidFlight(removed,{},fields({reason:"Entered by mistake"})));
  assert.equal(psql(`SELECT COUNT(*) FROM flights WHERE id=${removed}`),"0");
  actAs(FRIEND);assert.equal(await open("shared",last),null,"a flight that was removed is not shown");
});

test("a PIC copy keeps every recorded fact of the certified flight",{skip:!enabled},async()=>{
  const context={operator_name:"Aeroclub",flight_number:"AC12",operation_context:"NCO",night_minutes:20,ifr_minutes:10,starts:3,landings_day:2,landings_night:1};
  const balloon={registration:"OK-BAL1",evidence:"EASA",aircraft_class:"BALLOON",regulatory_category:"BALLOON",balloon_class:"HOT_AIR_BALLOON",balloon_group:"B",balloon_operation:"TETHERED",operation_type:"SP"};
  for(const values of [{...AIRCRAFT.MP,...context},AIRCRAFT.GLIDER,balloon]){
    const source=certifiedFlight("SAFETY PILOT",values),request=await invite(source,"PIC");actAs(FRIEND);
    const copy=flight(flightIdOf(await take(request,"PIC"))),original=flight(source);
    for(const name of ["date","evidence","registration","aircraft_type","aircraft_make","aircraft_model","aircraft_class","regulatory_category","balloon_class","balloon_group","balloon_operation","launch_method","launches","departure","arrival","off_block","takeoff","landing","on_block","operation_type","engine_type","operator_name","flight_number","operation_context","starts","landings_day","landings_night","night_minutes","ifr_minutes","task","note"])assert.deepEqual(copy[name],original[name],name);
    assert.deepEqual([copy.role,copy.pic_minutes,copy.certified_at],["PIC",60,null]);
  }
});

test("the review names the operator, flight number and operation context that the copy contains",{skip:!enabled},async()=>{
  for(const [values,text] of [[{operator_name:"Aeroclub",flight_number:"AC12",operation_context:"NCC"},"Operator: Aeroclub · Flight number: AC12 · Operation context: NCC"],[{},""]] as Array<[Row,string]>){
    const request=await invite(certifiedFlight("PIC",values),"OBSERVER");actAs(FRIEND);
    const html=await open("shared",request)??"";
    assert.equal(html.includes("Also copied:"),Boolean(text));assert.ok(html.includes(text));
  }
});

test("an invitation to a role that the flight does not have adds nothing and says why",{skip:!enabled},async()=>{
  for(const state of ["pending","accepted"]){
    const request=await invite(certifiedFlight(),"OBSERVER");
    psql(`UPDATE flight_participations SET participant_role='CO-PILOT',status='${state}' WHERE id=${request}`);
    actAs(FRIEND);const before=holdings(FRIEND),html=await open("shared",request)??"";
    assert.match(html,/recorded as single-pilot, so it has no co-pilot entry/);
    assert.doesNotMatch(html,/Add to my logbook/);
    assert.equal((await take(request,"CO-PILOT")).redirectTo,`/connections/shared/${request}?error=role`);
    assert.equal(holdings(FRIEND),before);assert.equal(status("flight_participations",request),state);
  }
});

test("two glider flights of one day without block times are both copied",{skip:!enabled},async()=>{
  const day={...AIRCRAFT.GLIDER,date:"2026-06-20",departure:"LKLT",arrival:"LKLT",off_block:"",on_block:""},copies=[];
  for(const [takeoff,landing] of [["10:00","11:00"],["12:00","13:00"]]){
    const request=await invite(certifiedFlight("PIC",{...day,takeoff,landing}),"OBSERVER");actAs(FRIEND);
    copies.push(flightIdOf(await take(request,"OBSERVER")));
  }
  assert.ok(copies.every(Boolean));assert.notEqual(copies[0],copies[1]);
  assert.deepEqual(copies.map(id=>flight(id).takeoff),["10:00","12:00"]);
});

test("requests from a pilot who is no longer connected are not listed",{skip:!enabled},async()=>{
  const request=await invite(certifiedFlight(),"OBSERVER"),listed=async()=>{
    actAs(FRIEND);
    return[(await renderPage("app/(protected)/connections/page.tsx")).includes(`/connections/shared/${request}"`),(await pendingActions.getPendingActions(FRIEND)).some(item=>item.kind==="shared_flight"&&item.entityId===request)];
  };
  const counted=await pendingActions.getPendingActionCount(FRIEND);
  assert.deepEqual(await listed(),[true,true]);
  connection("cancelled");
  assert.deepEqual(await listed(),[false,false]);
  assert.ok(await pendingActions.getPendingActionCount(FRIEND)<counted);
});

const EUR={price_per_hour:200,price_currency_code:"EUR",price_currency_minor_units:2,price_per_hour_decimal:"200",billing_basis:"BLOCK/2"};
const money=(copy:Row)=>[copy.price_per_hour,copy.price_currency_code,copy.price_currency_minor_units,copy.price_per_hour_decimal===null?null:Number(copy.price_per_hour_decimal),copy.billing_basis];
test("a copy carries no money of the source pilot",{skip:!enabled},async()=>{
  psql(`DELETE FROM rates WHERE user_id=${FRIEND};DELETE FROM aircraft WHERE user_id=${FRIEND}`);
  for(const role of ROLES){
    const source=certifiedFlight("PIC",{...AIRCRAFT.MP,...EUR,registration:`OK-M${ROLES.indexOf(role)}`});
    psql(`INSERT INTO flight_expenses(user_id,flight_id,category,label,amount_minor,currency) VALUES(${SHARER},${source},'LANDING','Fee',1500,'EUR')`);
    const request=await invite(source,role);actAs(FRIEND);
    const id=flightIdOf(await take(request,role));
    assert.deepEqual(money(flight(id)),[null,null,null,null,""],role);
    assert.equal(psql(`SELECT COUNT(*) FROM flight_expenses WHERE flight_id=${id}`),"0");
    const [plane]=rows(`SELECT * FROM aircraft WHERE user_id=${FRIEND} AND registration='${String(flight(id).registration)}'`);
    assert.ok(plane,role);
    assert.deepEqual([Number(plane.default_price_per_hour)||0,plane.default_price_currency_code,plane.billing_basis],[0,null,""],role);
  }
});

test("a copy uses the recipient's own rate for an aircraft they already list",{skip:!enabled},async()=>{
  psql(`DELETE FROM rates WHERE user_id=${FRIEND};DELETE FROM aircraft WHERE user_id=${FRIEND}`);
  const copyOf=async()=>{const request=await invite(certifiedFlight("PIC",EUR),"OBSERVER");actAs(FRIEND);return money(flight(flightIdOf(await take(request,"OBSERVER"))))};
  psql(`INSERT INTO aircraft(user_id,registration,aircraft_type,evidence,default_role,billing_basis,active) VALUES(${FRIEND},'OK-E2E','B23','EASA','PIC','AIR',1)`);
  assert.deepEqual(await copyOf(),[null,null,null,null,"AIR"],"no rate recorded is not a rate of zero");
  psql(`INSERT INTO rates(user_id,registration,aircraft_type,valid_from,price_per_hour,source,currency_code,currency_minor_units,price_per_hour_decimal) VALUES(${FRIEND},'OK-E2E','B23','2020-01-01',3500,'Club','CZK',2,3500)`);
  assert.deepEqual(await copyOf(),[3500,"CZK",2,3500,"AIR"]);
  psql(`UPDATE aircraft SET billing_basis='' WHERE user_id=${FRIEND}`);
  assert.deepEqual(await copyOf(),[null,null,null,null,""],"costs are not tracked for this aircraft");
});

test("a copy joins the aircraft the recipient already lists under another spelling",{skip:!enabled},async()=>{
  for(const own of ["OKE2E","ok e2e"]){
    psql(`DELETE FROM aircraft WHERE user_id=${FRIEND};INSERT INTO aircraft(user_id,registration,aircraft_type,evidence,default_role,billing_basis,active) VALUES(${FRIEND},'${own}','B23','EASA','PIC','',1)`);
    const request=await invite(certifiedFlight(),"OBSERVER");actAs(FRIEND);
    const copy=flight(flightIdOf(await take(request,"OBSERVER")));
    assert.equal(psql(`SELECT string_agg(registration,',') FROM aircraft WHERE user_id=${FRIEND}`),own);
    assert.equal(copy.registration,own.toUpperCase());
    actAs(SHARER);
    const plane=psql(`SELECT id FROM aircraft WHERE user_id=${SHARER} AND registration='OK-E2E'`);
    assert.equal((await planes.shareAircraftProfile({},fields({aircraft_id:plane,recipient_user_id:FRIEND}))).ok,true);
    actAs(FRIEND);
    const share=Number(psql(`SELECT MAX(id) FROM aircraft_profile_shares WHERE recipient_user_id=${FRIEND}`));
    await run(planes.acceptAircraftProfileShare(share,fields({import_profile:"yes"})));
    assert.equal(status("aircraft_profile_shares",share),"accepted");
    assert.equal(psql(`SELECT string_agg(registration||'/'||aircraft_model,',') FROM aircraft WHERE user_id=${FRIEND}`),`${own}/${psql(`SELECT aircraft_model FROM aircraft WHERE id=${plane}`)}`);
  }
});

test("the GPS track of a shared flight is copied",{skip:!enabled},async()=>{
  const source=certifiedFlight();
  psql(`INSERT INTO flight_tracks(user_id,flight_id,file_name,imported_at,point_count,distance_km,coordinates_json) VALUES(${SHARER},${source},'a.gpx',NOW(),2,1,'[]')`);
  const request=await invite(source,"OBSERVER");actAs(FRIEND);
  assert.match(await open("shared",request)??"",/GPS track/);
  const id=flightIdOf(await take(request,"OBSERVER"));
  assert.equal(psql(`SELECT user_id||'/'||file_name FROM flight_tracks WHERE flight_id=${id}`),`${FRIEND}/Flight track ${String(flight(id).date)} ${String(flight(id).registration)}`,"the file name of the source pilot is not copied");
});

test("every pair of roles gives a copy that names the actual PIC and can be certified",{skip:!enabled},async()=>{
  const pairs:string[]=[];
  const sources={SP:["PIC","SOLO","DUAL","SPIC","PICUS","INSTRUCTOR","EXAMINER","SAFETY PILOT","OBSERVER"],MP:["PIC","CO-PILOT"],ULL:["PIC","DUAL"],GLIDER:["PIC","DUAL"]};
  for(const [kind,sourceRoles] of Object.entries(sources))for(const sourceRole of sourceRoles)for(const role of ROLES){
    const aircraft=AIRCRAFT[kind];
    const request=await invite(certifiedFlight(sourceRole,aircraft),role),label=`${kind}: ${sourceRole} to ${role}`;
    if(!request)continue;
    pairs.push(label);
    actAs(FRIEND);
    const id=flightIdOf(await take(request,role)),copy=flight(id);
    assert.ok(copy,label);
    const own=["INSTRUCTOR","EXAMINER","PIC"].includes(role),sourceIsPic=["PIC","SOLO","INSTRUCTOR","EXAMINER"].includes(sourceRole);
    assert.equal(copy.commander,own?FRIEND_NAME:sourceIsPic?SHARER_NAME:"Eva Mala",label);
    const result=await certify(FRIEND,id,undefined,"no");
    assert.equal(result.status,"certified",`${label}: ${JSON.stringify(result.issues)}`);
  }
  // A single-pilot EASA aeroplane flight has no co-pilot; every other pair stays available.
  assert.ok(!pairs.some(pair=>/^SP: .* to CO-PILOT$/.test(pair)));
  for(const pair of ["MP: PIC to CO-PILOT","ULL: PIC to CO-PILOT","GLIDER: PIC to CO-PILOT","SP: PIC to EXAMINER","SP: DUAL to INSTRUCTOR","SP: OBSERVER to PIC"])assert.ok(pairs.includes(pair),pair);
});

test("a commander stored as SELF is the source pilot, and a renamed actual PIC keeps a certifiable copy",{skip:!enabled},async()=>{
  const self=await invite(certifiedFlight("PIC",{commander:"SELF"}),"SAFETY PILOT");actAs(FRIEND);
  assert.equal(flight(flightIdOf(await take(self,"SAFETY PILOT"))).commander,SHARER_NAME);
  const source=certifiedFlight("SAFETY PILOT",{commander:FRIEND_NAME});
  psql(`INSERT INTO flight_connected_crew(source_flight_id,source_user_id,connected_user_id,intended_role) VALUES(${source},${SHARER},${FRIEND},'PIC')`);
  actAs(SHARER);await shared.inviteConnectedPic(source);
  psql(`UPDATE users SET display_name='Browser Friend Renamed' WHERE id=${FRIEND}`);
  try{
    actAs(FRIEND);
    const id=flightIdOf(await take(requestOf(source),"PIC"));
    assert.equal((await certify(FRIEND,id,undefined,"no")).status,"certified");
    assert.equal(flight(id).commander,"Browser Friend Renamed");
    assert.equal(flight(source).commander,FRIEND_NAME,"the certified source is unchanged");
  }finally{psql(`UPDATE users SET display_name='${FRIEND_NAME}' WHERE id=${FRIEND}`)}
});

test("an FI entry is separate: moving it to Trash or certifying it changes neither the signature nor the source",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL"),request=await invite(source,"INSTRUCTOR");actAs(FRIEND);
  const id=flightIdOf(await take(request,"INSTRUCTOR")),kept=()=>JSON.stringify([flight(source),rows(`SELECT * FROM flight_verifications WHERE flight_id=${source}`)]);
  assert.deepEqual([flight(id).role,flight(id).pic_minutes,flight(id).instructor_minutes,flight(id).dual_minutes],["FI",60,60,0]);
  assert.equal(verificationCryptographicStatus(rows(`SELECT * FROM flight_verifications WHERE flight_id=${source}`)[0]),"verified");
  assert.equal(psql(`SELECT source_hash=(SELECT certification_hash FROM flights WHERE id=${source}) FROM flight_source_provenance WHERE participant_flight_id=${id} AND source_flight_id=${source}`),"t");
  const signed=kept();
  assert.equal((await actionResult(deleteFlight(id).then(()=>({})))).redirectTo,"/flights");
  assert.equal(kept(),signed);
  const again=flightIdOf(await take(request,"INSTRUCTOR"));assert.ok(again,"the FI entry can be added again");
  assert.equal((await certify(FRIEND,again,undefined,"no")).status,"certified");
  assert.equal(kept(),signed);
});

const legacyApproval=(source:number,state:string)=>Number(psql(`INSERT INTO instructor_flight_approvals(flight_id,student_user_id,instructor_user_id,record_revision,flight_hash,status) SELECT id,user_id,${FRIEND},1,certification_hash,'${state}' FROM flights WHERE id=${source} RETURNING id`));
const trainingRequest=(owner:number,signer:number)=>Number(psql(`INSERT INTO pilot_qualifications(user_id,qualification_type,record_kind,training_kind,aircraft_make,aircraft_model,completed_on,validity_mode,requested_signer_user_id,signature_status,verification_role) VALUES(${owner},'SEP','aircraft_training','differences','BRM Aero','B23','2026-05-01','unlimited',${signer},'pending','INSTRUCTOR') RETURNING id`));
async function shareAircraft(from:number,to:number,registration:string){
  const plane=psql(`INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,active) VALUES(${from},'${registration}','B23','BRM Aero','B23','SEP','AEROPLANE','EASA','PIC','',1) RETURNING id`);
  actAs(from);
  const result=await planes.shareAircraftProfile({},fields({aircraft_id:plane,recipient_user_id:to}));
  assert.ok(result.ok,result.message);
  return Number(psql(`SELECT id FROM aircraft_profile_shares WHERE source_aircraft_id=${plane}`));
}

test("removing a connection ends everything pending between the two pilots and nothing else",{skip:!enabled},async()=>{
  psql(`INSERT INTO pilot_connections(requester_user_id,recipient_user_id,relationship,status,requester_label,recipient_label,accepted_at) VALUES(${SHARER},${THIRD},'pilot','accepted','friend','friend',NOW())`);
  for(const remover of [SHARER,FRIEND]){
    connection("accepted",["instructor","student"]);
    const ending:Array<[string,number]>=[],kept:Array<[string,number]>=[];
    for(const role of ROLES)ending.push(["flight_participations",await invite(certifiedFlight("PIC",AIRCRAFT.MP),role)]);
    ending.push(["flight_participations",await invite(certifiedFlight("PIC",{},FRIEND),"OBSERVER",FRIEND,SHARER)]);
    const lesson=certifiedFlight("DUAL");actAs(SHARER);
    await instructor.requestInstructorApproval(lesson,fields({instructor_id:FRIEND}));
    ending.push(["flight_participations",requestOf(lesson)]);
    ending.push(["instructor_flight_approvals",legacyApproval(certifiedFlight("DUAL"),"pending")]);
    ending.push(["aircraft_profile_shares",await shareAircraft(SHARER,FRIEND,`OK-A${remover}`)],["aircraft_profile_shares",await shareAircraft(FRIEND,SHARER,`OK-B${remover}`)]);
    const trainings=[trainingRequest(SHARER,FRIEND),trainingRequest(FRIEND,SHARER)],keptTraining=trainingRequest(SHARER,THIRD);
    kept.push(["flight_participations",await invite(certifiedFlight(),"OBSERVER",SHARER,THIRD)],["aircraft_profile_shares",await shareAircraft(SHARER,THIRD,`OK-C${remover}`)]);

    const accepted=await invite(certifiedFlight(),"OBSERVER"),signed=await invite(certifiedFlight("DUAL"),"INSTRUCTOR");
    actAs(FRIEND);const copy=flightIdOf(await take(accepted,"OBSERVER"));await run(shared.signOnlyInstructorParticipation(signed,fields()));
    const evidence=()=>JSON.stringify([flight(copy),rows(`SELECT * FROM flight_verifications WHERE signer_user_id=${FRIEND} ORDER BY id`),rows(`SELECT * FROM flight_participations WHERE id IN (${accepted},${signed}) ORDER BY id`),rows("SELECT * FROM flight_source_provenance ORDER BY participant_flight_id"),rows("SELECT id,certification_hash,record_revision FROM flights WHERE certified_at IS NOT NULL ORDER BY id")]);
    const before=evidence();

    actAs(THIRD);await links.removeConnection(fields({connection_id:LINK}));
    assert.equal(status("pilot_connections",LINK),"accepted","only the two pilots can remove their connection");
    for(const [table,id] of ending)assert.equal(status(table,id),"pending");
    actAs(remover);await links.removeConnection(fields({connection_id:LINK}));
    assert.equal(status("pilot_connections",LINK),"cancelled");
    for(const [table,id] of ending)assert.equal(status(table,id),"cancelled",`${table} ${id}`);
    for(const id of trainings)assert.deepEqual(rows(`SELECT requested_signer_user_id,signature_status,verification_role FROM pilot_qualifications WHERE id=${id}`),[{requested_signer_user_id:null,signature_status:"unsigned",verification_role:null}]);
    for(const [table,id] of kept)assert.equal(status(table,id),"pending",`${table} ${id}`);
    assert.equal(psql(`SELECT signature_status FROM pilot_qualifications WHERE id=${keptTraining}`),"pending");
    assert.equal(evidence(),before);
    const unread=(ids:number[],path:string)=>psql(`SELECT COUNT(*) FROM user_notifications WHERE read_at IS NULL AND href IN (${ids.map(id=>`'${path}${id}'`).join(",")})`);
    assert.equal(unread(ending.filter(([table])=>table==="flight_participations").map(([,id])=>id),"/connections/shared/"),"0");
    assert.equal(unread(ending.filter(([table])=>table==="aircraft_profile_shares").map(([,id])=>id),"/connections/aircraft/"),"0");

    // Connecting again starts empty, and the old connection cannot end what is new.
    psql(`UPDATE pilot_connections SET status='cancelled' WHERE id=${LINK}`);
    const renewed=psql(`INSERT INTO pilot_connections(requester_user_id,recipient_user_id,relationship,status,requester_label,recipient_label,accepted_at) VALUES(${SHARER},${FRIEND},'pilot','accepted','friend','friend',NOW()) RETURNING id`);
    actAs(FRIEND);
    for(const [table,id] of ending)if(table==="flight_participations"&&psql(`SELECT participant_user_id FROM flight_participations WHERE id=${id}`)===String(FRIEND))assert.equal(await open("shared",id),null);
    const fresh=await invite(certifiedFlight(),"OBSERVER");
    actAs(remover);await links.removeConnection(fields({connection_id:LINK}));
    assert.equal(status("flight_participations",fresh),"pending");
    assert.equal(psql(`SELECT status FROM pilot_connections WHERE id=${renewed}`),"accepted");
  }
});

test("accepting a new connection ends what an earlier connection left pending",{skip:!enabled},async()=>{
  connection("accepted",["instructor","student"]);
  const old:Array<[string,number]>=[["flight_participations",await invite(certifiedFlight(),"OBSERVER")],["flight_participations",await invite(certifiedFlight("PIC",{},FRIEND),"OBSERVER",FRIEND,SHARER)],
    ["instructor_flight_approvals",legacyApproval(certifiedFlight("DUAL"),"pending")],["aircraft_profile_shares",await shareAircraft(SHARER,FRIEND,"OK-L2")]];
  const training=trainingRequest(SHARER,FRIEND),other=trainingRequest(SHARER,THIRD);
  psql(`UPDATE pilot_connections SET status='cancelled' WHERE id=${LINK}`);
  actAs(SHARER);assert.ok((await links.requestConnection({},fields({target_user_id:FRIEND,target_email:"browser-friend@example.test",relationship_label:"instructor"}))).sent);
  const renewed=psql(`SELECT id FROM pilot_connections WHERE requester_user_id=${SHARER} AND recipient_user_id=${FRIEND} AND status='pending'`);
  for(const user of [SHARER,THIRD]){actAs(user);await links.acceptConnection(fields({connection_id:renewed}))}
  for(const [table,id] of old)assert.equal(status(table,id),"pending","only the pilot who was asked can accept");
  actAs(FRIEND);await links.acceptConnection(fields({connection_id:renewed}));
  assert.equal(psql(`SELECT status FROM pilot_connections WHERE id=${renewed}`),"accepted");
  for(const [table,id] of old)assert.equal(status(table,id),"cancelled",table);
  assert.equal(psql(`SELECT signature_status FROM pilot_qualifications WHERE id=${training}`),"unsigned");
  assert.equal(psql(`SELECT signature_status FROM pilot_qualifications WHERE id=${other}`),"pending");
  const fresh=await invite(certifiedFlight(),"OBSERVER");
  actAs(FRIEND);await links.acceptConnection(fields({connection_id:renewed}));
  assert.equal(status("flight_participations",fresh),"pending","accepting again changes nothing");
});

test("a signer can find and revoke a signature after the connection has ended",{skip:!enabled},async()=>{
  psql(`DELETE FROM flight_verifications WHERE signer_user_id=${FRIEND}`);
  const list=()=>renderPage("app/(protected)/connections/signatures/page.tsx"),entries=(html:string)=>[...html.matchAll(/<article[^>]*>(.*?)<\/article>/gs)].map(match=>match[1].replace(/<[^>]+>/g,"|").replace(/\|+/g,"|"));
  const linked=async(user:number)=>{actAs(user);return (await renderPage("app/(protected)/connections/page.tsx")).includes("/connections/signatures\"")};
  const plain=certifiedFlight("DUAL",{date:"2026-07-01"}),corrected=certifiedFlight("DUAL",{date:"2026-07-02"});
  for(const source of [plain,corrected]){const request=await invite(source,"INSTRUCTOR");actAs(FRIEND);await run(shared.signOnlyInstructorParticipation(request,fields()))}
  actAs(SHARER);await actionResult(correct(corrected,fields({reason:"Wrong date recorded"})).then(()=>({})));
  psql(`UPDATE flights SET date='2026-07-09',registration='OK-NEW' WHERE id=${corrected}`);
  await links.removeConnection(fields({connection_id:LINK}));
  assert.equal(await linked(FRIEND),true);
  assert.deepEqual(entries(await list()),["2026-07-02","2026-07-01"].map(date=>`|OK-E2E · ${date}|Revision 1|Revoke signature…|Reason|Revoke signature|`));
  const id=Number(psql(`SELECT id FROM flight_verifications WHERE flight_id=${plain}`)),withdraw=fields({verification_id:id,reason:"Signed by mistake"});
  for(const user of [SHARER,THIRD]){
    assert.equal(await linked(user),false);
    assert.deepEqual(entries(await list()),[]);
    await instructor.revokeFlightVerification(withdraw);
    assert.equal(status("flight_verifications",id),"signed");
  }
  actAs(FRIEND);await instructor.revokeFlightVerification(withdraw);
  assert.equal(status("flight_verifications",id),"revoked");
  assert.equal(entries(await list()).length,1);
});

test("a shared aircraft profile is available only to a connected recipient while it is pending",{skip:!enabled},async()=>{
  const photo=await importServerModule<{GET:(request:Request,context:{params:Promise<{id:string}>})=>Promise<Response>}>("app/api/aircraft-share-photo/[id]/route.ts");
  let number=0;
  for(const link of CONNECTIONS)for(const state of ["pending","accepted","declined","cancelled"]){
    const label=`share ${state}, connection ${link}`,allowed=link==="accepted"&&state==="pending",registration=`OK-P${number++}`;
    connection("accepted");
    const share=await shareAircraft(SHARER,FRIEND,registration);
    psql(`UPDATE aircraft_profile_shares SET status='${state}',include_photo=TRUE,photo_mime_type='image/jpeg',photo_base64='AAAA' WHERE id=${share}`);connection(link);
    for(const user of [FRIEND,THIRD]){
      actAs(user);const may=allowed&&user===FRIEND,before=holdings(user);
      assert.equal((await open("aircraft",share)??"").includes(registration),may,label);
      assert.equal((await photo.GET(new Request("http://localhost"),{params:Promise.resolve({id:String(share)})})).status,may?200:404,label);
      const listed=await renderPage("app/(protected)/connections/page.tsx");
      assert.equal(listed.includes(`/connections/aircraft/${share}"`),may,label);
      await run(planes.acceptAircraftProfileShare(share,fields()));
      assert.equal(holdings(user)!==before,may,label);
    }
  }
});

test("an earlier instructor approval gives an FI entry only while the pilots are connected",{skip:!enabled},async()=>{
  for(const link of CONNECTIONS){
    connection("accepted");
    const allowed=link==="accepted",approval=legacyApproval(certifiedFlight("DUAL"),"approved");connection(link);
    actAs(THIRD);assert.equal(await open("flight",approval),null);
    actAs(FRIEND);const before=holdings(FRIEND);
    assert.equal(await open("flight",approval)!==null,allowed,link);
    assert.equal(flightIdOf(await run(shared.addApprovedFlightToLogbook(approval)))>0,allowed,link);
    if(!allowed)assert.equal(holdings(FRIEND),before,link);
  }
  connection("accepted");
  const source=certifiedFlight("DUAL"),request=await invite(source,"INSTRUCTOR"),approval=legacyApproval(source,"approved");
  psql(`UPDATE flight_participations SET status='cancelled' WHERE id=${request}`);
  actAs(FRIEND);
  assert.equal(flightIdOf(await run(shared.addApprovedFlightToLogbook(approval))),0);
  assert.equal(status("flight_participations",request),"cancelled","a cancelled request stays cancelled");
  for(const state of ["declined","cancelled","superseded"]){
    const closed=legacyApproval(certifiedFlight("DUAL"),state);
    actAs(FRIEND);assert.equal(await open("flight",closed),null,state);
  }
});

test("a pilot is recorded as the other's instructor only with the other pilot's agreement",{skip:!enabled},async()=>{
  const labels=()=>psql(`SELECT relationship||'/'||requester_label||'/'||recipient_label||'/'||requester_shares_logbook||'/'||recipient_shares_logbook FROM pilot_connections WHERE id=${LINK}`);
  const set=async(user:number,label:string,share=false)=>{actAs(user);await links.updateConnection(fields({connection_id:LINK,relationship_label:label,...(share?{share_logbook:"yes"}:{})}));return labels()};
  // The pilot in training can name an instructor and can take it back.
  assert.equal(await set(SHARER,"instructor"),"recipient_instructor/instructor/student/false/false");
  assert.equal(await set(FRIEND,"student",true),"recipient_instructor/instructor/student/false/true","the instructor can still change their own sharing");
  assert.equal(await set(FRIEND,"friend"),"pilot/friend/friend/false/false");
  // The other pilot cannot take that role alone, from either side of the connection.
  for(const [candidate,current] of [[FRIEND,["friend","friend"]],[SHARER,["friend","friend"]],[FRIEND,["student","instructor"]],[SHARER,["instructor","student"]]] as Array<[number,[string,string]]>){
    connection("accepted",current);const before=labels();
    assert.equal(await set(candidate,"student",true),before);
    const student=candidate===FRIEND?SHARER:FRIEND,lesson=certifiedFlight("DUAL",{},student);
    actAs(student);await instructor.requestInstructorApproval(lesson,fields({instructor_id:candidate}));
    assert.equal(requestOf(lesson),0,"no verification request goes to a pilot who is not the instructor");
  }
  connection("cancelled");const ended=labels();
  assert.equal(await set(SHARER,"instructor",true),ended,"a removed connection is not changed");
  // A new connection as somebody's instructor starts when the other pilot accepts it.
  connection("none");actAs(SHARER);
  assert.ok((await links.requestConnection({},fields({target_user_id:FRIEND,target_email:"browser-friend@example.test",relationship_label:"student"}))).sent);
  const id=psql(`SELECT id FROM pilot_connections WHERE requester_user_id=${SHARER} AND recipient_user_id=${FRIEND}`);
  await links.acceptConnection(fields({connection_id:id}));
  assert.equal(psql(`SELECT status FROM pilot_connections WHERE id=${id}`),"pending");
  actAs(FRIEND);await links.acceptConnection(fields({connection_id:id}));
  assert.equal(psql(`SELECT status||'/'||relationship FROM pilot_connections WHERE id=${id}`),"accepted/requester_instructor");
});

/** Sessions of a race. Whatever a failed test left waiting ends with it. */
const sessions=new Set<ChildProcess>();
afterEach(()=>{for(const child of sessions)child.kill();sessions.clear()});
/** Starts a real action in its own process and returns when it is ready to run. */
async function worker(user:number,file:string,name:string,args:unknown[]){
  const child=spawn(process.execPath,["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON","--experimental-strip-types",path.join(import.meta.dirname,"action-worker.ts"),String(user),file,name,JSON.stringify(args)],{stdio:["pipe","pipe","inherit"],env:process.env});
  sessions.add(child);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value,"ready");
  return{start:()=>{child.stdin.write("go\n")},done:async()=>JSON.parse((await lines.next()).value as string) as {redirectTo?:string}};
}
const waiting=async(expected:number)=>{
  for(let attempt=0;attempt<200;attempt+=1){
    if(Number(psql("SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"))>=expected)return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail(`${expected} sessions did not wait for each other`);
};
/** Holds a lock in its own session until release(), so that the order of two actions is fixed. */
async function hold(statement:string){
  const child=spawn("psql",["-d",databaseUrl,"-X","-qAt","-v","ON_ERROR_STOP=1"],{stdio:["pipe","pipe","inherit"]});
  sessions.add(child);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  child.stdin.write(`BEGIN;${statement};SELECT 'held';\n`);
  while((await lines.next()).value!=="held");
  return()=>{child.stdin.end("COMMIT;\n")};
}

test("when a connection is removed first, a simultaneous answer or invitation adds nothing",{skip:!enabled},async()=>{
  const removal=[{form:{connection_id:String(LINK)}}];
  for(const role of [...ROLES,"signature","aircraft","invitation","training"]){
    connection("accepted");
    const source=certifiedFlight("PIC",AIRCRAFT.MP),gate=await invite(certifiedFlight(),"OBSERVER");
    const crew=role==="signature"?"INSTRUCTOR":["aircraft","invitation","training"].includes(role)?"OBSERVER":role;
    const request=role==="invitation"?0:await invite(source,crew),share=role==="aircraft"?await shareAircraft(SHARER,FRIEND,"OK-R1"):0;
    const lesson=role==="training"?trainingRequest(SHARER,FRIEND):0;
    if(lesson)psql(`UPDATE pilot_qualifications SET requested_signer_user_id=NULL,signature_status='unsigned' WHERE id=${lesson}`);
    const answering=role==="aircraft"?worker(FRIEND,"app/(protected)/connections/aircraft-share-actions.ts","acceptAircraftProfileShare",[share,{form:{}}])
      :role==="invitation"?worker(SHARER,SHARED,"inviteCrewMember",[source,{form:{participant_id:String(FRIEND),participant_role:"OBSERVER"}}])
      :lesson?worker(SHARER,"app/(protected)/credentials/aircraft-actions.ts","requestAircraftQualificationSignature",[{form:{id:String(lesson),signer_user_id:String(FRIEND)}}])
      :crew==="INSTRUCTOR"?worker(FRIEND,SHARED,role==="signature"?"signOnlyInstructorParticipation":"signAndAddInstructorParticipation",[request,{form:{}}])
      :worker(FRIEND,SHARED,"acceptSharedFlight",[request]);
    const [answer,remove]=await Promise.all([answering,worker(SHARER,LINKS,"removeConnection",removal)]),before=holdings(FRIEND);
    const release=await hold(`SELECT id FROM flight_participations WHERE id=${gate} FOR UPDATE`);
    remove.start();await waiting(1);
    answer.start();await waiting(2);
    release();
    await remove.done();await answer.done();
    assert.equal(status("pilot_connections",LINK),"cancelled",role);
    assert.equal(holdings(FRIEND),before,role);
    assert.equal(psql(`SELECT COUNT(*) FROM flight_participations WHERE source_flight_id=${source} AND status IN ('pending','accepted')`),"0",role);
    if(share)assert.equal(status("aircraft_profile_shares",share),"cancelled");
    if(lesson)assert.equal(psql(`SELECT signature_status FROM pilot_qualifications WHERE id=${lesson}`),"unsigned");
  }
});

test("when a connection is removed first, an invitation that was already accepted adds nothing",{skip:!enabled},async()=>{
  for(const [role,action] of [["OBSERVER","acceptSharedFlight"],["INSTRUCTOR","signOnlyInstructorParticipation"]]){
    connection("accepted",["instructor","student"]);
    const request=await invite(certifiedFlight("DUAL"),role),gate=await invite(certifiedFlight(),"OBSERVER");
    psql(`UPDATE flight_participations SET status='accepted' WHERE id=${request}`);
    const [answer,remove]=await Promise.all([worker(FRIEND,SHARED,action,role==="INSTRUCTOR"?[request,{form:{}}]:[request]),worker(SHARER,LINKS,"removeConnection",[{form:{connection_id:String(LINK)}}])]),before=holdings(FRIEND);
    const release=await hold(`SELECT id FROM flight_participations WHERE id=${gate} FOR UPDATE`);
    remove.start();await waiting(1);
    answer.start();await waiting(2);
    release();await remove.done();
    assert.equal((await answer.done()).redirectTo,"/connections?unavailable=1",role);
    assert.equal(holdings(FRIEND),before,role);
    assert.equal(status("flight_participations",request),"accepted",role);
  }
});

/** Stops an action at the notification it sends, which is after its transaction. */
const atNotification=(key:string)=>hold(`INSERT INTO user_notifications(user_id,kind,title,body,href,dedupe_key) VALUES(${SHARER},'test','Test','','/','${key}')`);
const RECORDED="Your signature was recorded. The FI entry was not added to your logbook because the connection ended.";
test("a pilot who signed is told so when the connection ends before the FI entry is added",{skip:!enabled},async()=>{
  for(const earlier of [false,true]){
    connection("accepted",["instructor","student"]);
    const source=certifiedFlight("DUAL"),request=earlier?legacyApproval(source,"pending"):await invite(source,"INSTRUCTOR");
    const sign=await(earlier?worker(FRIEND,"app/(protected)/flights/instructor-actions.ts","approveAndAddInstructorFlight",[request,{form:{}}]):worker(FRIEND,SHARED,"signAndAddInstructorParticipation",[request,{form:{}}]));
    const release=await atNotification(earlier?`approval-decision:${request}:approved`:`participation-signed:${request}`);
    sign.start();await waiting(1);
    // Decision and signature are already complete together.
    assert.equal(psql(`SELECT status FROM flight_verifications WHERE flight_id=${source}`),"signed");
    if(earlier)assert.equal(status("instructor_flight_approvals",request),"approved");
    actAs(SHARER);await links.removeConnection(fields({connection_id:LINK}));
    release();
    assert.equal((await sign.done()).redirectTo,"/connections?signed=disconnected");
    assert.equal(psql(`SELECT status FROM flight_verifications WHERE flight_id=${source}`),"signed");
    // Trying again later is not answered with "nothing was signed" either.
    actAs(FRIEND);
    assert.equal((await run(earlier?shared.addApprovedFlightToLogbook(request):shared.signAndAddInstructorParticipation(request,fields()))).redirectTo,"/connections?signed=disconnected");
    assert.equal(psql(`SELECT COUNT(*) FROM flight_source_provenance WHERE source_flight_id=${source}`),"0");
  }
  const page=(query:Record<string,string>)=>renderPage("app/(protected)/connections/page.tsx",query);
  assert.ok((await page({signed:"disconnected"})).includes(RECORDED));
  assert.doesNotMatch(await page({signed:"disconnected"}),/Nothing was added or signed/);
  assert.match(await page({unavailable:"1"}),/Nothing was added or signed/);
});

test("an earlier approval request is not signed once the connection is removed",{skip:!enabled},async()=>{
  connection("accepted",["instructor","student"]);
  const source=certifiedFlight("DUAL"),approval=legacyApproval(source,"pending"),gate=await invite(certifiedFlight(),"OBSERVER");
  const [approve,remove]=await Promise.all([worker(FRIEND,"app/(protected)/flights/instructor-actions.ts","approveInstructorFlight",[approval,{form:{confirm:"approve"}}]),worker(SHARER,LINKS,"removeConnection",[{form:{connection_id:String(LINK)}}])]);
  const release=await hold(`SELECT id FROM flight_participations WHERE id=${gate} FOR UPDATE`);
  remove.start();await waiting(1);approve.start();await waiting(2);release();
  await remove.done();await approve.done();
  assert.equal(status("instructor_flight_approvals",approval),"cancelled");
  assert.equal(psql(`SELECT COUNT(*) FROM flight_verifications WHERE flight_id=${source}`),"0");
});

test("when an answer comes first, the copy or signature is complete before the connection ends",{skip:!enabled},async()=>{
  for(const role of ROLES){
    connection("accepted");
    psql(`DELETE FROM aircraft WHERE user_id=${FRIEND}`);
    const source=certifiedFlight("PIC",AIRCRAFT.MP),request=await invite(source,role);
    const [answer,remove]=await Promise.all([worker(FRIEND,SHARED,role==="INSTRUCTOR"?"signAndAddInstructorParticipation":"acceptSharedFlight",role==="INSTRUCTOR"?[request,{form:{}}]:[request]),worker(SHARER,LINKS,"removeConnection",[{form:{connection_id:String(LINK)}}])]);
    const release=await hold(`SELECT pg_advisory_xact_lock(hashtextextended('aircraft-add:${FRIEND}',0))`);
    answer.start();await waiting(1);
    remove.start();await waiting(2);
    release();
    const copy=flightIdOf(await answer.done());await remove.done();
    assert.equal(status("pilot_connections",LINK),"cancelled",role);
    assert.ok(copy,role);
    assert.deepEqual([status("flight_participations",request),Number(psql(`SELECT participant_flight_id FROM flight_participations WHERE id=${request}`))],["accepted",copy],role);
  }
});

test("adding the same shared flight twice at once gives one copy and one aircraft",{skip:!enabled},async()=>{
  psql(`DELETE FROM aircraft WHERE user_id=${FRIEND}`);
  const source=certifiedFlight(),request=await invite(source,"OBSERVER");
  const answers=await Promise.all([1,2].map(()=>worker(FRIEND,SHARED,"acceptSharedFlight",[request])));
  const release=await hold(`SELECT pg_advisory_xact_lock(hashtextextended('aircraft-add:${FRIEND}',0))`);
  for(const answer of answers)answer.start();
  await waiting(2);release();
  const copies=new Set((await Promise.all(answers.map(answer=>answer.done()))).map(flightIdOf));
  assert.equal(copies.size,1);assert.ok([...copies][0]);
  assert.equal(psql(`SELECT COUNT(*) FROM aircraft WHERE user_id=${FRIEND}`),"1");
});
