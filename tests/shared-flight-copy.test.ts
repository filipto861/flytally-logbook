import assert from "node:assert/strict";
import test from "node:test";
import { coPilotPossible } from "../lib/crew.ts";
import { allocatedFunctionTimes } from "../lib/easa-logbook.ts";
import { ROLES } from "../lib/flight-input.ts";
import { sharedFlightCopy } from "../lib/shared-flight-copy.ts";

// What an invited pilot's own record says. The complete path is covered in tests/integration/postgres-shared-flights.test.ts.
const FLIGHT={evidence:"EASA",regulatory_category:"AEROPLANE",aircraft_class:"SEP",operation_type:"MP",off_block:"10:00",takeoff:"10:20",landing:"11:00",on_block:"11:20",role:"PIC",commander:"Source Pilot",note:"Source remark",
  source_name:"Source Pilot",participant_name:"Invited Pilot",participant_role:"OBSERVER",pic_commander_basis:null,movement_evidence_recorded:true,takeoffs_day:1,approaches_day:1};
const copy=(values:Record<string,unknown>)=>sharedFlightCopy({...FLIGHT,...values});

test("the commander of a copy is the actual PIC of the flight",()=>{
  for(const [source,expected] of [
    [{role:"PIC"},"Source Pilot"],[{role:"PIC",commander:""},"Source Pilot"],[{role:"PIC",commander:"self"},"Source Pilot"],
    [{role:"CO-PILOT",commander:"Eva Mala"},"Eva Mala"],[{role:"SAFETY PILOT",commander:"Eva Mala"},"Eva Mala"],
    [{role:"DUAL",commander:"",instructor:"Eva Mala"},"Eva Mala"],[{role:"PICUS",commander:"",verification_name:"Eva Mala"},"Eva Mala"],
    [{role:"OBSERVER",commander:""},""],
  ] as Array<[Record<string,unknown>,string]>)for(const participant_role of ["OBSERVER","CO-PILOT","SAFETY PILOT"])assert.equal(copy({...source,participant_role})?.commander,expected,JSON.stringify(source));
  for(const participant_role of ["INSTRUCTOR","EXAMINER"])assert.equal(copy({participant_role})?.commander,"Invited Pilot");
});

test("a PIC copy belongs to the invited account and needs a source role that fits its basis",()=>{
  const pic=(values:Record<string,unknown>)=>copy({participant_role:"PIC",...values});
  for(const role of ROLES)assert.equal(pic({role,pic_commander_basis:"RECIPIENT_ACCOUNT"})?.commander,"Invited Pilot",role);
  assert.equal(pic({role:"CAPTAIN",pic_commander_basis:"RECIPIENT_ACCOUNT"}),null);
  for(const pic_commander_basis of [null,"CERTIFIED_SOURCE_COMMANDER"]){
    const linked=pic({role:"SAFETY PILOT",commander:"Invited Pilot",pic_commander_basis});
    assert.deepEqual([linked?.commander,linked?.picCommanderBasis],["Invited Pilot","CERTIFIED_SOURCE_COMMANDER"]);
    assert.equal(pic({role:"PIC",pic_commander_basis}),null);
    assert.equal(pic({role:"SAFETY PILOT",commander:"",pic_commander_basis}),null);
  }
  assert.equal(copy({participant_role:"PASSENGER"}),null);
  assert.equal(copy({participant_role:"CO-PILOT",operation_type:"SP"}),null,"a single-pilot flight has no co-pilot record");
});

test("the function time of a copy is what certification expects for its role",()=>{
  for(const [context,minutes] of [[{},80],[{regulatory_category:"SAILPLANE",aircraft_class:"GLIDER"},40]] as Array<[Record<string,unknown>,number]>)for(const participant_role of ["CO-PILOT","SAFETY PILOT","INSTRUCTOR","EXAMINER","OBSERVER","PIC"]){
    const result=copy({participant_role,pic_commander_basis:"RECIPIENT_ACCOUNT",...context}),expected=allocatedFunctionTimes(result?.role??"",minutes);
    assert.equal(result?.role,participant_role==="INSTRUCTOR"?"FI":participant_role);
    assert.deepEqual([result?.pic_minutes,result?.copilot_minutes,result?.instructor_minutes],[expected.picMinutes,expected.copilotMinutes,expected.instructorMinutes],participant_role);
  }
});

test("only a PIC copy carries the source remarks, and pilot flying is left to the invited pilot",()=>{
  assert.equal(copy({participant_role:"PIC",pic_commander_basis:"RECIPIENT_ACCOUNT"})?.note,"Source remark");
  for(const participant_role of ["OBSERVER","INSTRUCTOR","EXAMINER","CO-PILOT"])assert.doesNotMatch(copy({participant_role})?.note??"",/Source remark/);
  assert.match(copy({participant_role:"INSTRUCTOR"})?.note??"",/FI entry linked to Source Pilot/);
  const powered=copy({}),glider=copy({regulatory_category:"SAILPLANE",aircraft_class:"GLIDER"});
  assert.deepEqual([powered?.movement_evidence_recorded,powered?.takeoffs_day],[false,0]);
  assert.deepEqual([glider?.movement_evidence_recorded,glider?.takeoffs_day],[true,1]);
});

test("a co-pilot can be invited where a co-pilot record can be certified",()=>{
  for(const [flight,expected] of [
    [{evidence:"EASA",regulatory_category:"AEROPLANE",aircraft_class:"SEP",operation_type:"SP"},false],
    [{evidence:"EASA",regulatory_category:"AEROPLANE",aircraft_class:"SEP",operation_type:"MP"},true],
    [{evidence:"ULL",regulatory_category:"ULL",aircraft_class:"ULL",operation_type:"SP"},true],
    [{evidence:"EASA",regulatory_category:"SAILPLANE",aircraft_class:"GLIDER",operation_type:"SP"},true],
  ] as Array<[Record<string,unknown>,boolean]>)assert.equal(coPilotPossible(flight),expected,JSON.stringify(flight));
});
