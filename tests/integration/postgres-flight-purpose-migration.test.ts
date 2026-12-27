import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { before,test } from "node:test";
import { FLIGHT_PURPOSES } from "../../lib/flight-purpose.ts";
import { actAs,actionResult,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";

// v22: the trigger function on flights keeps every purpose code the application writes. The scripts
// are the ones production gets; they run here on a database put back to the state before v22.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const root=path.resolve(import.meta.dirname,"../..");
const PILOT=9001;
const FUNCTION="'public.flytally_sync_flight_purpose()'::regprocedure";

function run(args:string[],input?:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-w","-v","ON_ERROR_STOP=1",...args],{input,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  return result;
}
function psql(statement:string){
  const result=run(["-qAt"],statement);
  assert.equal(result.status,0,result.stderr||result.stdout);
  return String(result.stdout).trim();
}
const script=(step:string,database="flytally_currency_test",version=22)=>run(["-v",`expected_database=${database}`,"-f",path.join(root,`sql/migrations/v${version}-${step}.sql`)]);
function passes(step:string){
  const result=script(step);
  assert.equal(result.status,0,`${step}: ${result.stderr}`);
  return String(result.stdout);
}
function stops(step:string,reason:RegExp,database?:string){
  const before=state(),result=script(step,database);
  assert.notEqual(result.status,0,`${step} should have stopped`);
  assert.match(String(result.stderr),reason);
  assert.equal(state(),before,"nothing changed");
}
const state=()=>psql(`SELECT md5(prosrc)||(SELECT MAX(version) FROM flytally_schema_migrations) FROM pg_proc WHERE oid=${FUNCTION}`);
const flightsHash=()=>psql("SELECT md5(COALESCE(string_agg(f::text,'|' ORDER BY id),'')) FROM flights f");

let next=9800;
function flight(columns:Record<string,string>={}){
  const id=++next,all={date:"2026-10-20",evidence:"EASA",registration:`OK-P${id}`,aircraft_class:"SEP",regulatory_category:"AEROPLANE",role:"DUAL",instructor:"Browser Friend",task:"",purpose_code:"",...columns};
  psql(`INSERT INTO flights(id,user_id,${Object.keys(all).join(",")}) VALUES(${id},${PILOT},${Object.values(all).map(value=>`'${value}'`).join(",")})`);
  return id;
}
const stored=(id:number)=>psql(`SELECT purpose_code FROM flights WHERE id=${id}`);

/** Schema v23 came later: it is taken back with its own rollback script before v22 is, and applied again after it. */
function v23(step:"migrate"|"rollback"){
  const result=script(step,"flytally_currency_test",23);
  assert.equal(result.status,0,`v23 ${step}: ${result.stderr}`);
}

/** The database as production had it before v22: registry 21 and the function that the real v1.48 gate installs. */
async function installOldFunction(){
  if(psql("SELECT MAX(version) FROM flytally_schema_migrations")==="23")v23("rollback");
  psql("DELETE FROM flytally_schema_migrations WHERE version=22;DELETE FROM flytally_feature_migrations WHERE migration_key='v1.48-training-purpose-modularity'");
  const {ensureV148Schema}=await importServerModule<{ensureV148Schema:()=>Promise<void>}>("lib/v148-schema.ts");
  delete (globalThis as {__flytallyV148Schema?:unknown}).__flytallyV148Schema;
  await ensureV148Schema();
}

before(()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
});

test("every code of lib/flight-purpose.ts survives insert, update and an unrelated edit",{skip:!enabled},()=>{
  for(const {code} of FLIGHT_PURPOSES){
    const id=flight({purpose_code:code});
    assert.equal(stored(id),code);
    psql(`UPDATE flights SET purpose_code='${code}',task='Another task' WHERE id=${id};UPDATE flights SET note='x' WHERE id=${id}`);
    assert.equal(stored(id),code);
  }
  assert.equal(stored(flight({purpose_code:"AIRCRAFT_DIFFERENCES, spl_sfcl160_training"})),"SPL_SFCL160_TRAINING|AIRCRAFT_DIFFERENCES","a list keeps every code");
});

