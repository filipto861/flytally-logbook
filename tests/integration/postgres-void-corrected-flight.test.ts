import assert from "node:assert/strict";
import { before,beforeEach,test } from "node:test";
import { voidEvidenceSha256 } from "../../lib/void-evidence.ts";
import { actAs,importServerModule } from "./server-modules.ts";
import { FRIEND,PILOT,THIRD,acceptedCopy,certifiedFlight,certifyRow,connect,correctFlight,count,deleteFlight,enabled,flight,flightIdOf,invite,page,plain,prepare,provenance,psql,restore,rows,run,shared,tryPsql,voidFlight,type Row } from "./shared-flight-fixture.ts";

// Removing a certified flight that was corrected before: its earlier revisions go into the archive, the copies of
// those revisions in other logbooks stay bound to them, and the pilot's backups remain valid.
before(async()=>{
  if(!enabled)return;
  await prepare();
  psql(`INSERT INTO pilot_connections(requester_user_id,recipient_user_id,relationship,status,requester_label,recipient_label,accepted_at) VALUES(${PILOT},${THIRD},'pilot','accepted','friend','friend',NOW())`);
});
beforeEach(()=>{if(enabled){connect();actAs(PILOT)}});

const trashOf=(id:number)=>Number(psql(`SELECT id FROM deleted_flights WHERE original_flight_id=${id} ORDER BY id DESC LIMIT 1`));
const tombstoneOf=(id:number)=>rows(`SELECT * FROM voided_certified_flights WHERE original_flight_id=${id}`)[0];
const archivedRevisions=(id:number)=>rows(`SELECT r.revision_number,r.certification_hash FROM voided_flight_certified_revisions r JOIN voided_certified_flights v ON v.id=r.voided_flight_id WHERE v.original_flight_id=${id} ORDER BY 1`);
const removeSource=(id:number)=>{actAs(PILOT);return voidFlight(id)};

test("a corrected flight can be removed while pilots hold copies of its earlier revisions",{skip:!enabled},async()=>{
  for(const [state,revision] of [["draft",2],["certified",2],["draft",3],["certified",3]] as Array<[string,number]>){
    const name=`${state} copy, source at revision ${revision}`,source=certifiedFlight(),{copy}=await acceptedCopy(source),origin=provenance(copy);
    if(state==="certified")certifyRow(copy);
    const kept=JSON.stringify(flight(copy));
    await correctFlight(source);
    if(revision===3)await correctFlight(source,"note='Corrected again'");
    assert.match(await removeSource(source),/^\/flights\?voided=1&audit=\d+$/,name);
    assert.equal(flight(source),undefined);
    const tombstone=tombstoneOf(source),bound=provenance(copy);
    assert.equal(tombstone.record_revision,revision);
    assert.equal(bound.source_voided_flight_id,tombstone.id,name);
    const same=(row:Row)=>JSON.stringify({...row,source_voided_flight_id:0,updated_at:0});
    assert.equal(same(bound),same(origin),`${name}: nothing else in the origin changed`);
    assert.ok(archivedRevisions(source).some(row=>row.revision_number===1&&row.certification_hash===origin.source_hash),"the archive holds the revision that was copied");
    assert.equal(JSON.stringify(flight(copy)),kept,`${name}: the copy is intact`);
    // The recipient can still remove the copy.
    actAs(FRIEND);
    if(state==="certified"){assert.match(await voidFlight(copy),/voided=1/,name);assert.equal(flight(copy),undefined);continue}
    assert.equal(await run(deleteFlight(copy)),"/flights");
    const back=await restore(FRIEND,trashOf(copy));
    assert.equal(back.error,undefined,name);
    assert.equal(provenance(back.flightId!).source_voided_flight_id,tombstone.id);
  }
});

