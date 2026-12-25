import assert from "node:assert/strict";
import { spawn,spawnSync,type ChildProcess } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { afterEach,before,beforeEach,test } from "node:test";
import { useComponentModules } from "./render-page.ts";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";

// Two tabs or two devices with the same record open, and a save that is sent twice. An older copy must
// never replace a newer one, a refusal must leave the record exactly as it was, and a repeated save
// must not add a second record. Overlapping saves run as real actions in their own processes.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,OTHER=9002;
const FLIGHTS="app/(protected)/flights/actions.ts",CERTIFICATION="app/(protected)/flights/certification-actions.ts",AIRCRAFT="app/(protected)/database/actions.ts",PROFILE="app/(protected)/profile/actions.ts",APPEARANCE="app/(protected)/profile/appearance-actions.ts",RECENCY="app/(protected)/credentials/recency-actions.ts",TRAINING="app/(protected)/credentials/aircraft-actions.ts",FSTD="app/(protected)/fstd/actions.ts";
type State={error?:string;success?:string;stale?:boolean;version?:string;redirectTo?:string;ok?:boolean;message?:string};
type Fields=Record<string,string>;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
/** Runs a real action in this process. */
async function act(file:string,name:string,...args:unknown[]):Promise<State>{
  const module=await importServerModule<Record<string,(...input:unknown[])=>Promise<State|undefined>>>(file);
  const input=args.map(value=>{
    const fields=(value as {form?:Fields}|null)?.form;if(!fields)return value;
    const form=new FormData();for(const [key,item] of Object.entries(fields))form.set(key,item);return form;
  });
  return actionResult(module[name](...input).then(state=>state??{}));
}
const sessions=new Set<ChildProcess>();
afterEach(()=>{for(const child of sessions)child.kill();sessions.clear()});
async function worker(file:string,name:string,...args:unknown[]){
  const child=spawn(process.execPath,["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON","--experimental-strip-types",path.join(import.meta.dirname,"action-worker.ts"),String(PILOT),file,name,JSON.stringify(args)],{stdio:["pipe","pipe","inherit"],env:process.env});
  sessions.add(child);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value,"ready");
  return{start:()=>{child.stdin.write("go\n")},done:async()=>JSON.parse((await lines.next()).value as string) as State};
}
/** Holds a row in its own session, so that both actions have read the record before either can write it. */
async function hold(statement:string){
  const child=spawn("psql",["-d",databaseUrl,"-X","-qAt","-v","ON_ERROR_STOP=1"],{stdio:["pipe","pipe","inherit"]});
  sessions.add(child);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  child.stdin.write(`BEGIN;${statement};SELECT 'held';\n`);
  while((await lines.next()).value!=="held");
  return()=>{child.stdin.end("COMMIT;\n")};
}
async function waiting(expected:number){
  for(let attempt=0;attempt<200;attempt+=1){
    if(Number(psql("SELECT COUNT(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"))>=expected)return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail(`${expected} sessions did not wait for the held row`);
}
/** Runs two actions that both wait for the held row, and returns their results in start order. */
async function together(lock:string,first:Awaited<ReturnType<typeof worker>>,second:Awaited<ReturnType<typeof worker>>){
  const release=await hold(lock);
  first.start();await waiting(1);second.start();await waiting(2);release();
  return[await first.done(),await second.done()];
}

let day=0,DAY="2026-05-01";
const flight=(values:Fields={}):Fields=>({date:DAY,registration:"OK-EDIT",aircraftType:"B23",evidence:"EASA",aircraftClass:"SEP",regulatoryCategory:"AEROPLANE",role:"PIC",departure:"LKLT",arrival:"LKPR",
  offBlock:"08:00",takeoff:"08:05",landing:"08:55",onBlock:"09:00",landingsDay:"1",landingsNight:"0",movementEvidenceRecorded:"no",operationType:"SP",engineType:"SE",nightTime:"0:00",ifrTime:"0:00",billingBasis:"",billingShare:"1",note:"",intent:"draft",...values});
async function draft(values:Fields={}){
  const saved=await act(FLIGHTS,"createFlight",{},{form:flight(values)});
  assert.ok(saved.redirectTo,JSON.stringify(saved));
  return Number(psql(`SELECT MAX(id) FROM flights WHERE user_id=${PILOT}`));
}
const opened=(id:number)=>({
  rowVersion:psql(`SELECT xmin::text FROM flights WHERE id=${id}`),
  expensesVersion:psql(`SELECT COALESCE(string_agg(id::text,',' ORDER BY id),'') FROM flight_expenses WHERE flight_id=${id}`),
});
const note=(id:number)=>psql(`SELECT note FROM flights WHERE id=${id}`);
const expense=(label:string):Fields=>({expenseCategory:"OTHER",expenseLabel:label,expenseAmount:"10",expenseCurrency:"EUR",expenseEncoding:"iso_minor_units"});
const expenses=(id:number)=>psql(`SELECT string_agg(label,',' ORDER BY id) FROM flight_expenses WHERE flight_id=${id}`);
const preferences=()=>JSON.parse(psql(`SELECT preferences_json::text FROM user_settings WHERE user_id=${PILOT}`)) as Record<string,unknown>;

before(()=>{
  if(!enabled)return;
  bootstrapProductionSchema();
  useComponentModules();
  psql(`INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,default_price_per_hour,active) VALUES
    (${PILOT},'OK-EDIT','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','EASA','PIC','',0,1)`);
});
beforeEach(()=>{if(!enabled)return;actAs(PILOT);DAY=new Date(Date.UTC(2026,4,1+day++)).toISOString().slice(0,10)});

test("an edit based on an older copy of the flight is refused and changes nothing",{skip:!enabled},async()=>{
  const id=await draft({note:"first",...expense("Fuel")}),stale=opened(id);
  const newer=await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"newer",...expense("Landing fee"),...stale})});
  assert.equal(newer.error,undefined);
  const before=psql(`SELECT row_to_json(f)::text FROM flights f WHERE id=${id}`);
  const refused=await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"older copy",arrival:"LKTB",...expense("Lost"),...stale})});
  assert.equal(refused.stale,true);
  assert.match(refused.error??"",/changed/i);
  assert.equal(psql(`SELECT row_to_json(f)::text FROM flights f WHERE id=${id}`),before);
  assert.equal(expenses(id),"Landing fee");
  // Certifying from the older copy is the same lost update, so nothing is certified either.
  assert.equal((await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"older copy",intent:"certify",...stale})})).stale,true);
  assert.equal(psql(`SELECT certified_at IS NULL FROM flights WHERE id=${id}`),"t");
});

