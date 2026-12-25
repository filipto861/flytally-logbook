import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { before,test } from "node:test";
import { DATABASE_MIGRATIONS } from "../../lib/migration-plan.ts";
import { bootstrapProductionSchema } from "./server-modules.ts";

// Guards the shared test fixture itself. bootstrapProductionSchema() must hand every other
// test the schema that the runtime builds: pre-v1 base tables, then the real migrations and
// feature gates. These checks read pg_catalog and use the protections, so a fixture that only
// marks migrations as applied fails here.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const root=path.resolve(import.meta.dirname,"../..");
const PILOT=9001,INSTRUCTOR=9002;

function run(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",env:{...process.env,PGCONNECT_TIMEOUT:"5"}});
  if(result.error)throw result.error;
  return result;
}
function psql(statement:string){
  const result=run(statement);
  assert.equal(result.status,0,`PostgreSQL command failed:\n${result.stderr||result.stdout}`);
  return String(result.stdout??"").trim();
}
const lines=(statement:string)=>psql(statement).split("\n").filter(Boolean);
function refused(statement:string,reason:RegExp){
  const result=run(statement);
  assert.notEqual(result.status,0,`expected a refusal: ${statement}`);
  assert.match(String(result.stderr),reason);
}
/** Columns, predicate included, of every unique index on a table: "(a, b)" or "(a) WHERE (...)". */
const uniqueKeys=(table:string)=>lines(`SELECT regexp_replace(indexdef,'^.* USING btree ','') FROM pg_indexes WHERE schemaname='public' AND tablename='${table}' AND indexdef LIKE 'CREATE UNIQUE%'`);
const triggers=(schema:string)=>lines(`SELECT c.relname||'.'||t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND n.nspname='${schema}' ORDER BY 1`);
const tables=(schema:string)=>lines(`SELECT tablename FROM pg_tables WHERE schemaname='${schema}' ORDER BY 1`);