test("an unknown code is refused, and a code the role cannot have is cleared as before",{skip:!enabled},()=>{
  const id=flight({purpose_code:"SPL_SFCL160_TRAINING"});
  const refused=run(["-qAt"],`UPDATE flights SET purpose_code='FUTURE_CODE' WHERE id=${id}`);
  assert.notEqual(refused.status,0);
  assert.match(String(refused.stderr),/Unknown flight purpose code: FUTURE_CODE/);
  assert.equal(stored(id),"SPL_SFCL160_TRAINING");
  // The instructor's own copy of a shared training flight must not count as training received.
  assert.equal(stored(flight({role:"INSTRUCTOR",purpose_code:"SPL_SFCL160_TRAINING"})),"");
  assert.equal(stored(flight({role:"PIC",purpose_code:"AIRCRAFT_DIFFERENCES"})),"AIRCRAFT_DIFFERENCES");
  assert.equal(stored(flight({role:"PIC",instructor:"",purpose_code:"AIRCRAFT_DIFFERENCES"})),"");
});

test("a pilot saves a training flight, moves it to the Trash and gets it back with its code",{skip:!enabled},async()=>{
  const {deleteFlight}=await importServerModule<{deleteFlight:(id:number)=>Promise<object>}>("app/(protected)/flights/actions.ts"),{restoreDeletedFlightRecord}=await importServerModule<{restoreDeletedFlightRecord:(userId:number,id:number)=>Promise<{error?:string}>}>("lib/flight-trash.ts");
  actAs(PILOT);
  const id=flight({regulatory_category:"SAILPLANE",aircraft_class:"GLIDER",task:"SFCL.160 training flight",purpose_code:"SPL_SFCL160_TRAINING"});
  await actionResult(deleteFlight(id));
  assert.equal(psql(`SELECT COUNT(*) FROM flights WHERE id=${id}`),"0");
  assert.equal((await restoreDeletedFlightRecord(PILOT,Number(psql(`SELECT id FROM deleted_flights WHERE original_flight_id=${id}`)))).error,undefined);
  assert.equal(psql(`SELECT purpose_code FROM flights WHERE registration='OK-P${id}'`),"SPL_SFCL160_TRAINING");
});

test("the scripts bring a database with the old function to v22, and repeating them is harmless",{skip:!enabled},async()=>{
  await installOldFunction();
  assert.equal(stored(flight({purpose_code:"SPL_SFCL160_TRAINING",task:"SFCL.160 training flight"})),"","the old function erases the code");
  const before=flightsHash();
  assert.match(passes("preflight"),/OLD: v22 is needed[\s\S]*affected_certified \| affected_uncertified[^\d]*0 \|\s+1/);
  assert.match(passes("migrate"),/COMMIT/);
  assert.match(passes("postflight"),/v22 PASS/);
  const migrated=state();
  assert.equal(stored(flight({purpose_code:"SPL_SFCL160_TRAINING"})),"SPL_SFCL160_TRAINING");
  psql(`DELETE FROM flights WHERE id=${next}`);
  assert.match(passes("preflight"),/NEW: v22 is applied/);
  passes("migrate");passes("postflight");
  assert.equal(state(),migrated);
  assert.equal(flightsHash(),before,"no stored flight was changed");
});

test("the deployed application's four codes are stored alike by the old and the new function",{skip:!enabled},async()=>{
  const cases:Array<Record<string,string>>=[];
  for(const role of ["DUAL","PIC","INSTRUCTOR"])for(const instructor of ["Browser Friend",""])for(const {code,task} of FLIGHT_PURPOSES.filter(item=>["LAPL_FCL140A_REFRESHER","SEP_TMG_FCL740A_REFRESHER","AIRCRAFT_DIFFERENCES","AIRCRAFT_FAMILIARISATION"].includes(item.code)))
    for(const purpose_code of [code,""])for(const text of [task,`${task} · Circuits`])cases.push({role,instructor,purpose_code,task:text});
  cases.push({role:"DUAL",instructor:"",purpose_code:"",task:"Circuits"});
  const results=()=>cases.map(item=>stored(flight(item)));
  const current=results();
  await installOldFunction();
  assert.deepEqual(current,results());
  passes("migrate");
});

