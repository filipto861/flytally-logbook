import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { before,test } from "node:test";
import { SIGNATURE_HISTORY_TRIGGERS } from "../../lib/signature-history-schema.ts";
import { actAs,importServerModule } from "./server-modules.ts";
import { FRIEND,PILOT,THIRD,certifiedFlight,enabled,page,plain,prepare,psql,rows,tryPsql } from "./shared-flight-fixture.ts";

// v23: the scripts are the ones production gets. They run here on a database put back to v22, with
// signatures in every state that v22 can hold.
const databaseUrl=process.env.DATABASE_URL??"",root=path.resolve(import.meta.dirname,"../..");
const urlFor=(role:string)=>databaseUrl.replace("//flytally@",`//${role}@`);
const script=(step:string,database="flytally_currency_test",role="flytally")=>{
  const target=urlFor(role);
  return spawnSync("psql",["-d",target,"-X","-w","-v","ON_ERROR_STOP=1","-v",`expected_database=${database}`,"-f",path.join(root,`sql/migrations/v23-${step}.sql`)],{encoding:"utf8"});
};
function passes(step:string){
  const result=script(step);
  assert.equal(result.status,0,`${step}: ${result.stderr}`);
  return String(result.stdout);
}
const registry=()=>psql("SELECT MAX(version) FROM flytally_schema_migrations");
const parts=()=>psql(`SELECT (SELECT md5(prosrc) FROM pg_proc WHERE proname='logbook_protect_source_provenance')||(SELECT COUNT(*) FROM pg_trigger WHERE tgname=ANY('{${SIGNATURE_HISTORY_TRIGGERS.join(",")}}'))||COALESCE(to_regclass('public.flight_verification_history')::text,'')`);
function stops(step:string,reason:RegExp,database?:string){
  const state=[registry(),parts()],result=script(step,database);
  assert.notEqual(result.status,0,`${step} should have stopped`);
  assert.match(String(result.stderr),reason);
  assert.deepEqual([registry(),parts()],state,"nothing changed");
}
const content=(table:string)=>psql(`SELECT COUNT(*)||md5(COALESCE(string_agg(t::text,'|' ORDER BY id),'')) FROM ${table} t`);
const stored=()=>["flights","flight_verifications","flight_source_provenance","deleted_flights","voided_certified_flights","flight_participations"].map(content);
const STATE="verification_role,record_revision,flight_hash,payload_hash,credential_snapshot,server_signature,status,signed_at,revoked_at,revocation_reason,decision_note";

/** Exactly v22: the rollback script keeps the history as evidence, so the rest is removed here by hand. */
function backToV22(){
  if(registry()==="23")passes("rollback");
  psql(`DROP TRIGGER trg_flytally_record_verification_history ON flight_verifications;DROP TRIGGER trg_flytally_guard_shared_copy_restore ON deleted_flights;DROP TABLE flight_verification_history;
    DROP FUNCTION flytally_record_verification_history();DROP FUNCTION flytally_protect_verification_history();DROP FUNCTION flytally_guard_shared_copy_restore()`);
}
function verification(state:string,values:string,signer:number|null=FRIEND){
  const flight=certifiedFlight("DUAL");
  return Number(psql(`INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,payload_hash,credential_snapshot,server_signature,status,signed_at,revoked_at,revocation_reason)
    SELECT id,user_id,${signer??"NULL"},'INSTRUCTOR',1,certification_hash,certification_hash,'{"identity":"Browser Friend"}','signature-of-'||id,'${state}',${values} FROM flights WHERE id=${flight} RETURNING id`));
}

before(async()=>{if(enabled)await prepare()});

