import test from "node:test";
import assert from "node:assert/strict";
import { flightPrintRemarks,fstdPrintRemarks } from "../lib/print-remarks.ts";
import { printCoverage } from "../lib/print-coverage.ts";
import { totalsForEasaRecord } from "../lib/easa-print-layout.ts";
import { categoryPrintLoggedMinutes } from "../lib/category-print.ts";

const long="Circuits with crosswind and simulated engine failure, debrief on speed control. ".repeat(12).trim();

test("status markers are separate from remarks of any length",()=>{
  const draft=flightPrintRemarks({role:"DUAL",note:long},90);
  assert.deepEqual(draft.markers,["DRAFT"]);
  const signed=flightPrintRemarks({role:"DUAL",note:long,certified_at:"2026-08-01",instructor_approval_name:"Jan Novak"},90);
  assert.deepEqual(signed.markers,["FI SIGNED: Jan Novak"]);
  assert.deepEqual(flightPrintRemarks({role:"PAX",note:long,certified_at:"2026-08-01"},90).markers,["PAX · NON-CREDITABLE"]);
  assert.deepEqual(fstdPrintRemarks({instruction:"IR",remarks:long},90).markers,["DRAFT"]);
  assert.deepEqual(flightPrintRemarks({role:"PIC",certified_at:"2026-08-01"},90),{markers:[],text:"",fullText:"",continued:false});
});

test("shortened remarks say so and keep the full text",()=>{
  const result=flightPrintRemarks({role:"PIC",task:"Training",note:long},90);
  assert.equal(result.continued,true);
  assert.equal(result.fullText,`Training · ${long}`);
  assert.ok(result.fullText.startsWith(result.text)&&result.text.length<=90);
  assert.equal(result.fullText[result.text.length]," ","cut between words");
  const short=flightPrintRemarks({role:"PIC",note:"Local flight"},90);
  assert.deepEqual([short.text,short.continued],["Local flight",false]);
  // Text without spaces is cut too, and never inside a surrogate pair.
  assert.equal([...flightPrintRemarks({note:"\u{1F6E9}".repeat(120)},90).text].length,90);
});

test("remarks name the supervisor and derive the FCL.140.A marker from the structured purpose",()=>{
  assert.equal(flightPrintRemarks({role:"PICUS",verification_name:"A. B.",verification_reference:"R1"},90).text,"PIC(US): A. B. · R1");
  assert.equal(flightPrintRemarks({role:"DUAL",purpose_code:"LAPL_FCL140A_REFRESHER",task:"FCL.140.A refresher training · stalls"},90).text,"FCL.140.A REFRESHER · stalls");
});

test("a date range is printed as an extract whose totals cover only that range",()=>{
  const both=printCoverage({from:"2026-01-01",to:"2026-06-30"},"all","all");
  assert.equal(both.title,"PILOT LOGBOOK EXTRACT");
  assert.match(both.statement,/^Not the complete logbook\./);
  assert.match(both.statement,/dated from 01\/01\/2026 to 30\/06\/2026/);
  assert.match(both.statement,/every total covers only these records/);
  assert.match(both.statement,/before 01\/01\/2026 or after 30\/06\/2026 is not included and no earlier totals are brought forward/);
  assert.doesNotMatch(both.selection,/complete/i);
  assert.match(both.totalLabel,/EXTRACT/);
  assert.match(printCoverage({from:"2026-01-01",to:null},"easa","all").statement,/Time before 01\/01\/2026 is not included/);
  const until=printCoverage({from:null,to:"2026-06-30"},"all","all").statement;
  assert.match(until,/up to 30\/06\/2026/);
  assert.doesNotMatch(until,/brought forward/);
});

test("only an unfiltered print is called the complete logbook",()=>{
  const whole=printCoverage({from:null,to:null},"all","all");
  assert.deepEqual([whole.extract,whole.statement,whole.totalLabel],[false,"","TOTAL TIME"]);
  assert.match(whole.selection,/Complete logbook/);
  assert.doesNotMatch(printCoverage({from:null,to:null},"all","SAILPLANE").selection,/complete/i);
});

test("printed totals count no time for Safety Pilot, passenger and observer records",()=>{
  for(const role of ["SAFETY PILOT","PAX","OBSERVER"]){
    const row={role,regulatory_category:"AEROPLANE",aircraft_class:"SEP",evidence:"EASA",operation_type:"SP",engine_type:"SE",block_minutes:60,air_minutes:50,landings_day:1};
    assert.equal(categoryPrintLoggedMinutes(row),0);
    assert.ok(Object.values(totalsForEasaRecord({kind:"flight",...row} as never)).every(value=>!value),role);
  }
});
