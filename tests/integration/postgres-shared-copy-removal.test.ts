import assert from "node:assert/strict";
import { before,beforeEach,test } from "node:test";
import { actAs } from "./server-modules.ts";
import { FRIEND,PILOT,THIRD,acceptedCopy,certification,certifiedFlight,certifyRow,connect,correctFlight,count,deleteFlight,enabled,fields,flight,flightIdOf,invite,page,plain,prepare,provenance,psql,request,requestSignature,restore,rows,run,shared,tryPsql,voidFlight,withoutRecencyRefresh,type Row } from "./shared-flight-fixture.ts";

// The recipient of a shared flight owns the copy: it can be removed like any other flight, without
// touching the flight of the source pilot and without losing where the copy came from.
before(async()=>{if(enabled)await prepare()});
beforeEach(()=>{if(enabled){connect();actAs(PILOT)}});

const same=(row:Row,...changing:string[])=>JSON.stringify(Object.entries(row).filter(([name])=>!changing.includes(name)));
const trashOf=(flightId:number)=>Number(psql(`SELECT id FROM deleted_flights WHERE original_flight_id=${flightId}`))||0;
const toTrash=async(id:number)=>{actAs(FRIEND);return run(deleteFlight(id))};
const archived=(flightId:number,kind:string)=>rows(`SELECT i.source_data FROM voided_flight_archive_items i JOIN voided_certified_flights v ON v.id=i.voided_flight_id WHERE v.original_flight_id=${flightId} AND i.item_kind='${kind}'`).map(item=>item.source_data as Row);
const review=async(id:number)=>{actAs(FRIEND);return page("connections/shared/[id]",{id:String(id)})};
/** Everything of the source pilot that an action on the copy must leave alone. */
const sourceSide=(id:number)=>JSON.stringify([flight(id),rows(`SELECT * FROM flight_verifications WHERE flight_id=${id} ORDER BY id`),rows(`SELECT * FROM flight_certified_revisions WHERE flight_id=${id} ORDER BY id`)]);

test("a certified copy can be removed through the normal removal, with its origin kept in the archive",{skip:!enabled},async()=>{
  for(const role of ["OBSERVER","SAFETY PILOT","PIC","INSTRUCTOR"]){
    const source=certifiedFlight(role==="INSTRUCTOR"?"DUAL":role==="PIC"?"SAFETY PILOT":"PIC",role==="PIC"?{commander:"Eva Mala"}:{}),{request:id,copy}=await acceptedCopy(source,role);
    certifyRow(copy);
    const origin=provenance(copy),before=sourceSide(source);
    actAs(FRIEND);
    assert.match(await voidFlight(copy),/^\/flights\?voided=1&audit=\d+$/,role);
    assert.equal(flight(copy),undefined);
    assert.deepEqual(archived(copy,"SOURCE_PROVENANCE"),[origin],`${role}: the archive says where the copy came from`);
    assert.deepEqual(archived(copy,"PARTICIPATION").map(item=>[item.id,item.status,item.participant_flight_id]),[[id,"accepted",copy]]);
    assert.equal(sourceSide(source),before,`${role}: the source pilot's flight and signatures are untouched`);
    // The same invitation is closed. It adds nothing any more.
    assert.deepEqual([request(id).status,request(id).participant_flight_id],["cancelled",null]);
    const flights=count(`flights WHERE user_id=${FRIEND}`);
    assert.equal(await review(id),null);
    const answer=await run(role==="INSTRUCTOR"?shared.signAndAddInstructorParticipation(id,fields()):shared.acceptSharedFlight(id));
    assert.match(answer,/^\/connections\?/);
    assert.equal(count(`flights WHERE user_id=${FRIEND}`),flights);
    // The source pilot can still remove the source flight.
    actAs(PILOT);assert.match(await voidFlight(source),/voided=1/,role);
  }
});

test("after a copy was removed, the source pilot can invite the same pilot again",{skip:!enabled},async()=>{
  const source=certifiedFlight(),{copy,request:id}=await acceptedCopy(source);
  certifyRow(copy);actAs(FRIEND);await voidFlight(copy);
  assert.equal(await invite(source,"OBSERVER"),id);
  assert.equal(request(id).status,"pending");
  actAs(FRIEND);
  const again=flightIdOf(await run(shared.acceptSharedFlight(id)));
  assert.ok(again&&again!==copy);
  assert.equal(provenance(again).source_flight_id,source);
});