test("an edit that does not say which copy it is based on is refused",{skip:!enabled},async()=>{
  const id=await draft({note:"kept"});
  assert.ok((await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"unknown copy"})})).error);
  assert.ok((await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"unknown copy",rowVersion:opened(id).rowVersion})})).error,"the expenses it would replace are unknown");
  assert.equal(note(id),"kept");
});

test("the same open form can be saved again with the version the save returned",{skip:!enabled},async()=>{
  const id=await draft(),first=await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"one",...expense("Fuel"),...opened(id)})}),current=opened(id);
  assert.deepEqual({rowVersion:(first as Fields).rowVersion,expensesVersion:(first as Fields).expensesVersion},current);
  assert.equal((await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"two",...current})})).error,undefined);
  assert.equal(note(id),"two");
});

test("of two overlapping edits of one flight exactly one is saved",{skip:!enabled},async()=>{
  const id=await draft(),version=opened(id);
  const [a,b]=await Promise.all(["tab A","tab B"].map(value=>worker(FLIGHTS,"updateFlight",id,{},{form:flight({note:value,...version})})));
  const results=await together(`SELECT id FROM flights WHERE id=${id} FOR UPDATE`,a,b),saved=results.findIndex(item=>!item.error);
  assert.equal(results.filter(item=>!item.error).length,1,JSON.stringify(results));
  assert.equal(results[1-saved].stale,true);
  assert.equal(note(id),["tab A","tab B"][saved]);
});

test("expenses saved elsewhere are not replaced, neither by the expense panel nor by the flight form",{skip:!enabled},async()=>{
  const id=await draft(expense("Fuel")),stale=opened(id);
  assert.equal((await act(FLIGHTS,"saveFlightExpenses",id,{},{form:{...expense("Newer"),expensesVersion:stale.expensesVersion}})).error,undefined);
  const refused=await act(FLIGHTS,"saveFlightExpenses",id,{},{form:{...expense("Older"),expensesVersion:stale.expensesVersion}});
  assert.equal(refused.stale,true);
  assert.equal((await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"x",...expense("Older"),...stale})})).stale,true);
  assert.equal(expenses(id),"Newer");
  const version={expensesVersion:opened(id).expensesVersion},[a,b]=await Promise.all(["A","B"].map(value=>worker(FLIGHTS,"saveFlightExpenses",id,{},{form:{...expense(value),...version}})));
  const results=await together(`SELECT id FROM flights WHERE id=${id} FOR UPDATE`,a,b);
  assert.deepEqual(results.map(item=>Boolean(item.stale)).sort(),[false,true]);
  assert.equal(expenses(id),["A","B"][results.findIndex(item=>!item.error)]);
});

