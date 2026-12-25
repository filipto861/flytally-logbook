import test from "node:test";
import assert from "node:assert/strict";
import { completeUtcTime,finishedUtcTime,typedUtcTime,utcTimeError } from "../lib/utc-time-input.ts";
import { parseFlightInput } from "../lib/flight-input.ts";

test("only a complete 24-hour time is a value",()=>{
  for(const time of ["00:00","09:05","14:05","23:59"])assert.equal(completeUtcTime(time),time);
  for(const text of ["","1","14:","14:5","9:05","24:00","14:60","02:05 PM"])assert.equal(completeUtcTime(text),"");
});

test("every way to type half past nine becomes 09:30",()=>{
  for(const text of ["0930","930","9:30","09.30","9.30","09:30"," 0930 ","09 30"])assert.equal(finishedUtcTime(text),"09:30",text);
  assert.equal(finishedUtcTime("0000"),"00:00");
  assert.equal(finishedUtcTime("2359"),"23:59");
  assert.equal(finishedUtcTime("130"),"01:30");
});

test("typing four digits adds the colon, fewer digits wait until the field is left",()=>{
  assert.equal(typedUtcTime("0930"),"09:30");
  for(const text of ["0","09","093","930","14:0"])assert.equal(typedUtcTime(text),text);
});

test("impossible or unfinished times stay visible, are reported and never become a value",()=>{
  for(const text of ["2400","25:00","960","9:5","12","1260","9"]){
    const left=finishedUtcTime(text);
    assert.equal(completeUtcTime(left),"",text);
    assert.match(utcTimeError(left,"Landing")||"",/^Landing must be a 24-hour UTC time/,text);
  }
  assert.equal(utcTimeError("","Landing"),undefined);
  assert.equal(utcTimeError("09:30","Landing"),undefined);
});

test("the server accepts only the finished value, not what the field tidies up",()=>{
  const submit=(offBlock:string)=>{const form=new FormData();for(const [name,value] of Object.entries({date:"2026-09-01",evidence:"ULL",aircraftClass:"ULL",registration:"OK-E2E",role:"PIC",offBlock}))form.set(name,value);return parseFlightInput(form,{now:new Date("2026-09-02T00:00:00Z")}).error};
  for(const text of ["0930","930","9:30","09.30","24:00"])assert.equal(submit(text),"Times must use HH:MM format.",text);
  assert.notEqual(submit("09:30"),"Times must use HH:MM format.");
});
