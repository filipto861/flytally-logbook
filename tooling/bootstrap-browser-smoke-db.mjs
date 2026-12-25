// Rebuilds the disposable local database that the browser suite and bootstrapProductionSchema()
// use. The schema is produced by the same code that production runs:
//
//   1. tooling/legacy-base-schema.sql       tables older than migration v1 (test-only reconstruction)
//   2. sql/migrations/airport-elevation-additive.sql
//   3. lib/db-optimization.ts               migrations v1..v20
//   4. lib/runtime-schema.ts                every feature gate (lib/v*-schema.ts, lib/push-schema.ts)
//   5. the fixture rows below
//
// Migrations v21 and v22 follow schema-first in tooling/apply-currency-v21-disposable.mjs.
import { randomBytes,scrypt as nodeScrypt } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { useServerModules } from "./server-module-hooks.mjs";

const databaseUrl=process.env.DATABASE_URL?.trim();
if(!databaseUrl)throw new Error("DATABASE_URL is required.");
const parsed=new URL(databaseUrl);
if(!new Set(["127.0.0.1","localhost","::1","[::1]"]).has(parsed.hostname))throw new Error("Browser smoke bootstrap may only target localhost.");

const scrypt=promisify(nodeScrypt);
const password=process.env.FLYTALLY_BROWSER_PASSWORD||"FlyTally-Browser-2026!";
const salt=randomBytes(16);
const digest=await scrypt(password,salt,32,{N:131072,r:8,p:1,maxmem:256*1024*1024});
const passwordHash=`scrypt$n=131072,r=8,p=1$${salt.toString("base64url")}$${Buffer.from(digest).toString("base64url")}`;
const quote=value=>`'${String(value).replaceAll("'","''")}'`;
const repositoryFile=file=>readFileSync(new URL(`../${file}`,import.meta.url),"utf8");

function psql(sql){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-q"],{input:sql,
    encoding:"utf8",
    env:{...process.env,PGCONNECT_TIMEOUT:"5",PGOPTIONS:"-c client_min_messages=warning"},
    maxBuffer:16*1024*1024,
  });
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error(`Browser smoke database bootstrap failed:\n${result.stderr||result.stdout}`);
}

/** Runs the real runtime schema code (v1..v20 and every feature gate) against the local database. */
async function applyRuntimeSchema(){
  process.env.FLYTALLY_LOCAL_POSTGRES="1";
  // Without this opt-in the runtime behaves as in production: it refuses to create v21.
  delete process.env.FLYTALLY_CURRENCY_V21_BROWSER;
  useServerModules();
  const {ensureDatabaseOptimizations}=await import("../lib/db-optimization.ts");
  const {ensureRuntimeSchema}=await import("../lib/runtime-schema.ts");

  const logError=console.error;
  console.error=()=>{};
  let stopped;
  try{await ensureDatabaseOptimizations()}catch(error){stopped=error}finally{console.error=logError}
  if(stopped?.message!=="Currency schema v21 requires approved explicit migration before runtime."){
    throw stopped??new Error("The runtime was expected to stop before schema v21.");
  }
  // ensureRuntimeSchema() awaits the numbered migrations first and then runs its own list of
  // gates. v1..v20 are committed above, so mark that step as done instead of copying the list.
  globalThis.__logbookOptimization=Promise.resolve();
  await ensureRuntimeSchema();
}

const fixtureRows=`
INSERT INTO users(id,email,display_name,role,active,email_verified_at)
VALUES
  (9001,'browser-auth@example.test','Browser Smoke Pilot','user',1,NOW()),
  (9002,'browser-friend@example.test','Browser Friend','user',1,NOW());
INSERT INTO user_credentials(user_id,password_hash) VALUES(9001,${quote(passwordHash)}),(9002,${quote(passwordHash)});
INSERT INTO user_settings(user_id,timezone,currency,home_airport,default_role,preferences_json)
VALUES
  (9001,'Europe/Prague','CZK','LKLT','PIC','{}'::jsonb),
  (9002,'Europe/Prague','CZK','LKPR','PIC','{}'::jsonb);
INSERT INTO pilot_connections(id,requester_user_id,recipient_user_id,relationship,status,requester_label,recipient_label)
VALUES(7001,9002,9001,'pilot','pending','friend','friend');
INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,default_price_per_hour,active)
VALUES
  (9001,'OK-E2E','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','EASA','PIC','BLOCK',0,1),
  (9001,'OK-SP2E','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','EASA','PIC','BLOCK',0,1),
  (9001,'OK-TMG1','TMG','SCHEIBE','SF25C','TMG','AEROPLANE','EASA','PIC','BLOCK',0,1),
  (9001,'OK-ULL1','UL','','','ULL','ULL','ULL','PIC','',0,1),
  (9001,'OK-BAD1','B23','','Bristell B23','SEP','AEROPLANE','EASA','PIC','',0,1);
INSERT INTO user_notifications(user_id,kind,title,body,href,dedupe_key)
VALUES(9001,'connection_request','New connection request','Browser fixture request','/connections','connection:7001');

INSERT INTO flights(
  user_id,date,evidence,registration,aircraft_type,aircraft_class,regulatory_category,
  departure,arrival,off_block,takeoff,landing,on_block,role,starts,pic_minutes,
  landings_day,operator_name,flight_number,operation_context,commander
) VALUES(
  9001,'2026-09-18','EASA','OK-E2E','B23','SEP','AEROPLANE',
  'LKLT','LKPR','10:00','10:05','10:45','10:50','PIC',1,50,
  1,'FlyTally Browser CI','E2E001','PRIVATE','Browser Smoke Pilot'
);
`;

psql(`DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n${repositoryFile("tooling/legacy-base-schema.sql")}`);
psql(repositoryFile("sql/migrations/airport-elevation-additive.sql"));
await applyRuntimeSchema();
psql(fixtureRows);
console.log("Browser smoke database ready.");