test("v23 gives every signature one migrated entry from its present state and changes no stored row",{skip:!enabled},async()=>{
  backToV22();
  assert.equal(registry(),"22");
  const signed=verification("signed","'2026-05-01 10:00Z',NULL,''"),revoked=verification("revoked","'2026-05-01 10:00Z','2026-05-02 10:00Z','Wrong exercise'"),pending=verification("pending","NULL,NULL,''"),inPerson=verification("signed","'2026-05-03 10:00Z',NULL,''",null);
  // Signed, revoked and signed again under v22: the last upsert erased the revocation.
  const again=verification("signed","'2026-05-01 10:00Z',NULL,''",THIRD);
  psql(`UPDATE flight_verifications SET status='revoked',revoked_at='2026-05-02 10:00Z',revocation_reason='Too early' WHERE id=${again};UPDATE flight_verifications SET status='signed',signed_at='2026-05-04 10:00Z',revoked_at=NULL,revocation_reason='' WHERE id=${again}`);
  const before=stored();
  assert.match(passes("preflight"),/OLD: v23 is needed/);
  assert.equal(registry(),"22","the preflight changes nothing");
  passes("migrate");assert.match(passes("postflight"),/v23 PASS/);
  assert.equal(registry(),"23");
  assert.deepEqual(stored(),before,"no stored row was rewritten");
  const entries=rows(`SELECT * FROM flight_verification_history ORDER BY id`);
  assert.deepEqual(entries.map(entry=>[entry.verification_id,entry.origin,entry.status]),[[signed,"migrated","signed"],[revoked,"migrated","revoked"],[pending,"migrated","pending"],[inPerson,"migrated","signed"],[again,"migrated","signed"]]);
  assert.equal(psql(`SELECT COUNT(*) FROM flight_verification_history h JOIN flight_verifications v ON v.id=h.verification_id AND v.flight_id=h.flight_id AND v.flight_user_id=h.flight_user_id AND v.signer_user_id IS NOT DISTINCT FROM h.signer_user_id WHERE (${STATE.split(",").map(name=>`h.${name}`)}) IS NOT DISTINCT FROM (${STATE.split(",").map(name=>`v.${name}`)})`),"5","each entry is the stored state");
  const last=entries.at(-1)!;assert.deepEqual([last.revoked_at,last.revocation_reason],[null,""],"the erased revocation is not invented");
  actAs(PILOT);assert.match(plain(await page("flights/[id]/audit",{id:String(last.flight_id)})),/State found when FlyTally began to keep this history\. An earlier revocation of the same signature may not be shown\./);
});

test("repeating the scripts adds nothing, also after new signatures and a rollback",{skip:!enabled},()=>{
  const entries=()=>content("flight_verification_history"),first=entries();
  assert.match(passes("preflight"),/NEW: v23 is applied/);passes("migrate");passes("postflight");
  assert.equal(entries(),first);
  const id=verification("signed","NOW(),NULL,''"),recorded=entries();
  assert.equal(psql(`SELECT origin FROM flight_verification_history WHERE verification_id=${id}`),"recorded");
  passes("migrate");assert.equal(entries(),recorded);
  assert.match(passes("rollback"),/v23 ROLLED BACK/);
  assert.equal(registry(),"22");assert.equal(entries(),recorded,"the evidence stays");
  psql(`UPDATE flight_verifications SET status='revoked',revoked_at=NOW(),revocation_reason='While rolled back' WHERE id=${id}`);
  assert.equal(psql(`SELECT string_agg(status||':'||origin,',' ORDER BY id) FROM flight_verification_history WHERE verification_id=${id}`),"signed:recorded,revoked:recorded");
  const kept=entries();
  passes("preflight");passes("migrate");passes("postflight");
  assert.equal(entries(),kept);
});

test("the scripts stop on a wrong database, registry or function and on a partial state",{skip:!enabled},()=>{
  for(const step of ["preflight","migrate","postflight","rollback"])stops(step,/wrong database target/,"other");
  psql("DELETE FROM flytally_schema_migrations WHERE version=23");
  for(const step of ["preflight","migrate"])stops(step,/registry and function disagree/);
  passesAfter("INSERT INTO flytally_schema_migrations(version,name) VALUES(23,'instructor signature history and removable shared copies')");
  psql("UPDATE flytally_schema_migrations SET name='other' WHERE version=22");stops("migrate",/registry must be/);
  passesAfter("UPDATE flytally_schema_migrations SET name='flight purpose codes preserved' WHERE version=22");
  psql("ALTER TABLE flight_verification_history DISABLE TRIGGER trg_flytally_protect_verification_history");stops("migrate",/differs from v23/);
  passesAfter("ALTER TABLE flight_verification_history ENABLE TRIGGER trg_flytally_protect_verification_history");
  passes("rollback");
  psql("DELETE FROM flytally_schema_migrations WHERE version=22");
  for(const step of ["preflight","migrate"])stops(step,/registry must be/);
  psql("INSERT INTO flytally_schema_migrations(version,name) VALUES(22,'flight purpose codes preserved')");
  passes("migrate");
});

