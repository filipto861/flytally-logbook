import test from "node:test";
import assert from "node:assert/strict";
import {allocatedFunctionTimes,defaultEngineType,formatEasaDuration} from "../lib/easa-logbook.ts";
import {parseDurationInput} from "../lib/duration-input.ts";

test("EASA duration fields accept H:MM and refuse more than 24 hours",()=>{
  assert.deepEqual(parseDurationInput("1:25","Night time"),{minutes:85});
  assert.deepEqual(parseDurationInput("24:00","Night time"),{minutes:1440});
  assert.deepEqual(parseDurationInput("99:00","Night time"),{error:"Night time cannot exceed 24 hours."});
  assert.equal(formatEasaDuration(85),"1:25");
});

test("pilot function allocation follows the selected FCL.050 role",()=>{
  assert.deepEqual(allocatedFunctionTimes("PIC",75),{picMinutes:75,copilotMinutes:0,dualMinutes:0,instructorMinutes:0});
  assert.deepEqual(allocatedFunctionTimes("SOLO",75),{picMinutes:75,copilotMinutes:0,dualMinutes:0,instructorMinutes:0});
  assert.deepEqual(allocatedFunctionTimes("CO-PILOT",75),{picMinutes:0,copilotMinutes:75,dualMinutes:0,instructorMinutes:0});
  assert.deepEqual(allocatedFunctionTimes("CRUISE-RELIEF CO-PILOT",75),{picMinutes:0,copilotMinutes:75,dualMinutes:0,instructorMinutes:0});
  assert.deepEqual(allocatedFunctionTimes("DUAL",75),{picMinutes:0,copilotMinutes:0,dualMinutes:75,instructorMinutes:0});
  assert.deepEqual(allocatedFunctionTimes("INSTRUCTOR",75),{picMinutes:75,copilotMinutes:0,dualMinutes:0,instructorMinutes:75});
});

test("aircraft class supplies a conservative engine default",()=>{
  assert.equal(defaultEngineType("MEP"),"ME");
  assert.equal(defaultEngineType("SEP"),"SE");
});