test("a repeated save of a new flight adds it once and says that it is already in the logbook",{skip:!enabled},async()=>{
  const count=()=>psql(`SELECT COUNT(*) FROM flights WHERE user_id=${PILOT} AND date='${DAY}'`);
  // The first save succeeded but its answer never reached the pilot.
  const id=await draft({note:"retry"}),retry=await act(FLIGHTS,"createFlight",{},{form:flight({note:"retry"})});
  assert.equal(count(),"1");
  assert.match(retry.error??"",/already/);
  assert.equal((retry as {existingFlightId?:number}).existingFlightId,id);
  DAY=new Date(Date.parse(DAY)+30*86_400_000).toISOString().slice(0,10);
  const [a,b]=await Promise.all([0,1].map(()=>worker(FLIGHTS,"createFlight",{},{form:flight()})));
  a.start();b.start();
  const results=await Promise.all([a.done(),b.done()]);
  assert.equal(results.filter(item=>item.redirectTo).length,1,JSON.stringify(results));
  assert.equal(count(),"1");
});

test("a correction opens only on the certified revision that was shown, and only once",{skip:!enabled},async()=>{
  const id=await draft({intent:"certify"}),reason="Wrong arrival entered";
  const revision=()=>psql(`SELECT record_revision||'/'||(certified_at IS NOT NULL) FROM flights WHERE id=${id}`);
  assert.equal(revision(),"1/true");
  assert.ok((await act(CERTIFICATION,"startCertifiedCorrection",id,{form:{reason}})).error,"the shown revision is required");
  assert.ok((await act(CERTIFICATION,"startCertifiedCorrection",id,{form:{reason:"short",recordRevision:"1"}})).error);
  assert.equal(revision(),"1/true");
  const [a,b]=await Promise.all([0,1].map(()=>worker(CERTIFICATION,"startCertifiedCorrection",id,{form:{reason,recordRevision:"1"}})));
  await together(`SELECT id FROM flights WHERE id=${id} FOR UPDATE`,a,b);
  assert.equal(revision(),"2/false");
  assert.equal(psql(`SELECT COUNT(*) FROM flight_certified_revisions WHERE flight_id=${id}`),"1");
  const certified=await act(FLIGHTS,"updateFlight",id,{},{form:flight({arrival:"LKTB",intent:"certify",...opened(id)})});
  assert.match(certified.redirectTo??"",/certified=1/);
  // A tab that still shows revision 1 must not open a correction of revision 2.
  const stale=await act(CERTIFICATION,"startCertifiedCorrection",id,{form:{reason,recordRevision:"1"}});
  assert.equal(stale.stale,true);
  assert.equal(revision(),"2/true");
  assert.equal(psql(`SELECT COUNT(*) FROM flight_certified_revisions WHERE flight_id=${id}`),"1");
});

test("an aircraft profile edited elsewhere is not overwritten, but activating it is not a conflict",{skip:!enabled},async()=>{
  const id=psql(`SELECT id FROM aircraft WHERE user_id=${PILOT} AND registration='OK-EDIT'`);
  const {getDatabaseData}=await importServerModule<{getDatabaseData:(user:number)=>Promise<{aircraft:Array<Record<string,unknown>>}>}>("lib/data/database.ts");
  const version=async()=>String((await getDatabaseData(PILOT)).aircraft.find(item=>String(item.id)===id)?.row_version??"");
  const form=(value:string,rowVersion?:string):Fields=>({id,registration:"OK-EDIT",aircraft_type:"B23",aircraft_make:"BRM Aero",aircraft_model:"Bristell B23",aircraft_class:"SEP",regulatory_category:"AEROPLANE",evidence:"EASA",default_role:"PIC",note:value,...(rowVersion===undefined?{}:{rowVersion})});
  const stored=()=>psql(`SELECT COALESCE(note,'') FROM aircraft WHERE id=${id}`);
  const first=await version();
  await act(AIRCRAFT,"toggleAircraft",{form:{id}});await act(AIRCRAFT,"toggleAircraft",{form:{id}});
  const saved=await act(AIRCRAFT,"saveAircraftWithResult",{form:form("newer",first)});
  assert.equal(saved.ok,true,saved.message);
  assert.equal(saved.version,await version());
  for(const older of [first,undefined]){
    const refused=await act(AIRCRAFT,"saveAircraftWithResult",{form:form("older",older)});
    assert.equal(refused.ok,false);assert.equal(refused.stale,true);
  }
  assert.equal(stored(),"newer");
  const current=await version(),[a,b]=await Promise.all(["A","B"].map(value=>worker(AIRCRAFT,"saveAircraftWithResult",{form:form(value,current)})));
  const results=await together(`SELECT id FROM aircraft WHERE id=${id} FOR UPDATE`,a,b);
  assert.deepEqual(results.map(item=>Boolean(item.ok)).sort(),[false,true]);
  assert.equal(stored(),["A","B"][results.findIndex(item=>item.ok)]);
});

