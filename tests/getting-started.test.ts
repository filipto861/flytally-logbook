import assert from "node:assert/strict";
import test from "node:test";
import { gettingStartedDone,gettingStartedSteps } from "../lib/getting-started.ts";

const done=(input:Parameters<typeof gettingStartedSteps>[0])=>gettingStartedSteps(input).filter(step=>step.done).map(step=>step.key);

test("each first step is ticked only by its own record",()=>{
  assert.equal(gettingStartedSteps({hasFlight:false,licences:0,aircraft:0}).length,3);
  assert.deepEqual(done({hasFlight:false,licences:0,aircraft:0}),[]);
  assert.deepEqual(done({hasFlight:false,licences:0,aircraft:2}),["aircraft"]);
  // A flight that was shared by another pilot does not prove that this pilot has an aircraft.
  assert.deepEqual(done({hasFlight:true,licences:0,aircraft:0}),["flight"]);
  assert.deepEqual(done({hasFlight:false,licences:1,aircraft:1}),["aircraft","licence"]);
});

test("the list ends with a flight and a licence, and claims nothing when the aircraft are unknown",()=>{
  assert.equal(gettingStartedDone({hasFlight:true,licences:1}),true);
  assert.deepEqual(gettingStartedSteps({hasFlight:true,licences:1,aircraft:0}),[]);
  assert.deepEqual(gettingStartedSteps({hasFlight:false,licences:0,aircraft:null}),[]);
});