let next=9600;
function flight(columns:Record<string,string|number>={}){
  const id=++next;
  const all:Record<string,string|number>={date:"2026-10-20",evidence:"EASA",registration:`OK-S${id}`,aircraft_class:"SEP",regulatory_category:"AEROPLANE",role:"PIC",starts:1,...columns};
  psql(`INSERT INTO flights(id,user_id,${Object.keys(all).join(",")}) VALUES(${id},${PILOT},${Object.values(all).map(v=>typeof v==="number"?v:`'${v.replaceAll("'","''")}'`).join(",")})`);
  return id;
}

before(()=>{
  if(!enabled)return;
  assert.ok(databaseUrl,"DATABASE_URL is required");
  bootstrapProductionSchema();
});

test("every registered migration and feature gate really ran",{skip:!enabled},()=>{
  assert.deepEqual(lines("SELECT version||':'||name FROM flytally_schema_migrations ORDER BY version"),DATABASE_MIGRATIONS.map(item=>`${item.version}:${item.name}`));
  // The gate keys come from the modules that lib/runtime-schema.ts imports, not from a copy.
  const modules=[...readFileSync(path.join(root,"lib/runtime-schema.ts"),"utf8").matchAll(/from "@\/(lib\/[^"]+)"/g)].map(match=>match[1]).filter(file=>file!=="lib/db-optimization");
  const keys=modules.map(file=>readFileSync(path.join(root,`${file}.ts`),"utf8").match(/const MIGRATION_KEY="([^"]+)"/)?.[1]);
  assert.equal(keys.length,15);
  assert.deepEqual(lines("SELECT migration_key FROM flytally_feature_migrations ORDER BY migration_key COLLATE \"C\""),keys.slice().sort());
});

test("the reconstructed base holds only tables older than v1, so the rest is built by the runtime",{skip:!enabled},()=>{
  psql(`CREATE SCHEMA base_only;SET search_path=base_only;\n${readFileSync(path.join(root,"tooling/legacy-base-schema.sql"),"utf8")}`);
  try{
    assert.deepEqual(tables("base_only"),["aircraft","airports","flight_tracks","flights","rates","track_points","user_credentials","user_expiries","user_settings","users"]);
    assert.deepEqual(triggers("base_only"),[]);
    assert.equal(psql("SELECT COUNT(*) FROM pg_proc WHERE pronamespace='base_only'::regnamespace"),"0");
    // Nothing in the base repeats a column that the runtime adds with ADD COLUMN IF NOT EXISTS,
    // which would silently win over the real definition.
    const runtime=["lib/db-optimization.ts",...[...readFileSync(path.join(root,"lib/runtime-schema.ts"),"utf8").matchAll(/from "@\/(lib\/[^"]+)"/g)].map(match=>`${match[1]}.ts`)]
      .map(file=>readFileSync(path.join(root,file),"utf8")).join("\n");
    const added=new Set([...runtime.matchAll(/ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/g)].map(match=>`${match[1]}.${match[2]}`));
    assert.ok(added.has("flights.purpose_code"));
    const base=lines("SELECT table_name||'.'||column_name FROM information_schema.columns WHERE table_schema='base_only'");
    assert.deepEqual(base.filter(column=>added.has(column)),[]);
  }finally{psql("DROP SCHEMA base_only CASCADE")}
});

test("the catalog has the runtime's triggers, unique keys, tables and columns",{skip:!enabled},()=>{
  const found=triggers("public");
  for(const name of [
    "flights.trg_flytally_sync_flight_purpose","flights.trg_logbook_audit_flight_change","flights.trg_logbook_protect_locked_flight",
    "flights.trg_logbook_snapshot_aircraft_identity","flights.trg_logbook_prevent_voided_flight_id_reuse",
    "fstd_sessions.trg_logbook_protect_certified_fstd","pilot_licences.trg_flytally_normalize_licence_type",
  ])assert.ok(found.includes(name),`missing trigger ${name}`);

  const keys:Record<string,string>={
    flight_verifications:"(flight_id, record_revision, signer_user_id, verification_role)",
    instructor_flight_approvals:"(flight_id, record_revision)",
    flight_participations:"(source_flight_id, source_revision, participant_user_id)",
    users:"(lower(btrim(email)))",
    airports:"(user_id, ident)",aircraft:"(user_id, registration)",rates:"(user_id, registration, valid_from)",
    user_notifications:"(user_id, dedupe_key)",
  };
  for(const [table,key] of Object.entries(keys))assert.ok(uniqueKeys(table).includes(key),`${table} lacks ${key}: ${uniqueKeys(table).join("; ")}`);
  assert.ok(uniqueKeys("pilot_connections").some(key=>/^\(LEAST\(.*GREATEST\(.* WHERE .*'pending'.*'accepted'/.test(key)),"one active connection per pair");

  const present=tables("public");
  for(const table of ["auth_identities","auth_invites","auth_password_resets","account_entitlements","aircraft_photos","aircraft_profile_shares","connection_audit_log","flight_connected_crew","flight_expenses","push_subscriptions","spl_recency_evidence","helicopter_recency_evidence","bpl_recency_evidence"])assert.ok(present.includes(table),`missing table ${table}`);
  const columns=new Set(lines("SELECT table_name||'.'||column_name FROM information_schema.columns WHERE table_schema='public'"));
  for(const column of [
    "flight_participations.approval_id","flight_participations.pic_commander_basis","pilot_connections.revoked_at","aircraft_profile_shares.source_aircraft_id",
    "aircraft_photos.image_base64","airports.elevation_ft","aircraft.part_fcl_credit_class","aircraft.default_operation_type","aircraft.default_engine_type",
    "fstd_sessions.record_revision","fstd_sessions.correction_reason","fstd_sessions.correction_opened_at","fstd_sessions.correction_opened_by_user_id",
    "user_credentials.created_at","user_expiries.created_at","user_expiries.updated_at","pilot_qualifications.qualification_family",
  ])assert.ok(columns.has(column),`missing column ${column}`);
  // 61 columns at v20 (see tests/v380-trash-restore-v20-column-coverage.test.ts) plus three for exact currency.
  assert.equal([...columns].filter(column=>column.startsWith("flights.")).length,64);
  assert.equal(psql("INSERT INTO users(email,display_name) VALUES('sequence@example.test','Sequence') RETURNING (id>0)::text"),"true","new accounts get an id");
});

test("the purpose trigger runs on save",{skip:!enabled},()=>{
  const purpose=(id:number)=>psql(`SELECT purpose_code FROM flights WHERE id=${id}`);
  const refresher=flight({role:"DUAL",instructor:"Browser Friend",task:"FCL.740.A refresher training",purpose_code:""});
  assert.equal(purpose(refresher),"SEP_TMG_FCL740A_REFRESHER");
  // KNOWN PRODUCT BUG, asserted as it behaves today: the trigger from lib/v148-schema.ts does not
  // know the SPL, BPL and LAPL(H) codes and erases them, so this training never reaches recency.
  // Package C3 fixes the trigger and must then change these expectations to keep the code.
  for(const [code,category] of [["SPL_SFCL160_TRAINING","SAILPLANE"],["BPL_BFCL160_TRAINING","BALLOON"],["LAPL_H_FCL140H_REFRESHER","HELICOPTER"]]){
    const id=flight({role:"DUAL",instructor:"Browser Friend",regulatory_category:category,purpose_code:code});
    assert.equal(purpose(id),"",code);
    psql(`UPDATE flights SET purpose_code='${code}' WHERE id=${id}`);
    assert.equal(purpose(id),"",code);
  }
});

test("flight changes are audited and certified FSTD sessions are protected",{skip:!enabled},()=>{
  const id=flight();
  psql(`UPDATE flights SET arrival='LKVO' WHERE id=${id};DELETE FROM flights WHERE id=${id}`);
  assert.deepEqual(lines(`SELECT action FROM flight_audit_log WHERE flight_id=${id} ORDER BY id`),["created","updated","deleted"]);
  psql(`INSERT INTO fstd_sessions(id,user_id,session_date,device_type,total_minutes,certified_at,certification_hash) VALUES(9650,${PILOT},'2026-10-20','FNPT II',60,NOW(),'hash')`);
  refused("UPDATE fstd_sessions SET total_minutes=90 WHERE id=9650",/Certified FSTD session is immutable/);
  refused("DELETE FROM fstd_sessions WHERE id=9650",/Certified FSTD session cannot be deleted/);
});

test("licence names are normalised on save",{skip:!enabled},()=>{
  assert.equal(psql(`INSERT INTO pilot_licences(user_id,licence_type,licence_number,validity_mode) VALUES(${PILOT},'ppl a','CZ-1','unlimited') RETURNING licence_type`),"PPL(A)");
});

test("the instructor-signing upsert finds its conflict target",{skip:!enabled},()=>{
  // The conflict clause is taken from the two server actions that sign a flight.
  const id=flight({role:"DUAL"});
  for(const file of ["app/(protected)/flights/instructor-actions.ts","app/(protected)/flights/shared-actions.ts"]){
    const target=readFileSync(path.join(root,file),"utf8").match(/INSERT INTO flight_verifications\([\s\S]*?(ON CONFLICT\([^)]*\)) DO UPDATE/)?.[1];
    assert.ok(target,`${file} signs with an upsert`);
    psql(`INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,status,signed_at)
      VALUES(${id},${PILOT},${INSTRUCTOR},'INSTRUCTOR',1,'${path.basename(file)}','signed',NOW())
      ${target} DO UPDATE SET flight_hash=EXCLUDED.flight_hash`);
  }
  assert.equal(psql(`SELECT COUNT(*)||':'||MAX(flight_hash) FROM flight_verifications WHERE flight_id=${id}`),"1:shared-actions.ts");
});

test("duplicate accounts and duplicate active connections are refused",{skip:!enabled},()=>{
  refused("INSERT INTO users(email,display_name) VALUES(' Browser-Auth@Example.test ','Twin')",/idx_flytally_users_email_normalized/);
  refused(`INSERT INTO pilot_connections(requester_user_id,recipient_user_id,relationship,status) VALUES(${PILOT},${INSTRUCTOR},'pilot','pending')`,/idx_pilot_connections_active_pair/);
});