test("settings saved elsewhere are not overwritten and other preferences survive an overlapping save",{skip:!enabled},async()=>{
  const {accountSettingsVersion}=await importServerModule<{accountSettingsVersion:(user:number)=>Promise<string>}>("lib/data/user-preferences.ts");
  const form=(home_airport:string,rowVersion:string):Fields=>({display_name:"Browser Smoke Pilot",timezone:"Europe/Prague",currency:"CZK",home_airport,default_role:"PIC",default_evidence:"EASA",rowVersion});
  const home=()=>psql(`SELECT home_airport FROM user_settings WHERE user_id=${PILOT}`),first=await accountSettingsVersion(PILOT);
  assert.equal((await act(PROFILE,"saveAccountSettings",{form:form("LKPR",first)})).error,undefined);
  assert.equal((await act(PROFILE,"saveAccountSettings",{form:form("LKTB",first)})).stale,true);
  assert.equal(home(),"LKPR");
  const invalid=await act(PROFILE,"saveAccountSettings",{form:{...form("LKTB",await accountSettingsVersion(PILOT)),timezone:"+02:00"}});
  assert.match(invalid.error??"",/time zone/);assert.equal(invalid.redirectTo,undefined);
  // Appearance is saved from another control while the form is open: no conflict, and both values stay.
  const version=await accountSettingsVersion(PILOT),[a,b]=await Promise.all([worker(PROFILE,"saveAccountSettings",{form:form("LKMT",version)}),worker(APPEARANCE,"saveAppearance",{form:{appearance:"dark"}})]);
  const results=await together(`SELECT user_id FROM user_settings WHERE user_id=${PILOT} FOR UPDATE`,a,b);
  assert.deepEqual(results.map(item=>item.error),[undefined,undefined]);
  assert.equal(home(),"LKMT");
  assert.equal(preferences().appearance,"dark");assert.equal(preferences().default_evidence,"EASA");
});

test("overlapping preference changes of different kinds are all kept",{skip:!enabled},async()=>{
  psql(`UPDATE user_settings SET preferences_json='{}'::jsonb WHERE user_id=${PILOT}`);
  const rule=(label:string):Fields=>({label,window_days:"90",metric:"flights",target:"3",evidence:"ALL",aircraft_class:"",role:""});
  const [a,b]=await Promise.all([worker(RECENCY,"addRecencyRule",{form:rule("Club rule")}),worker(APPEARANCE,"saveAppearance",{form:{appearance:"light"}})]);
  await together(`SELECT user_id FROM user_settings WHERE user_id=${PILOT} FOR UPDATE`,a,b);
  const rules=()=>(preferences().recency_rules as Array<{label:string}>??[]).map(item=>item.label).sort();
  assert.deepEqual(rules(),["Club rule"]);assert.equal(preferences().appearance,"light");
  const [c,d]=await Promise.all(["Second","Third"].map(label=>worker(RECENCY,"addRecencyRule",{form:rule(label)})));
  await together(`SELECT user_id FROM user_settings WHERE user_id=${PILOT} FOR UPDATE`,c,d);
  assert.deepEqual(rules(),["Club rule","Second","Third"]);
});

