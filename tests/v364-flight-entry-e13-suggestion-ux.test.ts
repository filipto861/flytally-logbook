import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const gps=fs.readFileSync("components/kml-import-form.tsx","utf8");

test("3.5.2 GPS SERA suggestions are automatic but remain gated by canonical flight-context applicability",()=>{
  assert.match(gps,/const seraLandingSuggestionEnabled=sourceRequirements\?\.landingMode==="DAY_NIGHT",seraNightTimeSuggestionEnabled=sourceRequirements\?\.reviewNightIfr===true/);
  assert.doesNotMatch(gps,/nightDefinition==="SERA"/);
  assert.doesNotMatch(gps,/\bnightDefinition\b/);
});

test("3.5.2 Night-time state stays sticky and unavailable GPS evidence still falls back to manual entry",()=>{
  assert.match(gps,/GPS Night-time unavailable —/);
  assert.match(gps,/Enter manually/);
  assert.match(gps,/GPS does not prove IFR/);
});