test("a draft copy goes to the Trash and comes back complete",{skip:!enabled},async()=>{
  for(const [role,sourceRole] of [["OBSERVER","PIC"],["INSTRUCTOR","DUAL"]]){
    const source=certifiedFlight(sourceRole);
    psql(`INSERT INTO flight_tracks(user_id,flight_id,file_name,imported_at,point_count,distance_km,coordinates_json) VALUES(${PILOT},${source},'a.gpx',NOW(),2,1,'[]')`);
    const {copy,request:id}=await acceptedCopy(source,role),draft=flight(copy),origin=provenance(copy),before=sourceSide(source);
    assert.match(plain(await(actAs(FRIEND),page("flights/[id]",{id:String(copy)}))),/Trash/);
    assert.equal(await toTrash(copy),"/flights",role);
    assert.equal(flight(copy),undefined);
    assert.equal(sourceSide(source),before);
    assert.deepEqual([request(id).status,request(id).participant_flight_id],["accepted",null]);
    const restored=await restore(FRIEND,trashOf(copy));
    assert.equal(restored.error,undefined);
    const back=restored.flightId!;
    assert.equal(same(flight(back),"id","created_at","updated_at"),same(draft,"id","created_at","updated_at"));
    assert.equal(same(provenance(back),"id","participant_flight_id","updated_at"),same(origin,"id","participant_flight_id","updated_at"),"the origin is the same");
    assert.equal(request(id).participant_flight_id,back,"the invitation leads to the restored copy");
    assert.equal(count(`flight_tracks WHERE flight_id=${back}`),1);
    assert.equal(sourceSide(source),before);
  }
});

test("a copy in the Trash is not restored next to a new copy of the same flight",{skip:!enabled},async()=>{
  const {copy,request:id}=await acceptedCopy(certifiedFlight());
  // The pilot had changed the draft, so that comparing date, times and route finds nothing.
  psql(`UPDATE flights SET departure='LKTB' WHERE id=${copy}`);
  assert.equal(await toTrash(copy),"/flights");
  actAs(FRIEND);const next=flightIdOf(await run(shared.acceptSharedFlight(id)));
  assert.ok(next);
  const before=count(`flights WHERE user_id=${FRIEND}`),refused=await restore(FRIEND,trashOf(copy));
  assert.match(refused.error??"",/already added this shared flight again/);
  assert.equal(count(`flights WHERE user_id=${FRIEND}`),before);
  assert.equal(psql(`SELECT restored_at IS NULL FROM deleted_flights WHERE id=${trashOf(copy)}`),"t");
  assert.equal(await toTrash(next),"/flights");
  assert.ok((await restore(FRIEND,trashOf(copy))).flightId,"it can be restored once the other copy is gone");
});

test("a copy is restored although its source was removed, corrected or disconnected meanwhile",{skip:!enabled},async()=>{
  for(const change of ["removed","corrected","disconnected"]){
    const source=certifiedFlight(),{copy}=await acceptedCopy(source),origin=provenance(copy);
    assert.equal(await toTrash(copy),"/flights");
    if(change==="removed"){actAs(PILOT);assert.match(await voidFlight(source),/voided=1/)}
    if(change==="corrected")await correctFlight(source);
    if(change==="disconnected")psql(`UPDATE pilot_connections SET status='cancelled' WHERE requester_user_id=${PILOT}`);
    const {flightId,error}=await restore(FRIEND,trashOf(copy));
    assert.equal(error,undefined,change);
    const back=provenance(flightId!);
    assert.equal(same(back,"id","participant_flight_id","updated_at","source_voided_flight_id"),same(origin,"id","participant_flight_id","updated_at","source_voided_flight_id"),change);
    assert.equal(back.source_voided_flight_id===null,change!=="removed",`${change}: the link to the removal record of the source`);
    connect();
  }
});

test("only the owner of a copy can remove or restore it",{skip:!enabled},async()=>{
  const {copy}=await acceptedCopy(certifiedFlight());
  for(const other of [PILOT,THIRD]){actAs(other);await run(deleteFlight(copy));assert.ok(flight(copy))}
  assert.equal(await toTrash(copy),"/flights");
  for(const other of [PILOT,THIRD])assert.ok((await restore(other,trashOf(copy))).error);
  certifyRow((await acceptedCopy(certifiedFlight())).copy);
  const certified=Number(psql(`SELECT MAX(id) FROM flights WHERE user_id=${FRIEND}`));
  for(const other of [PILOT,THIRD]){actAs(other);await voidFlight(certified);assert.ok(flight(certified)?.certified_at)}
});