test("copies of different revisions are each bound to the archive that holds their own revision",{skip:!enabled},async()=>{
  const source=certifiedFlight(),first=(await acceptedCopy(source)).copy;
  await correctFlight(source);
  const id=await invite(source,"OBSERVER",THIRD);actAs(THIRD);
  const second=flightIdOf(await run(shared.acceptSharedFlight(id)));assert.ok(second);
  await correctFlight(source,"note='Corrected again'");
  assert.match(await removeSource(source),/voided=1/);
  const tombstone=tombstoneOf(source);
  assert.deepEqual([first,second].map(copy=>[provenance(copy).source_revision,provenance(copy).source_voided_flight_id]),[[1,tombstone.id],[2,tombstone.id]]);
});

test("a draft copy in the Trash finds the archived revision of a source that was corrected and removed meanwhile",{skip:!enabled},async()=>{
  const source=certifiedFlight(),{copy}=await acceptedCopy(source);
  actAs(FRIEND);assert.equal(await run(deleteFlight(copy)),"/flights");
  await correctFlight(source);
  assert.match(await removeSource(source),/voided=1/);
  const back=await restore(FRIEND,trashOf(copy));
  assert.equal(back.error,undefined);
  assert.equal(provenance(back.flightId!).source_voided_flight_id,tombstoneOf(source).id);
});

test("the origin of a copy is bound only to an archive that holds exactly its revision and hash",{skip:!enabled},async()=>{
  const source=certifiedFlight(),{copy}=await acceptedCopy(source);
  const other=certifiedFlight();await correctFlight(other);
  await correctFlight(source);
  // Another hash or another revision number than the archive holds: the source stays as it is.
  for(const change of ["source_hash=repeat('0',64)","source_revision=2","source_revision=7"]){
    const before=JSON.stringify([flight(source),rows(`SELECT * FROM flight_certified_revisions WHERE flight_id=${source}`)]),origin=provenance(copy);
    const without=(statement:string)=>psql(`BEGIN;SET LOCAL session_replication_role=replica;${statement};COMMIT`);
    without(`UPDATE flight_source_provenance SET ${change} WHERE participant_flight_id=${copy}`);
    actAs(PILOT);assert.equal(await voidFlight(source),"",`${change}: not removed`);
    assert.equal(JSON.stringify([flight(source),rows(`SELECT * FROM flight_certified_revisions WHERE flight_id=${source}`)]),before,change);
    assert.equal(tombstoneOf(source),undefined);
    without(`UPDATE flight_source_provenance SET source_hash='${String(origin.source_hash)}',source_revision=${Number(origin.source_revision)} WHERE participant_flight_id=${copy}`);
  }
  assert.match(await removeSource(source),/voided=1/);assert.match(await removeSource(other),/voided=1/);
  const tombstone=tombstoneOf(source),foreign=tombstoneOf(other),target=certifiedFlight("PIC",{},FRIEND),[r1]=archivedRevisions(source);
  const add=(revision:number,hash:unknown,voided:unknown)=>tryPsql(`INSERT INTO flight_source_provenance(participant_flight_id,participant_user_id,source_flight_id,source_user_id,source_revision,source_hash,participant_role,source_voided_flight_id) VALUES(${target},${FRIEND},${source},${PILOT},${revision},'${String(hash)}','OBSERVER',${Number(voided)})`);
  for(const [revision,hash,voided] of [[1,"0".repeat(64),tombstone.id],[1,tombstone.certification_hash,tombstone.id],[2,r1.certification_hash,tombstone.id],[1,r1.certification_hash,foreign.id]] as Array<[number,unknown,unknown]>){
    const refused=add(revision,hash,voided);
    assert.notEqual(refused.status,0);assert.match(String(refused.stderr),/does not match its source tombstone/);
  }
  assert.equal(add(1,r1.certification_hash,tombstone.id).status,0,"the archived revision itself is accepted");
  // Once bound, the origin is final.
  for(const change of [`source_voided_flight_id=${Number(foreign.id)}`,"source_voided_flight_id=NULL","source_revision=2"])assert.match(String(tryPsql(`UPDATE flight_source_provenance SET ${change} WHERE participant_flight_id=${copy}`).stderr),/provenance is immutable/);
});