test("licences, ratings, documents, training records and FSTD sessions refuse an older copy",{skip:!enabled},async()=>{
  const row=(table:string,id:string)=>psql(`SELECT xmin::text FROM ${table} WHERE id=${id}`),newest=(table:string)=>psql(`SELECT MAX(id) FROM ${table} WHERE user_id=${PILOT}`);
  const licence=(authority:string):Fields=>({licence_type:"PPL(A)",licence_number:"CZ.FCL.1",authority,country:"CZ",validity_mode:"unlimited",logbook_scope:"EASA",holder_address:authority});
  assert.equal((await act(PROFILE,"addPilotLicence",{form:licence("first")})).error,undefined);
  const licenceId=newest("pilot_licences"),rating=(reference:string):Fields=>({licence_id:licenceId,qualification_type:"SEP(LAND)",certificate_reference:reference,validity_mode:"date",valid_until:"2027-05-31"});
  assert.equal((await act(PROFILE,"addQualification",{form:rating("first")})).error,undefined);
  const ratingId=newest("pilot_qualifications"),document=(label:string):Fields=>({label,document_type:label,valid_until:"2027-05-31",validity_mode:"date",warning_days:"30"});
  assert.equal((await act(PROFILE,"addDocumentCredential",{form:document("first")})).error,undefined);
  const documentId=newest("user_expiries"),training=(aircraft_variant:string):Fields=>({training_kind:"differences",class_or_type:"SEP",aircraft_model:"B23",aircraft_variant,completed_on:"2026-01-10"});
  assert.equal((await act(TRAINING,"addAircraftQualification",{form:training("first")})).error,undefined);
  const trainingId=newest("pilot_qualifications"),session=(remarks:string):Fields=>({sessionDate:"2026-01-10",deviceType:"FNPT II",qualificationNumber:"Q1",totalTime:"1:30",instruction:"IR",remarks});
  assert.equal((await act(FSTD,"createFstdSession",{},{form:session("first")})).error,undefined);
  const sessionId=newest("fstd_sessions");
  const cases:Array<[string,string,string,string,(value:string)=>Fields,string]>=[
    ["pilot_licences",licenceId,PROFILE,"savePilotLicence",licence,"authority"],["pilot_qualifications",ratingId,PROFILE,"saveQualification",rating,"certificate_reference"],
    ["user_expiries",documentId,PROFILE,"saveDocumentCredential",document,"label"],["pilot_qualifications",trainingId,TRAINING,"saveAircraftQualification",training,"aircraft_variant"],["fstd_sessions",sessionId,FSTD,"updateFstdSession",session,"remarks"]];
  for(const [table,id,file,name,fields,column] of cases){
    const version=row(table,id),save=(value:string,rowVersion?:string)=>{const form={form:{...fields(value),id,...(rowVersion===undefined?{}:{rowVersion})}};return file===FSTD?act(file,name,{},form):act(file,name,form)};
    assert.equal((await save("newer",version)).error,undefined,name);
    for(const older of [version,undefined])assert.equal((await save("older",older)).stale,true,name);
    assert.equal(psql(`SELECT ${column} FROM ${table} WHERE id=${id}`),"newer",name);
  }
});

test("credential forms say what is missing instead of silently saving nothing",{skip:!enabled},async()=>{
  for(const [file,name,form] of [[PROFILE,"addPilotLicence",{licence_type:"",licence_number:"1"}],[PROFILE,"addQualification",{qualification_type:"IR(A)"}],[PROFILE,"addDocumentCredential",{document_type:"Medical",validity_mode:"date"}],[TRAINING,"addAircraftQualification",{class_or_type:"SEP"}],[RECENCY,"addRecencyEvidence",{date:"2999-01-01"}],[AIRCRAFT,"saveRate",{registration:"OK-EDIT",valid_from:"2026-01-01",currency:"EUR",price_per_hour:"abc"}]] as Array<[string,string,Fields]>)
    assert.ok((await act(file,name,{form})).error,name);
});

test("another pilot's records stay out of reach, whatever version is sent",{skip:!enabled},async()=>{
  const id=await draft({note:"mine"}),version=opened(id);
  actAs(OTHER);
  const refused=await act(FLIGHTS,"updateFlight",id,{},{form:flight({note:"foreign",...version})});
  assert.ok(refused.error);assert.notEqual(refused.stale,true,"a foreign flight is reported as not found");
  assert.ok((await act(FLIGHTS,"saveFlightExpenses",id,{},{form:{expensesVersion:""}})).error);
  assert.equal(note(id),"mine");
});

const SPL="app/(protected)/credentials/spl-actions.ts",HELICOPTER="app/(protected)/credentials/helicopter-actions.ts",BALLOON="app/(protected)/credentials/balloon-actions.ts";
const amount=(table:string)=>Number(psql(`SELECT COUNT(*) FROM ${table} WHERE user_id=${PILOT}`)),stored=(key:string)=>(preferences()[key] as unknown[]|undefined)?.length??0;
const evidence=(extra:Fields):Fields=>({date:"2026-02-01",signer:"Test Examiner",reference:"PC-1",note:"",...extra});
const proof=(extra:Fields)=>evidence({evidence_date:"2026-02-01",...extra});
const SESSION:Fields={sessionDate:"2026-02-11",deviceType:"FNPT II",qualificationNumber:"Q2",totalTime:"1:30",instruction:"IR",remarks:"twice"};
const TRAINING_RECORD:Fields={training_kind:"differences",class_or_type:"SEP",aircraft_model:"B23",aircraft_variant:"twice",completed_on:"2026-01-12"};
const DOCUMENT:Fields={label:"Twice",document_type:"Twice",valid_until:"2027-06-30",validity_mode:"date",warning_days:"30"};

