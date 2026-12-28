import assert from "node:assert/strict";
import test from "node:test";
import { flightCertificationHash } from "../lib/certification-integrity.ts";
import { validateBackupCertificationHistory } from "../lib/backup-certification.ts";
import { validateVoidHistoryRelationships,type PortableBackup } from "../lib/portable-backup.ts";
import { tombstoneHoldsRevision,voidedRevisionSnapshot } from "../lib/voided-revision.ts";

type Row=Record<string,unknown>;
const user=42,at="2026-08-25T09:00:00Z",later="2026-08-26T09:00:00Z";
const certified=(revision:number,values:Row={}):Row=>{
  const row:Row={id:101,user_id:user,date:"2026-08-25",evidence:"EASA",registration:"OK-BID",aircraft_type:"B23",aircraft_class:"SEP",departure:"LKLT",arrival:"LKBE",off_block:"08:00",on_block:"09:00",role:"PIC",pic_minutes:60,record_revision:revision,correction_reason:revision>1?"Route":"",certified_at:at,certified_by_user_id:user,certification_version:8,...values};
  return{...row,certification_hash:flightCertificationHash(row,user,8)};
};
const r1=certified(1),current=certified(2,{arrival:"LKPR"});
const tombstone:Row={id:701,user_id:user,original_flight_id:101,record_revision:2,certification_hash:current.certification_hash,certification_version:8,certified_at:at,certified_by_user_id:user,flight_snapshot:current};
const revisionRow:Row={id:501,flight_id:101,user_id:user,revision_number:1,snapshot_data:r1,certification_hash:r1.certification_hash,certification_version:8,certified_at:at,superseded_at:later,correction_reason:"Route"};
const archive=(snapshot:Row):Row=>({id:801,voided_flight_id:701,source_revision_id:501,revision_number:1,certification_hash:r1.certification_hash,certification_version:8,certified_at:"2026-08-25T09:00:00.000Z",superseded_at:later,correction_reason:"Route",snapshot_data:snapshot});
const shapes:Array<[string,Row,(change:Row)=>Row]>=[
  ["the whole revision row",archive(revisionRow),change=>archive({...revisionRow,snapshot_data:{...r1,...change}})],
  ["the flight itself",archive(r1),change=>archive({...r1,...change})],
];
/** Both checks that every backup goes through. */
function check(revision:Row){
  const empty=Object.fromEntries(["flights","fstd_sessions","flight_certified_revisions","fstd_certified_revisions","voided_flight_verifications","voided_flight_archive_items","flight_source_provenance"].map(name=>[name,[]]));
  const backup={...empty,version:14,profile:{id:user},voided_certified_flights:[tombstone],voided_flight_certified_revisions:[revision]} as unknown as PortableBackup;
  validateVoidHistoryRelationships(backup);validateBackupCertificationHistory(backup,user);
}

test("both stored shapes of an archived revision are read",()=>{
  for(const [name,row] of shapes){assert.deepEqual(voidedRevisionSnapshot(row,tombstone),r1,name);check(row)}
});

test("a changed archived revision is refused in both shapes",()=>{
  for(const [name,row,changed] of shapes){
    for(const change of [{id:102},{user_id:43},{record_revision:2}]){assert.equal(voidedRevisionSnapshot(changed(change),tombstone),null);assert.throws(()=>check(changed(change)),/does not match/,`${name} ${JSON.stringify(change)}`)}
    for(const change of [{arrival:"LKTB"},{pic_minutes:90},{correction_reason:"Other"}])assert.throws(()=>check(changed(change)),/failed fingerprint verification/,`${name} ${JSON.stringify(change)}`);
    for(const change of [{revision_number:2},{revision_number:0},{certification_hash:"0".repeat(64)},{voided_flight_id:702}])assert.throws(()=>check({...row,...change}),/./,`${name} ${JSON.stringify(change)}`);
    for(const snapshot of [null,[],"x"])assert.throws(()=>check({...row,snapshot_data:snapshot}),/does not match/);
  }
});

test("the archived revision row has to agree with the archive around it",()=>{
  for(const change of [{id:502},{flight_id:102},{user_id:43},{revision_number:2},{certification_hash:"0".repeat(64)},{certification_version:7},{certified_at:later},{superseded_at:at},{correction_reason:"Other"},{snapshot_data:null},{snapshot_data:"x"}])
    assert.throws(()=>check(archive({...revisionRow,...change})),/does not match/,JSON.stringify(change));
});

test("a tombstone holds its own revision and its archived ones, each with its exact hash",()=>{
  const revisions=[archive(revisionRow)],holds=(revision:unknown,hash:unknown,archived=revisions)=>tombstoneHoldsRevision(tombstone,archived,revision,hash);
  assert.ok(holds(2,current.certification_hash)&&holds(1,r1.certification_hash));
  for(const [revision,hash] of [[1,current.certification_hash],[2,r1.certification_hash],[3,r1.certification_hash],[1,""],[1,"0".repeat(64)]])assert.equal(holds(revision,hash),false);
  assert.equal(holds(1,r1.certification_hash,[{...revisions[0],voided_flight_id:702}]),false,"the archive of another flight");
});
