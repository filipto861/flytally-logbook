import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root=path.resolve(import.meta.dirname,"..");
const read=(file:string)=>fs.readFileSync(path.join(root,file),"utf8");

test("B2 remains presentation-only around canonical parsing and certification",()=>{
  const form=read("components/flight-form.tsx");
  const actions=read("app/(protected)/flights/actions.ts");
  const certification=read("lib/fcl050-compliance.ts");
  assert.match(actions,/parseFlightInput\(form\)/);
  assert.match(certification,/issue\("off_block","off_block","Departure time must be recorded in UTC\."\)/);
  assert.match(certification,/issue\("on_block","on_block","Arrival time must be recorded in UTC\."\)/);
  assert.doesNotMatch(form,/fcl050FlightCompliance|blockingComplianceIssues/);
});