test("the scripts run only as the owner of the tables, so that the application can write to the history",{skip:!enabled},()=>{
  const OWNER="flytally_test_owner",MEMBER="flytally_test_member";
  /** Every table, sequence and function of the application, as in production where one role owns all of them. */
  const giveTo=(role:string)=>psql(`DO $$ DECLARE item record; BEGIN
    FOR item IN SELECT oid::regclass::text name FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' LOOP EXECUTE format('ALTER TABLE %s OWNER TO ${role}',item.name); END LOOP;
    FOR item IN SELECT p.oid::regprocedure::text name FROM pg_proc p WHERE pronamespace='public'::regnamespace AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e') LOOP EXECUTE format('ALTER FUNCTION %s OWNER TO ${role}',item.name); END LOOP; END $$`);
  const as=(role:string,step:string)=>script(step,undefined,role);
  const refused=(role:string,step:string,reason:RegExp)=>{const result=as(role,step);assert.notEqual(result.status,0,`${step} as ${role}`);assert.match(String(result.stderr),reason)};
  backToV22();
  psql(`CREATE ROLE ${OWNER} LOGIN;CREATE ROLE ${MEMBER} LOGIN;GRANT ${OWNER} TO ${MEMBER};GRANT USAGE,CREATE ON SCHEMA public TO ${OWNER},${MEMBER}`);
  try{
    giveTo(OWNER);
    for(const step of ["preflight","migrate"])refused(MEMBER,step,/run this as the role that owns the tables \(flytally_test_owner\), not as flytally_test_member/);
    assert.equal(registry(),"22");assert.equal(psql("SELECT to_regclass('public.flight_verification_history') IS NULL"),"t","nothing was created");
    for(const step of ["preflight","migrate","postflight","migrate","postflight"]){const result=as(OWNER,step);assert.equal(result.status,0,`${step}: ${result.stderr}`)}
    // The application connects as the owner: a signature and its history are written.
    const id=verification("pending","NULL,NULL,''");
    const owner=urlFor(OWNER),signed=spawnSync("psql",["-d",owner,"-X","-v","ON_ERROR_STOP=1","-qAt","-c",`UPDATE flight_verifications SET status='signed',signed_at=NOW() WHERE id=${id}`],{encoding:"utf8"});
    assert.equal(signed.status,0,signed.stderr);
    assert.equal(psql(`SELECT string_agg(status,',' ORDER BY id) FROM flight_verification_history WHERE verification_id=${id}`),"pending,signed");
    // What a member would have left behind, and rights that were taken away, are found.
    const missing=/does not own the new table, its sequence and the new functions, or cannot write to them/;
    for(const [damage,repair] of [
      [`ALTER TABLE flight_verification_history OWNER TO ${MEMBER}`,`ALTER TABLE flight_verification_history OWNER TO ${OWNER}`],
      [`ALTER FUNCTION flytally_record_verification_history() OWNER TO ${MEMBER}`,`ALTER FUNCTION flytally_record_verification_history() OWNER TO ${OWNER}`],
      [`REVOKE INSERT ON flight_verification_history FROM ${OWNER}`,`GRANT INSERT ON flight_verification_history TO ${OWNER}`],
      [`REVOKE SELECT ON flight_verification_history FROM ${OWNER}`,`GRANT SELECT ON flight_verification_history TO ${OWNER}`],
      [`REVOKE USAGE ON SEQUENCE flight_verification_history_id_seq FROM ${OWNER}`,`GRANT USAGE ON SEQUENCE flight_verification_history_id_seq TO ${OWNER}`],
    ]){psql(damage);refused(OWNER,"postflight",missing);psql(repair);assert.equal(as(OWNER,"postflight").status,0,repair)}
  }finally{
    giveTo("flytally");
    psql(`DROP OWNED BY ${MEMBER};DROP OWNED BY ${OWNER};DROP ROLE ${MEMBER};DROP ROLE ${OWNER}`);
  }
  passes("postflight");
});
function passesAfter(repair:string){psql(repair);passes("preflight");passes("postflight")}

test("the application refuses to start before v23 and when a trigger of v23 is missing",{skip:!enabled},async()=>{
  const {ensureDatabaseOptimizations}=await importServerModule<{ensureDatabaseOptimizations:()=>Promise<void>}>("lib/db-optimization.ts");
  const start=()=>{delete (globalThis as {__logbookOptimization?:unknown}).__logbookOptimization;return ensureDatabaseOptimizations()};
  const log=console.error;console.error=()=>{};
  try{
    await start();
    for(const change of [["ALTER TABLE flight_verifications DISABLE TRIGGER trg_flytally_record_verification_history","ALTER TABLE flight_verifications ENABLE TRIGGER trg_flytally_record_verification_history"]]){
      psql(change[0]);await assert.rejects(start(),/v23 is registered but does not match the application: flight_verifications\.trg_flytally_record/);
      psql(change[1]);await start();
    }
    backToV22();
    await assert.rejects(start(),/v23 requires sql\/migrations\/v23-migrate\.sql/);
    assert.equal(registry(),"22","the runtime did not register it");
    assert.equal(psql("SELECT to_regclass('public.flight_verification_history') IS NULL"),"t","nor create it");
    passes("migrate");await start();
  }finally{console.error=log}
  assert.notEqual(tryPsql("DELETE FROM flight_verification_history").status,0);
});
