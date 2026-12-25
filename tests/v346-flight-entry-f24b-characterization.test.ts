import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { pilotInCommandName } from "../lib/logbook-print.ts";
import { roleCrewSpec } from "../lib/role-crew.ts";

const root=path.resolve(import.meta.dirname,"..");
const read=(file:string)=>fs.readFileSync(path.join(root,file),"utf8");

test("F2.4B characterization: self-PIC falls back to account identity only when commander is absent",()=>{
  for(const role of ["PIC","SOLO","FI","INSTRUCTOR","EXAMINER"]){
    assert.equal(pilotInCommandName({role,commander:""},"Owner Pilot"),"Owner Pilot",role);
    assert.equal(pilotInCommandName({role,commander:"Historical PIC"},"Owner Pilot"),"Historical PIC",role);
  }
});

test("F2.4B contract explicitly separates self-PIC role identity from backward-compatible display precedence",()=>{
  for(const role of ["PIC","SOLO","FI","INSTRUCTOR","EXAMINER"]){
    const spec=roleCrewSpec(role,"EASA");
    assert.equal(spec?.selfIsPic,true,role);
    assert.equal(spec?.rolePicIdentitySource,"SELF",role);
    assert.equal(spec?.commander,"optional",role);
    assert.deepEqual(spec?.picDisplayPrecedence,["COMMANDER","SELF"],role);
  }
});

test("F2.4B characterization: raw commander remains integrity-visible and externally exportable",()=>{
  const integrity=read("lib/certification-integrity.ts");
  const exportRoute=read("app/api/export/route.ts");
  assert.match(integrity,/commander:/);
  assert.match(exportRoute,/"commander"/);
  assert.match(exportRoute,/f\.commander/);
});