test("the origin of a copy is deleted only together with an archive that holds it",{skip:!enabled},async()=>{
  const {copy}=await acceptedCopy(certifiedFlight());
  const refuse=(statement:string,reason:RegExp)=>{const result=tryPsql(statement);assert.notEqual(result.status,0,statement);assert.match(String(result.stderr),reason)};
  refuse(`DELETE FROM flight_source_provenance WHERE participant_flight_id=${copy}`,/provenance is immutable/);
  refuse(`DELETE FROM flights WHERE id=${copy}`,/provenance is immutable/);
  const archive=(origin:string)=>`BEGIN;INSERT INTO deleted_flights(user_id,original_flight_id,delete_token,flight_data) SELECT f.user_id,f.id,'forged-'||f.id,to_jsonb(f)||${origin} FROM flights f JOIN flight_source_provenance p ON p.participant_flight_id=f.id WHERE f.id=${copy};DELETE FROM flights WHERE id=${copy};COMMIT`;
  refuse(archive("'{}'"),/provenance is immutable/);
  refuse(archive("jsonb_build_object('source_provenance',to_jsonb(p)||'{\"source_revision\":2}')"),/provenance is immutable/);
  assert.ok(provenance(copy));
  // The flight has to be gone as well: a complete archive next to the active copy is not enough.
  const inTrash=(user:number,restored="NULL")=>`INSERT INTO deleted_flights(user_id,original_flight_id,delete_token,flight_data,restored_at) SELECT ${user},f.id,'evidence-'||f.id||'-'||random(),to_jsonb(f)||jsonb_build_object('source_provenance',to_jsonb(p)),${restored} FROM flights f JOIN flight_source_provenance p ON p.participant_flight_id=f.id WHERE f.id=${copy}`;
  refuse(`BEGIN;${inTrash(FRIEND)};DELETE FROM flight_source_provenance WHERE participant_flight_id=${copy};COMMIT`,/provenance is immutable/);
  // A Trash item that was already restored, or that belongs to another pilot, is no evidence for this copy.
  refuse(`BEGIN;${inTrash(FRIEND,"NOW()")};DELETE FROM flights WHERE id=${copy};COMMIT`,/provenance is immutable/);
  refuse(`BEGIN;${inTrash(THIRD)};DELETE FROM flights WHERE id=${copy};COMMIT`,/provenance is immutable/);
  // The same for the archive of a removed flight: written by another transaction, or for another pilot.
  const tombstone=(user:number)=>`WITH v AS(INSERT INTO voided_certified_flights(user_id,original_flight_id,record_revision,certification_hash,certification_version,certified_at,flight_snapshot,flight_snapshot_sha256,voided_by_user_id,void_reason,operation_token)
      SELECT ${user},f.id,1,'hash',8,NOW(),to_jsonb(f),repeat('a',64),${user},'Entered by mistake',gen_random_uuid() FROM flights f WHERE f.id=${copy} RETURNING id)
    INSERT INTO voided_flight_archive_items(voided_flight_id,item_kind,source_key,source_data,source_sha256) SELECT v.id,'SOURCE_PROVENANCE',p.id::text,to_jsonb(p),repeat('a',64) FROM v,flight_source_provenance p WHERE p.participant_flight_id=${copy}`;
  // Written without triggers, because the application can never store an archive next to an active flight.
  const plant=(user:number)=>psql(`BEGIN;SET LOCAL session_replication_role=replica;${tombstone(user)};COMMIT`),clear=()=>psql(`BEGIN;SET LOCAL session_replication_role=replica;DELETE FROM voided_flight_archive_items WHERE voided_flight_id IN (SELECT id FROM voided_certified_flights WHERE original_flight_id=${copy});DELETE FROM voided_certified_flights WHERE original_flight_id=${copy};COMMIT`);
  plant(FRIEND);refuse(`DELETE FROM flights WHERE id=${copy}`,/provenance is immutable/);clear();
  refuse(`BEGIN;SET LOCAL session_replication_role=replica;${tombstone(THIRD)};SET LOCAL session_replication_role=origin;DELETE FROM flights WHERE id=${copy};COMMIT`,/provenance is immutable/);
  assert.ok(provenance(copy));
  // An application that does not know about the origin cannot restore half of a copy.
  await toTrash(copy);
  refuse(`UPDATE deleted_flights SET restored_at=NOW(),restored_flight_id=1 WHERE id=${trashOf(copy)}`,/without its source provenance/);
});

test("signing for a flight that is in the logbook in another role says what happened to the logbook",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL"),{copy}=await acceptedCopy(source),id=await requestSignature(source),before=JSON.stringify(flight(copy));
  assert.doesNotMatch(await review(id)??"",/add FI entry/,"an entry that cannot be added is not offered");
  actAs(FRIEND);
  assert.equal(await run(shared.signAndAddInstructorParticipation(id,fields())),`/connections/shared/${id}`);
  assert.equal(psql(`SELECT status FROM flight_verifications WHERE flight_id=${source}`),"signed");
  const html=await review(id)??"",text=plain(html);
  assert.match(text,/Your signature is recorded\. No FI entry was added: your logbook already has this flight with the role OBSERVER\./);
  assert.match(text,/move that draft to the Trash/);
  assert.match(html,new RegExp(`href="/flights/${copy}"`));
  assert.doesNotMatch(text,/FI ENTRY ADDED/);
  assert.equal(JSON.stringify(flight(copy)),before,"the entry was not changed");
  // The way that the page describes works.
  assert.equal(await toTrash(copy),"/flights");
  assert.match(plain(await review(id)),/Add FI entry to my logbook/);
  const entry=flightIdOf(await run(shared.signAndAddInstructorParticipation(id,fields())));
  assert.equal(flight(entry).role,"FI");
  assert.match(plain(await review(id)),/FI ENTRY ADDED/);
});

