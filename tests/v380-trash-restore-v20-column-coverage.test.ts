import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";
import test from "node:test";

// Source-backed full-v20 flight column coverage gate, not a substitute for DB/Neon tests.
// The columns are the pre-v1 base table plus every column the runtime statements add before v21.
// tests/integration/postgres-production-schema.test.ts checks the resulting count on a real database.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const restore=readFileSync(path.join(root,"lib/flight-trash.ts"),"utf8");
const schema=readFileSync(path.join(root,"tooling/legacy-base-schema.sql"),"utf8");
const baseline=schema.match(/CREATE TABLE flights\(([\s\S]*?)\n\);/);
assert.ok(baseline,"Expected the base flights definition");
const runtime=readdirSync(path.join(root,"lib")).filter(name=>name==="db-optimization.ts"||name.endsWith("-schema.ts"))
  .map(name=>readFileSync(path.join(root,"lib",name),"utf8")).join("\n");
const baseColumns=baseline[1].split("\n").map(x=>x.trim()).filter(x=>/^[a-z][a-z0-9_]*\s+(?:BIGSERIAL|BIGINT|TEXT|INTEGER|BOOLEAN|NUMERIC|DOUBLE PRECISION|TIMESTAMPTZ|DATE)\b/i.test(x)).map(x=>x.split(/\s+/)[0]);
const columns=[...new Set([...baseColumns,...[...runtime.matchAll(/ALTER TABLE flights ADD COLUMN IF NOT EXISTS (\w+)/g)].map(match=>match[1])])];
const variants=[...restore.matchAll(/restored_flight AS \(INSERT INTO flights\(([^)]+)\) SELECT /g)];
assert.equal(variants.length,2,"Expected exactly one currency-aware and one canonical v20 restore INSERT");
const currencySelected=variants[0][1].split(",").map(x=>x.trim());
const selected=variants[1][1].split(",").map(x=>x.trim());
const excluded: readonly string[]=[
  "id","certified_at","certified_by_user_id","certification_hash",
  "certification_version","record_revision","correction_reason",
  "correction_opened_at","correction_opened_by_user_id",
];
test("complete full-v20 column coverage, explicit exclusions only",()=>{
  assert.equal(columns.length,61,"Canonical flight schema changed: reevaluate restore contract");
  assert.deepEqual(columns.filter(x=>!selected.includes(x)&&!excluded.includes(x)),[]);
  assert.equal(new Set(selected).size,selected.length,"Duplicate destination column");
  assert.deepEqual(selected.filter(x=>!columns.includes(x)),[]);
  const exactAdditions=["price_currency_code","price_currency_minor_units","price_per_hour_decimal"];
  assert.deepEqual(currencySelected.filter(x=>!selected.includes(x)),exactAdditions);
  assert.deepEqual(selected.filter(x=>!currencySelected.includes(x)),[]);
  assert.equal(new Set(currencySelected).size,currencySelected.length,"Duplicate monetary destination column");
  assert.deepEqual(currencySelected.filter(x=>!columns.includes(x)&&!exactAdditions.includes(x)),[]);
});
test("historical aircraft identification is read from the archived snapshot",()=>{
  for(const key of ["aircraft_make","aircraft_model","aircraft_variant"]){
    assert.ok(selected.includes(key),key+" not restored");
    assert.ok(restore.includes("flight_data->>'"+key+"'"),key+" not read from archived snapshot");
    assert.ok(!restore.includes("COALESCE(flight_data->>'"+key+"','')"),key+" silently defaulted");
  }
});
test("protection fields remain excluded from direct historic recertification",()=>{
  for(const key of excluded)assert.ok(!selected.includes(key),"Potential protected history replay: "+key);
  assert.match(restore,/locked_at,locked_by_user_id/);
  assert.match(restore,/NULL,NULL,COALESCE\(flight_data->>'operation_type'/);
});
test("legacy expense records cannot be silently omitted or assigned a guessed currency",()=>{
  assert.ok(!restore.includes("UPPER(COALESCE(e->>'currency','CZK'))"));
  assert.ok(!restore.includes("WHERE COALESCE(NULLIF(e->>'amount_minor','')::bigint,0)>0"));
  assert.match(restore,/COALESCE\(e\.value->>'currency',''\) !~ '\^\[A-Z\]\{3\}\$'/);
  assert.match(restore,/Archived flight data needs review before it can be restored/);
});
test("restore refuses mismatched owner/protected source snapshots and child parents",()=>{
  assert.match(restore,/flight_data->>'id'=original_flight_id::text/);
  assert.match(restore,/flight_data->>'user_id'=user_id::text/);
  assert.match(restore,/flight_certified_revisions r/);
  assert.match(restore,/t\.value->>'flight_id' IS DISTINCT FROM original_flight_id::text/);
  assert.match(restore,/e\.value->>'flight_id' IS DISTINCT FROM original_flight_id::text/);
});

test("track and expense restore no longer invent absent archival metadata",()=>{
  const forbidden=[
    "restored-track","COALESCE(s.track->>'coordinates_json','[]')",
    "COALESCE(s.track->>'overview_coordinates_json','[]')",
    "COALESCE(e->>'category','OTHER')",
    "COALESCE(e->>'label','')",
    "COALESCE(NULLIF(e->>'created_at','')::timestamptz,NOW())",
  ];
  for(const value of forbidden)assert.ok(!restore.includes(value),"Unexpected legacy default: "+value);
  assert.ok(restore.includes("(e->>'amount_minor')::bigint,e->>'currency'"));
  assert.ok(restore.includes("(s.track->>'point_count')::int"));
});