test("an add that is repeated creates one record, and a different one is a second record",{skip:!enabled},async()=>{
  const cases:Array<[string,string,Fields,Fields,()=>number]>=[
    [FSTD,"createFstdSession",SESSION,{remarks:"second session"},()=>amount("fstd_sessions")],
    [PROFILE,"addDocumentCredential",DOCUMENT,{valid_until:"2028-06-30"},()=>amount("user_expiries")],
    [TRAINING,"addAircraftQualification",TRAINING_RECORD,{completed_on:"2026-01-13"},()=>amount("pilot_qualifications")],
    [SPL,"addSplProficiencyEvidence",proof({aircraft_context:"SAILPLANE"}),{evidence_date:"2026-02-02"},()=>amount("spl_recency_evidence")],
    [HELICOPTER,"addHelicopterProficiencyEvidence",proof({helicopter_type:"R44"}),{reference:"PC-2"},()=>amount("helicopter_recency_evidence")],
    [BALLOON,"addBalloonProficiencyEvidence",proof({balloon_class:"HOT_AIR_BALLOON",balloon_group:"A"}),{note:"other"},()=>amount("bpl_recency_evidence")],
    [RECENCY,"addRecencyRule",{label:"Twice",window_days:"90",metric:"flights",target:"3",evidence:"ALL",aircraft_class:"",role:""},{target:"4"},()=>stored("recency_rules")],
    [RECENCY,"addRecencyEvidence",evidence({kind:"LAPL_PROFICIENCY_CHECK",aircraft_class:"SEP",minutes:"60"}),{date:"2026-02-03"},()=>stored("recency_evidence")],
  ];
  for(const [file,name,values,other,count] of cases){
    const before=count(),add=(form:Fields)=>file===FSTD?act(file,name,{},{form}):act(file,name,{form});
    assert.equal((await add(values)).error,undefined,name);assert.equal(count(),before+1,name);
    const repeated=await add(values) as State&{success?:string;link?:{href:string}};
    assert.match(repeated.success??"",/already saved/,name);assert.ok(repeated.link?.href,name);assert.equal(count(),before+1,name);
    assert.doesNotMatch((await add({...values,...other}) as {success?:string}).success??"",/already saved/,name);assert.equal(count(),before+2,name);
  }
});

test("two identical adds at the same moment create one record",{skip:!enabled},async()=>{
  for(const [file,name,args,table] of [[FSTD,"createFstdSession",[{},{form:{...SESSION,remarks:"moment"}}],"fstd_sessions"],[PROFILE,"addDocumentCredential",[{form:{...DOCUMENT,label:"Moment",document_type:"Moment"}}],"user_expiries"]] as Array<[string,string,unknown[],string]>){
    const before=amount(table),[a,b]=await Promise.all([worker(file,name,...args),worker(file,name,...args)]);
    const results=await together(`SELECT pg_advisory_xact_lock(hashtextextended('record-add:${PILOT}',0))`,a,b) as Array<State&{success?:string}>;
    assert.equal(amount(table),before+1,name);assert.equal(results.filter(item=>/already saved/.test(item.success??"")).length,1,name);
  }
});

test("a repeated save of a flight without any time adds it once",{skip:!enabled},async()=>{
  const values=flight({offBlock:"",takeoff:"",landing:"",onBlock:""}),count=()=>Number(psql(`SELECT COUNT(*) FROM flights WHERE user_id=${PILOT} AND date='${DAY}'`));
  await act(FLIGHTS,"createFlight",{},{form:values});const first=count();
  await act(FLIGHTS,"createFlight",{},{form:values});assert.deepEqual([first,count()],[1,1]);
});

