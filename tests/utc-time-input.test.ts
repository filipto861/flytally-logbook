import test from "node:test";
import assert from "node:assert/strict";
import { completeUtcTime,finishedUtcTime,typedUtcTime } from "../lib/utc-time-input.ts";

test("only a complete 24-hour time is a value",()=>{
  for(const time of ["00:00","09:05","14:05","23:59"])assert.equal(completeUtcTime(time),time);
  for(const text of ["","1","14:","14:5","9:05","24:00","14:60","02:05 PM"])assert.equal(completeUtcTime(text),"");
});

test("typing on a numeric keypad gets the colon, and three digits are never guessed",()=>{
  assert.equal(typedUtcTime("1405"),"14:05");
  assert.equal(typedUtcTime("14.05"),"14:05");
  assert.equal(typedUtcTime("14:0"),"14:0");
  assert.equal(finishedUtcTime(typedUtcTime("130")),"130");
  assert.equal(completeUtcTime(finishedUtcTime(typedUtcTime("130"))),"");
});

test("leaving the field completes a missing leading zero only",()=>{
  assert.equal(finishedUtcTime("9:05"),"09:05");
  assert.equal(finishedUtcTime("9:5"),"9:5");
  assert.equal(finishedUtcTime("14:05"),"14:05");
});
