import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root=path.resolve(import.meta.dirname,"..");
const read=(file:string)=>fs.readFileSync(path.join(root,file),"utf8");


test("v1.33.5 preserves explicit aliases on critical joined action projections",()=>{
  const training=read("lib/training-verification.ts");
  const instructor=read("app/(protected)/flights/instructor-actions.ts");
  assert.match(training,/SELECT p[.]id,p[.]participant_user_id(?:,p[.]approval_id)? FROM flight_participations p JOIN flights f/);
  assert.match(instructor,/SELECT a[.]flight_id,a[.]student_user_id,a[.]record_revision/);
});
