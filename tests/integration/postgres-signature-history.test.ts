import assert from "node:assert/strict";
import { signVerificationPayload } from "../../lib/verification-signature.ts";
import { before,beforeEach,test } from "node:test";
import { verificationCryptographicStatus } from "../../lib/authority-verification.ts";
import { evaluateBplBaseClass } from "../../lib/balloon-recency.ts";
import { verifyFlightCertification } from "../../lib/certification-integrity.ts";
import { evaluateLaplH } from "../../lib/helicopter-recency.ts";
import { evaluateLaplA } from "../../lib/recency-engine.ts";
import { evaluateSplSailplane } from "../../lib/spl-recency.ts";
import { actAs,importServerModule } from "./server-modules.ts";
import { FRIEND,FRIEND_NAME,PILOT,THIRD,certifiedFlight,connect,correctFlight,count,enabled,fields,flight,flightIdOf,instructor,invite,page,plain,prepare,psql,request,requestSignature,rows,run,shared,tryPsql,voidFlight,withoutRecencyRefresh } from "./shared-flight-fixture.ts";

// A signature, its revocation and the next signature are three facts. Each of them stays readable,
// for the pilot whose flight it is and for nobody who has no part in it.
before(async()=>{if(enabled)await prepare()});
beforeEach(()=>{if(enabled){connect();actAs(PILOT)}});

const live=(flightId:number)=>rows(`SELECT * FROM flight_verifications WHERE flight_id=${flightId} ORDER BY id`);
const history=(flightId:number)=>rows(`SELECT * FROM flight_verification_history WHERE flight_id=${flightId} ORDER BY id`);
const sign=async(id:number)=>{actAs(FRIEND);return run(shared.signOnlyInstructorParticipation(id,fields()))};
const revoke=async(flightId:number,reason:string,as=FRIEND)=>{actAs(as);await instructor.revokeFlightVerification(fields({verification_id:Number(live(flightId)[0].id),reason}))};
/** Signed, revoked and signed again by the same instructor. */
async function signedTwice(reason="Wrong exercise signed"){
  const source=certifiedFlight("DUAL"),id=await requestSignature(source);
  await sign(id);await revoke(source,reason);await sign(id);
  return{source,id};
}
async function backupOf(userId:number){
  const {openAccountBackup}=await importServerModule<{openAccountBackup:(userId:number)=>Promise<{text:AsyncIterable<string>}>}>("lib/account-backup.ts");
  let json="";for await(const part of (await openAccountBackup(userId)).text)json+=part;
  return json;
}

test("signing again after a revocation keeps the first signature and the revocation",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL"),id=await requestSignature(source);
  await sign(id);
  const first=live(source)[0];
  await revoke(source,"Wrong exercise signed");
  const revoked=live(source)[0];
  psql(`UPDATE users SET display_name='Renamed Instructor' WHERE id=${FRIEND}`);
  try{await sign(id)}finally{psql(`UPDATE users SET display_name='${FRIEND_NAME}' WHERE id=${FRIEND}`)}
  const again=live(source);
  assert.equal(again.length,1);
  assert.deepEqual([again[0].status,again[0].revoked_at,again[0].revocation_reason],["signed",null,""],"the live row is the newest signature");
  const entries=history(source);
  assert.deepEqual(entries.map(entry=>[entry.status,entry.origin]),[["signed","recorded"],["revoked","recorded"],["signed","recorded"]]);
  for(const entry of entries){
    assert.deepEqual([entry.verification_id,entry.flight_user_id,entry.signer_user_id,entry.record_revision,entry.flight_hash,entry.verification_role],[first.id,PILOT,FRIEND,1,flight(source).certification_hash,"INSTRUCTOR"]);
    assert.equal(verificationCryptographicStatus(entry),"verified","every entry can still be checked against its own server signature");
  }
  assert.deepEqual(entries.map(entry=>(entry.credential_snapshot as {identity:string}).identity),[FRIEND_NAME,FRIEND_NAME,"Renamed Instructor"]);
  assert.deepEqual([entries[0].signed_at,entries[1].signed_at,entries[1].revoked_at,entries[1].revocation_reason],[first.signed_at,first.signed_at,revoked.revoked_at,"Wrong exercise signed"]);
  assert.deepEqual([entries[2].signed_at,entries[2].revoked_at,entries[2].revocation_reason],[again[0].signed_at,null,""]);
});