test("a certified entry in another role is left alone, and removing it makes room for the FI entry",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL"),{copy}=await acceptedCopy(source),id=await requestSignature(source);
  certifyRow(copy);const before=JSON.stringify(flight(copy));
  actAs(FRIEND);await run(shared.signAndAddInstructorParticipation(id,fields()));
  const text=plain(await review(id));
  assert.match(text,/That entry is certified, so it was not changed/);
  assert.equal(JSON.stringify(flight(copy)),before);
  actAs(FRIEND);assert.match(await voidFlight(copy),/voided=1/);
  assert.equal(request(id).status,"accepted","the signature request is not the invitation the copy came from");
  assert.equal(flight(flightIdOf(await run(shared.signAndAddInstructorParticipation(id,fields())))).role,"FI");
});

test("signing a corrected revision says that the entry from the earlier revision was kept",{skip:!enabled},async()=>{
  for(const [state,change] of [["draft","note='Corrected'"],["certified","note='Corrected'"],["certified","departure='LKTB'"]]){
    const source=certifiedFlight("DUAL"),{copy}=await acceptedCopy(source,"INSTRUCTOR");
    if(state==="certified")certifyRow(copy);
    const before=JSON.stringify([flight(copy),provenance(copy)]),flights=count(`flights WHERE user_id=${FRIEND}`);
    await correctFlight(source,change);
    const id=await requestSignature(source);
    actAs(FRIEND);
    assert.equal(await run(shared.signAndAddInstructorParticipation(id,fields())),`/connections/shared/${id}`,`${state}, ${change}`);
    assert.equal(count(`flight_verifications WHERE flight_id=${source} AND record_revision=2 AND status='signed'`),1);
    const text=plain(await review(id));
    assert.match(text,/Your signature is recorded\. No FI entry was added: your logbook already has the entry from revision 1 of this flight\./);
    assert.match(text,state==="draft"?/move that draft to the Trash/:/That entry is certified, so it was not changed/);
    assert.equal(JSON.stringify([flight(copy),provenance(copy)]),before);
    assert.equal(count(`flights WHERE user_id=${FRIEND}`),flights,"the flight is not logged twice");
  }
});

test("accepting a corrected revision says that the entry from the earlier revision was kept",{skip:!enabled},async()=>{
  const source=certifiedFlight(),{copy}=await acceptedCopy(source),flights=count(`flights WHERE user_id=${FRIEND}`);
  await correctFlight(source,"arrival='LKTB'");
  const id=await invite(source,"OBSERVER");actAs(FRIEND);
  await run(shared.acceptSharedFlight(id));
  assert.equal(count(`flights WHERE user_id=${FRIEND}`),flights);
  const html=await review(id)??"";
  assert.match(plain(html),/Your logbook already has the entry from revision 1 of this flight\./);
  assert.match(html,new RegExp(`href="/flights/${copy}"`));
});

test("a completed certification, correction or removal is reported as done although recency could not be refreshed",{skip:!enabled},async()=>{
  const id=certifiedFlight(),later=/recency overview could not be refreshed yet\. It will be refreshed later/i;
  await withoutRecencyRefresh(async()=>{
    actAs(PILOT);
    assert.equal(await run(certification.startCertifiedCorrection(id,fields({reason:"Wrong value recorded"}))),`/flights/${id}?recency=later`);
    assert.equal(flight(id).certified_at,null);
    assert.equal(await run(certification.certifyFlight(id,fields({confirm:"certify"}))),`/flights/${id}?recency=later`);
    assert.ok(flight(id).certified_at);
    const target=await voidFlight(id);
    assert.match(target,/^\/flights\?voided=1&audit=\d+&recency=later$/);
    assert.equal(flight(id),undefined);
    const list=plain(await page("flights",{},Object.fromEntries(new URL(target,"http://localhost").searchParams)));
    assert.match(list,/Certified flight removed from the active logbook/);assert.match(list,later);
  });
  const other=certifiedFlight();actAs(PILOT);
  assert.match(plain(await page("flights/[id]",{id:String(other)},{recency:"later"})),later);
  assert.doesNotMatch(plain(await page("flights/[id]",{id:String(other)})),later);
  assert.doesNotMatch(await voidFlight(other),/recency/,"nothing is said when the refresh worked");
});
