import assert from "node:assert/strict";
import test from "node:test";
import { blankEntryCounts,initialEntryCounts,landingsUnconfirmed,manualEntryDefaults,movementsUnconfirmed } from "../lib/entry-counts.ts";
import { entryCountCompliance } from "../lib/fcl050-compliance.ts";

const AEROPLANE={evidence:"EASA",regulatoryCategory:"AEROPLANE",aircraftClass:"SEP"},GLIDER={evidence:"EASA",regulatoryCategory:"SAILPLANE",aircraftClass:"GLIDER"},TMG={evidence:"EASA",regulatoryCategory:"SAILPLANE",aircraftClass:"TMG"},BALLOON={evidence:"EASA",regulatoryCategory:"BALLOON",aircraftClass:"BALLOON"};
const blank=(context:typeof AEROPLANE,pilotFlying:""|"yes"|"no",values:Record<string,unknown>)=>{const result=blankEntryCounts(context,pilotFlying,name=>name in values?values[name]:null);return[...result.landings,...result.movements]};
const fields=(values:Record<string,unknown>)=>(name:string,fallback="")=>String(values[name]??fallback);

test("every landing count the form shows has to be filled in",()=>{
  for(const context of [AEROPLANE,TMG,BALLOON]){
    const movements=context===AEROPLANE?{}:{takeoffsDay:1,takeoffsNight:0},check=(landingsDay:unknown,landingsNight:unknown)=>blank(context,"no",{landingsDay,landingsNight,...movements});
    assert.deepEqual(check("",0),["landingsDay"]);
    assert.deepEqual(check(0,""),["landingsNight"]);
    assert.deepEqual(check("1"," "),["landingsNight"]);
    assert.deepEqual(check("",""),["landingsDay","landingsNight"]);
    assert.deepEqual(check(0,0),[]);
    assert.deepEqual(check("1","0"),[]);
  }
  assert.deepEqual(blank(AEROPLANE,"no",{landingsDay:"0"}),["landingsNight"],"a field that was not submitted is not a zero");
});

test("a sailplane has one landing count, whatever a hidden field says",()=>{
  assert.deepEqual(blank(GLIDER,"",{landingsDay:"1"}),[]);
  assert.deepEqual(blank(GLIDER,"",{landingsDay:"0"}),[]);
  assert.deepEqual(blank(GLIDER,"",{landingsDay:""}),["landingsDay"]);
  assert.deepEqual(blank(GLIDER,"",{landingsDay:"",landingsNight:"0"}),["landingsDay"]);
});

test("take-off and approach counts are needed when the pilot states them",()=>{
  const landings={landingsDay:"1",landingsNight:"0"},counts={takeoffsDay:"1",takeoffsNight:"0",approachesDay:"0",approachesNight:"0"};
  assert.deepEqual(blank(AEROPLANE,"yes",{...landings,...counts}),[]);
  for(const name of Object.keys(counts)){
    assert.deepEqual(blank(AEROPLANE,"yes",{...landings,...counts,[name]:""}),[name]);
    assert.deepEqual(blank(AEROPLANE,"no",{...landings,...counts,[name]:""}),[]);
  }
  for(const context of [TMG,BALLOON])assert.deepEqual(blank(context,"",{...landings,takeoffsDay:"",takeoffsNight:"0"}),["takeoffsDay"]);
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