test("a history entry can be neither changed nor deleted",{skip:!enabled},async()=>{
  const {source}=await signedTwice(),before=JSON.stringify(history(source));
  for(const statement of [`UPDATE flight_verification_history SET revocation_reason='' WHERE flight_id=${source}`,`DELETE FROM flight_verification_history WHERE flight_id=${source}`]){
    const refused=tryPsql(statement);
    assert.notEqual(refused.status,0);assert.match(String(refused.stderr),/history is immutable/);
  }
  assert.equal(JSON.stringify(history(source)),before);
});

test("the certification audit and the verification report show every signature and revocation, only to the pilot",{skip:!enabled},async()=>{
  const {source}=await signedTwice("Signed the wrong lesson"),id=String(source);
  for(const file of ["flights/[id]/audit","flights/[id]/verification-report"]){
    actAs(PILOT);const text=plain(await page(file,{id}));
    assert.equal(text.match(/Signed the wrong lesson/g)?.length,1,file);
    assert.equal(text.match(/R1 · Browser Friend · INSTRUCTOR/g)?.length,3,file);
    for(const other of [FRIEND,THIRD]){actAs(other);assert.equal(await page(file,{id}),null,`${file} is private to the pilot`)}
  }
  actAs(PILOT);
  assert.match(plain(await page("flights/[id]/verification-report",{id})),/Active signed verifications 1 Revocations recorded 1/);
});

test("the printed logbook says when the signature of a certified flight was revoked",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL",{date:"2026-08-08"}),id=await requestSignature(source),range={from:"2026-08-08",to:"2026-08-08"};
  const printed=async()=>{actAs(PILOT);return plain(await page("print",{},range))};
  assert.doesNotMatch(await printed(),/SIGNED|SIGNATURE REVOKED/);
  await sign(id);
  assert.match(await printed(),/FI SIGNED: Browser Friend/);
  await revoke(source,"Wrong exercise signed");
  const text=await printed();
  assert.match(text,/SIGNATURE REVOKED \d{4}-\d{2}-\d{2}: Browser Friend/);assert.doesNotMatch(text,/FI SIGNED/);
  await sign(id);
  const again=await printed();
  assert.match(again,/FI SIGNED: Browser Friend/);assert.match(again,/SIGNATURE REVOKED/,"the earlier revocation stays visible");
});

test("a signature given in person or through an earlier approval is recorded as well",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL"),approval=Number(psql(`INSERT INTO instructor_flight_approvals(flight_id,student_user_id,instructor_user_id,record_revision,flight_hash,status) SELECT id,user_id,${FRIEND},1,certification_hash,'pending' FROM flights WHERE id=${source} RETURNING id`));
  actAs(FRIEND);await instructor.approveInstructorFlight(approval,fields({confirm:"approve"}));
  await revoke(source,"Approved by mistake");
  assert.deepEqual(history(source).map(entry=>entry.status),["signed","revoked"]);
  const paper=certifiedFlight("DUAL");
const paperHash=String(flight(paper).certification_hash),credentialSnapshot={identity:"On paper"},signature=signVerificationPayload({flightId:paper,flightUserId:PILOT,signerUserId:null,recordRevision:1,flightHash:paperHash,verificationRole:"INSTRUCTOR",credentialSnapshot});
  psql(`INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,payload_hash,credential_snapshot,server_signature,status,signed_at) VALUES(${paper},${PILOT},NULL,'INSTRUCTOR',1,'${paperHash}','${paperHash}','${JSON.stringify(credentialSnapshot)}','${signature}','signed',NOW())`);
  assert.deepEqual(history(paper).map(entry=>[entry.status,entry.signer_user_id]),[["signed",null]]);
});