test("the application refuses to start on v21 or on a function that lacks a code",{skip:!enabled},async()=>{
  const {ensureDatabaseOptimizations}=await importServerModule<{ensureDatabaseOptimizations:()=>Promise<void>}>("lib/db-optimization.ts");
  const start=()=>{delete (globalThis as {__logbookOptimization?:unknown}).__logbookOptimization;return ensureDatabaseOptimizations()};
  const log=console.error;console.error=()=>{};
  try{
    v23("migrate");
    await start();
    await installOldFunction();
    await assert.rejects(start(),/v22 requires sql\/migrations\/v22-migrate\.sql/);
    assert.equal(psql("SELECT MAX(version) FROM flytally_schema_migrations"),"21","the runtime did not register it");
    psql("INSERT INTO flytally_schema_migrations(version,name) VALUES(22,'flight purpose codes preserved')");
    await assert.rejects(start(),/does not match the application: LAPL_H_FCL140H_REFRESHER, SPL_SFCL160_TRAINING, BPL_BFCL160_TRAINING/);
    stops("preflight",/partial state/);
    passes("migrate");
    await assert.rejects(start(),/v23 requires sql\/migrations\/v23-migrate\.sql/);
    v23("migrate");
    await start();
  }finally{console.error=log}
});

test("the scripts stop on a wrong database, a changed function, registry or trigger, and unknown stored codes",{skip:!enabled},async()=>{
  for(const step of ["preflight","migrate","postflight","rollback"])stops(step,/wrong database target/,"other");
  await installOldFunction();
  stops("postflight",/registry must be exactly 1 through 22/);
  const trash=psql(`INSERT INTO deleted_flights(user_id,original_flight_id,delete_token,flight_data,tracks_data) VALUES(${PILOT},1,'purpose-test','{"purpose_code":"FUTURE_CODE"}','[]') RETURNING id`);
  stops("preflight",/unknown purpose code is stored/);stops("migrate",/unknown purpose code is stored/);
  psql(`DELETE FROM deleted_flights WHERE id=${trash};ALTER TABLE flights DISABLE TRIGGER trg_flytally_sync_flight_purpose`);
  stops("migrate",/trigger or function missing, disabled or different/);
  psql("ALTER TABLE flights ENABLE TRIGGER trg_flytally_sync_flight_purpose;UPDATE flytally_schema_migrations SET name='other' WHERE version=7");
  stops("migrate",/registry must be exactly/);
  psql("UPDATE flytally_schema_migrations SET name='certified flight correction revisions' WHERE version=7");
  // Both older modules would put an old function back at the next start if their key were missing.
  for(const key of ["v1.32-integrity-foundation","v1.48-training-purpose-modularity"]){
    psql(`DELETE FROM flytally_feature_migrations WHERE migration_key='${key}'`);
    for(const step of ["preflight","migrate"])stops(step,/feature gate v1\.32 or v1\.48 has not run/);
    psql(`INSERT INTO flytally_feature_migrations(migration_key) VALUES('${key}')`);
  }
  const old=psql(`SELECT pg_get_functiondef(${FUNCTION})`);
  psql("CREATE OR REPLACE FUNCTION flytally_sync_flight_purpose() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$ LANGUAGE plpgsql");
  stops("migrate",/unexpected flytally_sync_flight_purpose\(\) body/);
  psql(old);
  passes("migrate");
});

test("the rollback script restores exactly the function from before v22",{skip:!enabled},async()=>{
  await installOldFunction();
  const old=state();
  passes("migrate");
  assert.notEqual(state(),old);
  passes("rollback");
  assert.equal(state(),old);
  passes("migrate");passes("postflight");
});
