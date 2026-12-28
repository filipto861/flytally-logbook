import test from "node:test";
import assert from "node:assert/strict";
import { flightInterval,overlapDates,overlappingFlights } from "../lib/flight-overlap.ts";

const flight=(date:string,offBlock:string,takeoff:string,landing:string,onBlock:string)=>({date,offBlock,takeoff,landing,onBlock});
const overlaps=(a:ReturnType<typeof flight>,b:ReturnType<typeof flight>)=>{
  const result=overlappingFlights(a,[b]).length===1;
  assert.equal(overlappingFlights(b,[a]).length===1,result,"symmetric");
  return result;
};
const DAY="2026-08-21",NEXT="2026-08-22",base=flight(DAY,"10:00","10:05","10:55","11:00");

test("flights that share time overlap; one that starts when the other ends does not",()=>{
  assert.equal(overlaps(base,flight(DAY,"10:30","","","11:30")),true);
  assert.equal(overlaps(base,flight(DAY,"10:10","","","10:20")),true,"contained");
  assert.equal(overlaps(base,flight(DAY,"11:00","","","12:00")),false);
  assert.equal(overlaps(base,flight(NEXT,"10:00","","","11:00")),false);
});

test("take-off and landing are used when block times are missing",()=>{
  assert.equal(overlaps(base,flight(DAY,"","10:50","11:20","")),true);
  assert.equal(overlaps(flight(DAY,"","10:00","10:20",""),flight(DAY,"","10:20","10:40","")),false);
});

test("a flight past midnight overlaps the next day",()=>{
  const night=flight(DAY,"23:30","","","00:45");
  assert.equal(overlaps(night,flight(NEXT,"00:30","","","01:30")),true);
  assert.equal(overlaps(night,flight(NEXT,"00:45","","","01:30")),false);
  assert.equal(overlaps(night,flight(DAY,"00:10","","","00:40")),false);
  assert.deepEqual(overlapDates("2026-03-01"),["2026-02-28","2026-03-01","2026-03-02"]);
});

test("incomplete or invalid times never produce a warning",()=>{
  for(const incomplete of [flight(DAY,"10:00","","",""),flight(DAY,"","","",""),flight(DAY,"25:00","","","11:00"),flight("","10:00","","","11:00"),flight(DAY,"10:00","","","10:00")]){
    assert.equal(flightInterval(incomplete),null);
    assert.equal(overlaps(base,incomplete),false);
  }
  assert.deepEqual(overlapDates("bad"),[]);
});