// Before the next test: a backup that contains a corrected and then removed flight is refused for an unrelated reason.
test("a backup carries the history of both pilots who took part, and of nobody else",{skip:!enabled},async()=>{
  const {parsePortableBackup}=await importServerModule<{parsePortableBackup:(text:string)=>Promise<{backup:Record<string,unknown>&{version:number}}>}>("lib/portable-backup.ts");
  const {validateBackupCertificationHistory}=await importServerModule<{validateBackupCertificationHistory:(backup:object,userId:number)=>object}>("lib/backup-certification.ts");
  const {source}=await signedTwice("Kept in the backup");
  for(const user of [PILOT,FRIEND]){
    const {backup}=await parsePortableBackup(await backupOf(user)),entries=(backup.flight_verification_history as Array<Record<string,unknown>>).filter(entry=>Number(entry.flight_id)===source);
    assert.deepEqual(entries.map(entry=>entry.status),["signed","revoked","signed"]);
    validateBackupCertificationHistory(backup,user);
    const forged=structuredClone(backup),target=(forged.flight_verification_history as Array<Record<string,unknown>>).find(entry=>Number(entry.flight_id)===source)!;
    target.credential_snapshot={identity:"Somebody else"};
    assert.throws(()=>validateBackupCertificationHistory(forged,user),/history .* failed HMAC verification/i);
  }
  const {backup}=await parsePortableBackup(await backupOf(THIRD));
  assert.deepEqual(backup.flight_verification_history,[]);
});

test("the history outlives a correction and the removal of the certified flight",{skip:!enabled},async()=>{
  const {source}=await signedTwice("Signed too early"),before=JSON.stringify(history(source));
  await correctFlight(source);
  assert.equal(JSON.stringify(history(source)),before,"a correction does not touch the signatures of revision 1");
  const target=await voidFlight(source),tombstone=/audit=(\d+)/.exec(target)?.[1]??"";
  assert.ok(tombstone,target);
  assert.equal(count(`flight_verifications WHERE flight_id=${source}`),0);
  assert.equal(JSON.stringify(history(source)),before);
  actAs(PILOT);assert.match(plain(await page("audit/voided-flights/[id]",{id:tombstone})),/Signed too early/);
  for(const other of [FRIEND,THIRD]){actAs(other);assert.equal(await page("audit/voided-flights/[id]",{id:tombstone}),null)}
});

test("adding the FI entry later does not sign again",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL"),id=await requestSignature(source);
  await sign(id);
  const signed=JSON.stringify(live(source));
  actAs(FRIEND);
  const entry=flightIdOf(await run(shared.signAndAddInstructorParticipation(id,fields())));
  assert.equal(flight(entry).role,"FI");
  assert.equal(JSON.stringify(live(source)),signed);
  assert.equal(history(source).length,1);
});

test("a signature is reported as given or revoked although the pilot's recency could not be refreshed",{skip:!enabled},async()=>{
  const source=certifiedFlight("DUAL"),id=await requestSignature(source);
  await withoutRecencyRefresh(async()=>{
    assert.equal(await sign(id),"/connections");
    assert.equal(live(source)[0].status,"signed");
    await revoke(source,"Wrong exercise signed");
    assert.equal(live(source)[0].status,"revoked");
    assert.equal(count(`user_notifications WHERE user_id=${PILOT} AND dedupe_key='verification-revoked:${live(source)[0].id}'`),1);
  });
});