type Backup=Record<string,unknown>&{voided_flight_certified_revisions:Row[]};
test("the backups of a pilot who removed a corrected flight stay valid, and a changed revision is still found",{skip:!enabled},async()=>{
  const portable=await importServerModule<{parsePortableBackup:(text:string)=>Promise<{backup:Backup;digest:string}>;portableBackupDigest:(text:string)=>Promise<string>}>("lib/portable-backup.ts");
  const {validateBackupCertificationHistory}=await importServerModule<{validateBackupCertificationHistory:(backup:object,userId:number)=>object}>("lib/backup-certification.ts");
  const center=await importServerModule<{createStoredBackup:(userId:number,kind:string)=>Promise<{id:number}|null>;loadStoredBackup:(userId:number,id:number)=>Promise<{backup:Backup;json:string}>}>("lib/backup-center.ts");
  const {prepareExactAccountRestore}=await importServerModule<{prepareExactAccountRestore:(userId:number,backup:object,digest:string,options:object)=>Promise<{preview:{add:Record<string,number>}}>}>("lib/account-restore-v6.ts");
  const {getSystemHealth}=await importServerModule<{getSystemHealth:(userId:number)=>Promise<{backupStatus:string}>}>("lib/system-health.ts");
  const source=certifiedFlight();await acceptedCopy(source);await correctFlight(source);await removeSource(source);
  const id=Number(tombstoneOf(source).id),stored=await center.createStoredBackup(PILOT,"manual");
  assert.ok(stored);
  assert.equal((await getSystemHealth(PILOT)).backupStatus,"verified");
  const {json}=await center.loadStoredBackup(PILOT,stored.id),{backup,digest}=await portable.parsePortableBackup(json);
  const target=(from:Backup)=>from.voided_flight_certified_revisions.find(row=>Number(row.voided_flight_id)===id)!;
  assert.ok("snapshot_data" in (target(backup).snapshot_data as Row),"the archive holds the whole revision row");
  validateBackupCertificationHistory(backup,PILOT);
  assert.equal((await prepareExactAccountRestore(PILOT,backup,digest,{authenticity:"verified"})).preview.add.voided_flight_certified_revisions,0);
  // The audit page of the removed flight reads the same archive.
  actAs(PILOT);
  const audit=plain(await page("audit/voided-flights/[id]",{id:String(id)}));
  assert.match(audit,/Revision 1 .*?archive verified/);
  assert.doesNotMatch(audit,/mismatch/i);
  // Somebody edits the archived flight and recalculates the checksum of the file, and then the one of the archive too.
  const repack=async(change:(revision:Row)=>void)=>{
    const {integrity:_integrity,...payload}=JSON.parse(json) as Backup;change(target(payload as Backup));
    return JSON.stringify({...payload,integrity:{algorithm:"SHA-256",payload_sha256:await portable.portableBackupDigest(JSON.stringify(payload))}});
  };
  const inner=(revision:Row)=>(revision.snapshot_data as Row).snapshot_data as Row,rehash=(revision:Row)=>{revision.snapshot_sha256=voidEvidenceSha256(revision.snapshot_data)};
  await assert.rejects(async()=>portable.parsePortableBackup(await repack(row=>{inner(row).arrival="LKTB"})),/SHA-256 does not match/);
  const edited=await portable.parsePortableBackup(await repack(row=>{inner(row).arrival="LKTB";rehash(row)}));
  assert.throws(()=>validateBackupCertificationHistory(edited.backup,PILOT),/failed fingerprint verification/);
  await assert.rejects(async()=>portable.parsePortableBackup(await repack(row=>{inner(row).id=1;rehash(row)})),/does not match its source tombstone history/);
  await assert.rejects(async()=>portable.parsePortableBackup(await repack(row=>{(row.snapshot_data as Row).certification_hash="0".repeat(64);rehash(row)})),/does not match its source tombstone history/);
  assert.equal(count(`voided_flight_certified_revisions WHERE voided_flight_id=${id}`),1);
});