test("adding never changes a licence, rating or rate that is already in the list",{skip:!enabled},async()=>{
  type Answer=State&{success?:string};
  const licence:Fields={licence_type:"SPL",licence_number:"ADD-1",authority:"CAA",country:"CZ",validity_mode:"unlimited",logbook_scope:"EASA",holder_address:"Synthetic 1"};
  assert.equal((await act(PROFILE,"addPilotLicence",{form:licence})).error,undefined);
  const id=psql("SELECT id FROM pilot_licences WHERE licence_number='ADD-1'"),row=(table:string,where:string)=>psql(`SELECT row_to_json(t)::text||t.xmin::text FROM ${table} t WHERE ${where}`);
  const rating:Fields={licence_id:id,qualification_type:"TMG",certificate_reference:"R1",validity_mode:"date",valid_until:"2027-05-31"},rate:Fields={registration:"OK-EDIT",aircraft_type:"B23",valid_from:"2026-02-01",currency:"EUR",price_per_hour:"100",dry_price_per_hour:"",source:"Club"};
  assert.equal((await act(PROFILE,"addQualification",{form:rating})).error,undefined);assert.equal((await act(AIRCRAFT,"saveRate",{form:rate})).error,undefined);
  for(const [file,name,values,changed,table,where] of [
    [PROFILE,"addPilotLicence",licence,[{authority:"Other"},{holder_address:"Synthetic 2"}],"pilot_licences",`id=${id}`],
    [PROFILE,"addQualification",rating,[{valid_until:"2026-05-31"}],"pilot_qualifications",`licence_id=${id}`],
    [AIRCRAFT,"saveRate",rate,[{price_per_hour:"90"},{currency:"CZK"}],"rates",`user_id=${PILOT} AND registration='OK-EDIT' AND valid_from='2026-02-01'`]] as Array<[string,string,Fields,Fields[],string,string]>){
    const before=row(table,where),profiles=JSON.stringify(preferences().licence_profiles);
    assert.match((await act(file,name,{form:values}) as Answer).success??"",/already saved/,name);assert.equal(row(table,where),before,name);
    for(const change of changed){assert.match((await act(file,name,{form:{...values,...change}})).error??"",/already in/,name);assert.equal(row(table,where),before,name)}
    assert.equal(JSON.stringify(preferences().licence_profiles),profiles,name);
  }
  psql(`UPDATE pilot_licences SET active=FALSE WHERE id=${id}`);
  assert.equal((await act(PROFILE,"addPilotLicence",{form:{...licence,authority:"New"}})).error,undefined);
  assert.equal(psql(`SELECT authority||active::text FROM pilot_licences WHERE id=${id}`),"Newtrue","an archived licence comes back");
});

test("a flight is certified only in the version that was shown",{skip:!enabled},async()=>{
  const id=await draft({movementEvidenceRecorded:"yes",takeoffsDay:"1",approachesDay:"1",commander:"SELF"}),certified=()=>psql(`SELECT certified_at IS NOT NULL FROM flights WHERE id=${id}`),certify=(rowVersion?:string)=>act(CERTIFICATION,"certifyFlight",id,{form:{confirm:"certify",...(rowVersion?{rowVersion}:{})}});
  const shown=opened(id).rowVersion;psql(`UPDATE flights SET note='changed elsewhere' WHERE id=${id}`);
  for(const version of [shown,undefined]){const refused=await certify(version);assert.match(refused.error??"",/This flight changed since you opened it\. Review it again before certifying\./);assert.equal(refused.stale,true);assert.equal(certified(),"f")}
  // The edit is committed while the certification waits for the row.
  const seen=opened(id).rowVersion,running=await worker(CERTIFICATION,"certifyFlight",id,{form:{confirm:"certify",rowVersion:seen}}),release=await hold(`UPDATE flights SET note='during' WHERE id=${id}`);
  running.start();await waiting(1);release();assert.equal((await running.done()).stale,true);assert.equal(certified(),"f");
  // A locked draft: an old version does not even unlock it, the shown one certifies it.
  psql(`UPDATE flights SET locked_at=NOW(),locked_by_user_id=${PILOT} WHERE id=${id}`);
  assert.equal((await certify(seen)).stale,true);assert.equal(psql(`SELECT locked_at IS NOT NULL FROM flights WHERE id=${id}`),"t");
  const done=await certify(opened(id).rowVersion);assert.equal(done.error,undefined);assert.equal(certified(),"t");
});

test("an FSTD session is certified only in the version that was shown, and its hash matches",{skip:!enabled},async()=>{
  assert.equal((await act(FSTD,"createFstdSession",{},{form:{...SESSION,remarks:"certify"}})).error,undefined);
  const id=psql(`SELECT MAX(id) FROM fstd_sessions WHERE user_id=${PILOT}`),version=()=>psql(`SELECT xmin::text FROM fstd_sessions WHERE id=${id}`),form=(rowVersion?:string)=>({form:{id,confirm:"certify",...(rowVersion?{rowVersion}:{})}}),certified=()=>psql(`SELECT certified_at IS NOT NULL FROM fstd_sessions WHERE id=${id}`);
  const shown=version(),running=await worker(FSTD,"certifyFstdSession",form(shown)),release=await hold(`UPDATE fstd_sessions SET total_minutes=300 WHERE id=${id}`);
  running.start();await waiting(1);release();
  assert.equal((await running.done()).stale,true);assert.equal(certified(),"f");
  for(const old of [shown,undefined])assert.match((await act(FSTD,"certifyFstdSession",form(old))).error??"",/changed since you opened it/);
  assert.equal(certified(),"f");assert.equal((await act(FSTD,"certifyFstdSession",form(version()))).error,undefined);assert.equal(certified(),"t");
  const {fstdCertificationHash}=await importServerModule<{fstdCertificationHash:(row:Record<string,unknown>,user:number,version:number)=>string}>("lib/certification-integrity.ts");
  const row=JSON.parse(psql(`SELECT row_to_json(t)::text FROM (SELECT id,session_date::text,device_type,qualification_number,instruction,total_minutes,remarks,certification_version,record_revision,correction_reason,certification_hash FROM fstd_sessions WHERE id=${id}) t`)) as Record<string,unknown>;
  assert.equal(fstdCertificationHash(row,PILOT,2),row.certification_hash);assert.equal(row.total_minutes,300);
  const correct=(recordRevision?:string)=>act(FSTD,"startFstdCorrection",{form:{id,reason:"Wrong total time entered",...(recordRevision?{recordRevision}:{})}});
  for(const wrong of ["2",undefined]){assert.ok((await correct(wrong)).error);assert.equal(certified(),"t")}
  assert.equal((await correct("1")).error,undefined);assert.equal(certified(),"f");
});

