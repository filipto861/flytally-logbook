import test from "node:test";
import assert from "node:assert/strict";
import { flightFingerprint } from "../lib/flight-dedup.ts";
import { flightRestoreKey } from "../lib/portable-backup.ts";
import { intelligentFlightReview } from "../lib/intelligent-logbook.ts";

test("flight fingerprint normalizes form values",()=>{
  const first=flightFingerprint(7,{date:"2026-08-21",registration:" ok-bid ",offBlock:"13:18",takeoff:"13:25",departure:"lkkapl",arrival:"lksz"});
  const second=flightFingerprint(7,{date:"2026-08-21",registration:"OK-BID",offBlock:"13:18",takeoff:"13:25",departure:"LKKAPL",arrival:"LKSZ"});
  assert.equal(first,second);
  assert.notEqual(first,flightFingerprint(8,{date:"2026-08-21",registration:"OK-BID",offBlock:"13:18",takeoff:"13:25",departure:"LKKAPL",arrival:"LKSZ"}));
});

const glider={date:"2026-08-21",registration:"OK-1234",offBlock:"",takeoff:"10:00",departure:"LKLT",arrival:"LKLT"};

test("without block times the take-off time tells two flights of one day apart",()=>{
  assert.notEqual(flightFingerprint(7,glider),flightFingerprint(7,{...glider,takeoff:"11:30"}));
  assert.equal(flightFingerprint(7,glider),flightFingerprint(7,{...glider,registration:" ok-1234 ",departure:"lklt"}));
  // With no time at all nothing distinguishes the records, so they stay the same flight.
  assert.equal(flightFingerprint(7,{...glider,takeoff:""}),flightFingerprint(7,{...glider,takeoff:null}));
});

test("a recorded off-block time stays the whole time identity",()=>{
  const block={...glider,offBlock:"10:00"};
  assert.equal(flightFingerprint(7,block),"7|2026-08-21|OK-1234|10:00|LKLT|LKLT");
  assert.equal(flightFingerprint(7,block),flightFingerprint(7,{...block,takeoff:"10:12"}));
  assert.notEqual(flightFingerprint(7,block),flightFingerprint(7,glider),"off-block 10:00 is not take-off 10:00");
});

test("backup restore and the entry review use the same identity",()=>{
  const row=(takeoff:string)=>({date:"2026-08-21",registration:"OK-1234",off_block:"",takeoff,departure:"LKLT",arrival:"LKLT"});
  assert.equal(flightRestoreKey(row("10:00")),flightFingerprint(7,glider).slice(2));
  assert.notEqual(flightRestoreKey(row("10:00")),flightRestoreKey(row("11:30")));
  const review=(takeoff:string)=>intelligentFlightReview({...glider,takeoff},[{...glider,id:5} as never]).some(item=>item.code==="exact_duplicate");
  assert.deepEqual([review("10:00"),review("11:30")],[true,false]);
});
