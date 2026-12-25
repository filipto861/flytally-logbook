import assert from "node:assert/strict";
import test from "node:test";
import { missingEntryCounts,initialEntryCounts,landingsUnconfirmed,manualEntryDefaults,movementsUnconfirmed } from "../lib/entry-counts.ts";
import { entryCountCompliance } from "../lib/fcl050-compliance.ts";

const AEROPLANE={evidence:"EASA",regulatoryCategory:"AEROPLANE",aircraftClass:"SEP"},GLIDER={evidence:"EASA",regulatoryCategory:"SAILPLANE",aircraftClass:"GLIDER"},TMG={evidence:"EASA",regulatoryCategory:"SAILPLANE",aircraftClass:"TMG"},BALLOON={evidence:"EASA",regulatoryCategory:"BALLOON",aircraftClass:"BALLOON"};
const blank=(context:typeof AEROPLANE,pilotFlying:""|"yes"|"no",values:Record<string,unknown>)=>{const result=missingEntryCounts(context,pilotFlying,name=>name in values?values[name]:null);return[...result.landings,...result.movements]};
const fields=(values:Record<string,unknown>)=>(name:string,fallback="")=>String(values[name]??fallback);

/** Day and night of one group, and which of them is missing. */
const MATRIX=[["1","",[]],["","1",[]],["1","0",[]],["","0",["Day"]],["0","",["Night"]],["","",["Day","Night"]],[" "," ",["Day","Night"]],["0","0",[]]] as Array<[string,string,string[]]>;

test("a blank landing count is 0 beside a positive one, and missing when the total would be 0",()=>{
  for(const context of [AEROPLANE,TMG,BALLOON])for(const [day,night,missing] of MATRIX){
    assert.deepEqual(blank(context,"no",{landingsDay:day,landingsNight:night,takeoffsDay:"1"}),missing.map(name=>`landings${name}`),`${context.aircraftClass} ${day}/${night}`);
  }
  assert.deepEqual(blank(AEROPLANE,"no",{landingsDay:"0"}),["landingsNight"],"a field that was not submitted is not a zero");
});

test("a sailplane has one landing count, whatever a hidden field says",()=>{
  assert.deepEqual(blank(GLIDER,"",{landingsDay:"1"}),[]);
  assert.deepEqual(blank(GLIDER,"",{landingsDay:"0"}),[]);
  assert.deepEqual(blank(GLIDER,"",{landingsDay:""}),["landingsDay"]);
  for(const landingsNight of ["0","1"])assert.deepEqual(blank(GLIDER,"",{landingsDay:"",landingsNight}),["landingsDay"]);
});

test("take-offs and approaches follow the same rule, each pair on its own",()=>{
  const landings={landingsDay:"1",landingsNight:""},pair=(name:string,day:string,night:string)=>({[`${name}Day`]:day,[`${name}Night`]:night});
  for(const [day,night,missing] of MATRIX){
    assert.deepEqual(blank(AEROPLANE,"yes",{...landings,...pair("takeoffs",day,night),...pair("approaches","1","")}),missing.map(name=>`takeoffs${name}`),`${day}/${night}`);
    assert.deepEqual(blank(AEROPLANE,"yes",{...landings,...pair("takeoffs","1",""),...pair("approaches",day,night)}),missing.map(name=>`approaches${name}`),`${day}/${night}`);
    assert.deepEqual(blank(AEROPLANE,"no",{...landings,...pair("takeoffs",day,night)}),[],"another pilot flew");
    for(const context of [TMG,BALLOON])assert.deepEqual(blank(context,"",{...landings,...pair("takeoffs",day,night)}),missing.map(name=>`takeoffs${name}`));
  }
});

test("a new flight starts without any count",()=>{
  const defaults=manualEntryDefaults({role:"",pilotName:"Test Pilot"}),counts=initialEntryCounts(fields(defaults),false);
  assert.deepEqual(defaults,{registration:"",departure:"",arrival:"",evidence:"",regulatory_category:"",role:"PIC",commander:"Test Pilot",pilotName:"Test Pilot"});
  assert.deepEqual([...new Set(Object.values(counts))],[""]);
  assert.equal(Object.keys(counts).length,7);
});

test("a stored flight shows its counts, and a stored zero total as not entered",()=>{
  const stored={starts:3,landings_day:2,landings_night:1,takeoffs_day:3,takeoffs_night:0,approaches_day:0,approaches_night:4,launches:2};
  assert.deepEqual(initialEntryCounts(fields(stored),true),{landingsDay:2,landingsNight:1,takeoffsDay:3,takeoffsNight:0,approachesDay:0,approachesNight:4,launches:2});
  assert.deepEqual(initialEntryCounts(fields({starts:1,landings_day:1,landings_night:0,takeoffs_day:0,takeoffs_night:0,approaches_day:0,approaches_night:0,launches:0}),true),{landingsDay:1,landingsNight:0,takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:"",launches:""});
  const noLanding=initialEntryCounts(fields({landings_day:0,landings_night:0,takeoffs_day:1,takeoffs_night:0}),true);
  assert.deepEqual([noLanding.landingsDay,noLanding.takeoffsDay,noLanding.takeoffsNight],["",1,0],"a recorded take-off is not lost");
});

test("a stored zero total is certified only together with a submission that states it",()=>{
  const row={evidence:"EASA",regulatory_category:"AEROPLANE",aircraft_class:"SEP",landings_day:1,landings_night:0,movement_evidence_recorded:true,takeoffs_day:1,takeoffs_night:0,approaches_day:0,approaches_night:1};
  assert.deepEqual(entryCountCompliance(row),[]);
  assert.equal(landingsUnconfirmed({...row,landings_day:0},false),true);
  assert.equal(movementsUnconfirmed({...row,takeoffs_day:0},false),true);
  assert.equal(movementsUnconfirmed({...row,approaches_night:0},false),true);
  assert.equal(movementsUnconfirmed({...row,takeoffs_day:0,movement_evidence_recorded:false},false),false);
  assert.equal(movementsUnconfirmed({...row,regulatory_category:"BALLOON",aircraft_class:"BALLOON",movement_evidence_recorded:false,takeoffs_day:0},false),true);
  const empty={...row,landings_day:0,takeoffs_day:0};
  assert.deepEqual(entryCountCompliance(empty).map(issue=>[issue.code,issue.severity]),[["landings","error"],["movements","error"]]);
  assert.deepEqual(entryCountCompliance(empty,true),[]);
  assert.deepEqual(entryCountCompliance({...empty,certified_at:"2026-10-21"}),[],"a sealed record is not judged again");
});