test("settings are saved when an appearance change is written first",{skip:!enabled},async()=>{
  const {accountSettingsVersion}=await importServerModule<{accountSettingsVersion:(user:number)=>Promise<string>}>("lib/data/user-preferences.ts"),rowVersion=await accountSettingsVersion(PILOT);
  const [appearance,settings]=await Promise.all([worker(APPEARANCE,"saveAppearance",{form:{appearance:"dark"}}),worker(PROFILE,"saveAccountSettings",{form:{display_name:"Browser Smoke Pilot",timezone:"Europe/Prague",currency:"CZK",home_airport:"LKKU",default_role:"PIC",default_evidence:"EASA",rowVersion}})]);
  const results=await together(`SELECT user_id FROM user_settings WHERE user_id=${PILOT} FOR UPDATE`,appearance,settings);
  assert.deepEqual(results.map(item=>item.error),[undefined,undefined]);
  assert.equal(psql(`SELECT home_airport FROM user_settings WHERE user_id=${PILOT}`),"LKKU");assert.equal(preferences().appearance,"dark");assert.equal(preferences().default_evidence,"EASA");
});

test("eight simultaneous preference changes are all kept",{skip:!enabled},async()=>{
  psql(`UPDATE user_settings SET preferences_json='{}'::jsonb WHERE user_id=${PILOT}`);
  const labels=[1,2,3,4,5,6,7,8].map(item=>`Rule ${item}`),writers=await Promise.all(labels.map(label=>worker(RECENCY,"addRecencyRule",{form:{label,window_days:"90",metric:"flights",target:"3",evidence:"ALL",aircraft_class:"",role:""}})));
  const release=await hold(`SELECT user_id FROM user_settings WHERE user_id=${PILOT} FOR UPDATE`);
  for(const writer of writers)writer.start();await waiting(8);release();
  assert.deepEqual((await Promise.all(writers.map(writer=>writer.done()))).map(item=>item.error),labels.map(()=>undefined));
  assert.deepEqual((preferences().recency_rules as Array<{label:string}>).map(item=>item.label).sort(),labels);
});

test("the structured details of a rating refuse an older copy",{skip:!enabled},async()=>{
  const id=psql(`SELECT MAX(id) FROM pilot_qualifications WHERE user_id=${PILOT} AND active IS TRUE`),version=()=>psql(`SELECT xmin::text FROM pilot_qualifications WHERE id=${id}`);
  const row=()=>psql(`SELECT to_jsonb(t)::text FROM pilot_qualifications t WHERE id=${id}`),save=(rowVersion?:string)=>act("app/(protected)/credentials/qualification-actions.ts","saveQualificationStructure",{form:{id,category:"CLASS",structured_class:"TMG",...(rowVersion?{rowVersion}:{})}});
  const old=version();psql(`UPDATE pilot_qualifications SET notes='changed elsewhere' WHERE id=${id}`);
  const before=row();for(const refused of [old,undefined]){assert.equal((await save(refused)).stale,true);assert.equal(row(),before)}
  assert.equal((await save(version())).error,undefined);
});

test("expenses saved from the panel while a flight edit runs are not lost",{skip:!enabled},async()=>{
  const id=await draft({note:"before"}),version=opened(id);
  const [panel,edit]=await Promise.all([worker(FLIGHTS,"saveFlightExpenses",id,{},{form:{...expense("Panel"),expensesVersion:version.expensesVersion}}),worker(FLIGHTS,"updateFlight",id,{},{form:flight({note:"edit",...expense("Edit"),...version})})]);
  const [saved,refused]=await together(`SELECT id FROM flights WHERE id=${id} FOR UPDATE`,panel,edit);
  assert.equal(saved.error,undefined);assert.equal(refused.stale,true);
  assert.equal(expenses(id),"Panel");assert.equal(note(id),"before");
});