test("a supervised solo flight signed by an instructor counts as experience",{skip:!enabled},async()=>{
  psql(`INSERT INTO pilot_licences(user_id,licence_type,licence_number,validity_mode) VALUES(${PILOT},'LAPL(A)','L-1','unlimited'),(${PILOT},'LAPL(H)','L-2','unlimited'),(${PILOT},'SPL','L-3','unlimited'),(${PILOT},'BPL','L-4','unlimited')`);
  const today=new Date().toISOString().slice(0,10);
  const recency=await importServerModule<{getRecencyStateForUser:(id:number)=>Promise<{evaluations:Array<{code:string;requirements:Array<{label:string;current:number}>}>}>}>("lib/recency-service.ts");
  const {getDashboardLaplFlights}=await importServerModule<{getDashboardLaplFlights:(id:number,day:string)=>Promise<Parameters<typeof evaluateLaplA>[0]>}>("lib/data/dashboard-lapl-flights.ts");
  const {getHelicopterRecencyStateForUser}=await importServerModule<{getHelicopterRecencyStateForUser:(id:number)=>Promise<{sourceFlights:Parameters<typeof evaluateLaplH>[0]}>}>("lib/helicopter-recency-service.ts");
  const {getSplRecencyStateForUser}=await importServerModule<{getSplRecencyStateForUser:(id:number)=>Promise<{sourceFlights:Parameters<typeof evaluateSplSailplane>[0]}>}>("lib/spl-recency-service.ts");
  const {getBalloonRecencyStateForUser}=await importServerModule<{getBalloonRecencyStateForUser:(id:number)=>Promise<{sourceFlights:Parameters<typeof evaluateBplBaseClass>[0]}>}>("lib/balloon-recency-service.ts");
  const first=(evaluation:{requirements:Array<{current:number}>})=>evaluation.requirements[0].current;
  const engines:Array<[string,Record<string,unknown>,()=>Promise<number>]>=[
    ["LAPL(A)",{},async()=>first((await recency.getRecencyStateForUser(PILOT)).evaluations.find(item=>item.code==="FCL.140.A")!)],
    ["LAPL(A) on the dashboard",{},async()=>first(evaluateLaplA(await getDashboardLaplFlights(PILOT,today),today,[]))],
    ["LAPL(H)",{registration:"OK-HEL",aircraft_class:"SEH",regulatory_category:"HELICOPTER",aircraft_type:"R22",aircraft_make:"Robinson",aircraft_model:"R22"},async()=>first(evaluateLaplH((await getHelicopterRecencyStateForUser(PILOT)).sourceFlights,today,"R22",[]))],
    ["SPL",{registration:"OK-1234",aircraft_class:"GLIDER",regulatory_category:"SAILPLANE",aircraft_type:"L-13",launch_method:"WINCH",launches:1},async()=>first(evaluateSplSailplane((await getSplRecencyStateForUser(PILOT)).sourceFlights,today,[]))],
    ["BPL",{registration:"OK-BAL1",aircraft_class:"BALLOON",regulatory_category:"BALLOON",balloon_class:"HOT_AIR_BALLOON",balloon_group:"A",balloon_operation:"FREE_FLIGHT"},async()=>first(evaluateBplBaseClass((await getBalloonRecencyStateForUser(PILOT)).sourceFlights,today,"HOT_AIR_BALLOON",[]))],
  ];
  for(const [name,aircraft,experience] of engines){
    const solo=certifiedFlight("SOLO",aircraft),before=await experience();
    const id=await invite(solo,"INSTRUCTOR");assert.ok(id,name);
    await sign(id);
    assert.equal(live(solo)[0].verification_role,"SUPERVISING PIC",`${name}: the stored role is unchanged`);
    assert.ok(await experience()>before,`${name}: the signed solo counts`);
    await revoke(solo,"Not supervised by me");
    assert.equal(await experience(),before,`${name}: a revoked signature does not count`);
  }
  // A supervising pilot's signature is no instructor signature for training received.
  const dual=certifiedFlight("DUAL"),count0=await engines[0][2]();
  psql(`INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,status,signed_at) SELECT id,user_id,${FRIEND},'SUPERVISING PIC',1,certification_hash,'signed',NOW() FROM flights WHERE id=${dual}`);
  assert.equal(await engines[0][2](),count0);
});

test("signing a solo flight changes nothing in the certified record",{skip:!enabled},async()=>{
  const solo=certifiedFlight("SOLO"),before=JSON.stringify(flight(solo)),id=await invite(solo,"INSTRUCTOR");
  await sign(id);
  assert.equal(JSON.stringify(flight(solo)),before);
  assert.equal(request(id).status,"accepted");
  assert.equal(verifyFlightCertification(flight(solo) as Parameters<typeof verifyFlightCertification>[0],PILOT).status,"verified");
});
