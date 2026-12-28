import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";

const read=(path:string)=>readFileSync(join(process.cwd(),path),"utf8");

test("N3-M1 GPS uses existing ready/parts/source context, not a new persistence validator",()=>{
  const gps=read("components/kml-import-form.tsx");
  assert.match(gps,/const gpsReviewItems:EntryReviewItem\[\]=\[\]/);
  assert.match(gps,/if\(!analysis\)/);
  assert.match(gps,/if\(!registration\)addGpsIssue/);
  assert.match(gps,/if\(requiresOperationEngine&&!operationType\)addGpsIssue/);
  assert.match(gps,/if\(requiresOperationEngine&&!engineType\)addGpsIssue/);
  assert.match(gps,/if\(gpsQualityNeedsAcknowledgement&&!gpsWarningAcknowledged\)addGpsIssue/);
  assert.match(gps,/!gpsSourceReviewReady\(review,sourceRequirements\)/);
  assert.match(gps,/const override=roleCrewOverrides\[index\]/);
  assert.match(gps,/roleCrewBufferReady\(override,selectedProfile\.evidence,picConnections\)/);
  assert.match(gps,/details\.open=true/);
  assert.match(gps,/target\?\.focus\(\{preventScroll:true\}\)/);
  assert.match(gps,/name="intent" value="draft"/);
  assert.match(gps,/name="intent" value="certify"/);
});


test("G1 GPS completion action reuses first missing review item before any fallback card focus",()=>{
  const gps=read("components/kml-import-form.tsx");
  const list=gps.indexOf("const gpsReviewItems:EntryReviewItem[]=[]");
  const action=gps.indexOf("const reviewImported=()=>{");
  const render=gps.indexOf('return <form ref={formRef} action={formAction} className="flight-form kml-wizard"');
  assert.ok(list>=0&&action>list&&render>action,"completion action must consume the populated live missing-item list");
  const body=gps.slice(action,render);
  assert.match(body,/const firstIssue=gpsReviewItems\[0\]/);
  assert.match(body,/if\(firstIssue\)\{firstIssue\.onSelect\(\);return\}/);
  assert.match(body,/\.flight-review-card\[data-ready="false"\]/,"fallback remains for unexpected no-item state");
  assert.match(gps,/onReview=\{reviewImported\}/);
  assert.match(gps,/const focusEntryIssue=\(selector:string,detailsSelector\?:string,partIndex\?:number\)=>/);
  assert.match(gps,/details\.open=true/);
  assert.doesNotMatch(body,/\.submit\(|requestSubmit\(/,"review action never saves a flight");
});
