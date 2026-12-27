import assert from "node:assert/strict";
import { before,beforeEach,test } from "node:test";
import { actAs,importServerModule } from "./server-modules.ts";
import { FRIEND,PILOT,certifiedFlight,connect,count,enabled,fields,flight,instructor,invite,page,plain,prepare,psql,request,rows,run,shared } from "./shared-flight-fixture.ts";

// A signature gives credit for supervised flight time, so only a pilot whom the student has connected as
// instructor can be asked for one and can give one. Any other connection can share a flight, but not sign it.
let experience:()=>Promise<number>;
before(async()=>{
  if(!enabled)return;
  await prepare();
  psql(`INSERT INTO pilot_licences(user_id,licence_type,licence_number,validity_mode) VALUES(${PILOT},'LAPL(A)','L-1','unlimited')`);
  const recency=await importServerModule<{getRecencyStateForUser:(id:number)=>Promise<{evaluations:Array<{code:string;requirements:Array<{current:number}>}>}>}>("lib/recency-service.ts");
  experience=async()=>(await recency.getRecencyStateForUser(PILOT)).evaluations.find(item=>item.code==="FCL.140.A")!.requirements[0].current;
});
beforeEach(()=>{if(enabled){connect();actAs(PILOT)}});

/** The same connection without the instructor relationship, as the pilot can set it. */
const asFriend=()=>psql(`UPDATE pilot_connections SET relationship='pilot',requester_label='friend',recipient_label='friend' WHERE requester_user_id=${PILOT} AND recipient_user_id=${FRIEND}`);
const requests=(id:number)=>count(`flight_participations WHERE source_flight_id=${id}`);
const signatures=(id:number)=>count(`flight_verifications WHERE flight_id=${id}`)+count(`flight_verification_history WHERE flight_id=${id}`);
const ask=(id:number,role:string)=>{actAs(PILOT);return run(shared.inviteCrewMember(id,fields({participant_id:FRIEND,participant_role:role})))};

test("a pilot who is not connected as instructor cannot be asked for a signature",{skip:!enabled},async()=>{
  asFriend();
  for(const role of ["SOLO","DUAL","SPIC","PIC"]){
    const id=certifiedFlight(role);
    assert.equal(await ask(id,"INSTRUCTOR"),`/flights/${id}?invite=instructor`,role);
    assert.equal(requests(id),0);
  }
  const id=certifiedFlight("DUAL"),text=plain(await page("flights/[id]",{id:String(id)},{invite:"instructor"}));
  assert.match(text,/The invitation was not sent\. That pilot is not connected as your instructor/);
  // An observer or an examiner signs nothing, so sharing a flight in these roles needs no instructor.
  for(const role of ["OBSERVER","EXAMINER"]){const shareable=certifiedFlight("DUAL");assert.equal(await ask(shareable,role),"",role);assert.equal(requests(shareable),1,role)}
});

test("the flight page offers the instructor role only for an instructor and says how to add one",{skip:!enabled},async()=>{
  const id=String(certifiedFlight("DUAL")),offered=async()=>{actAs(PILOT);return await page("flights/[id]",{id})??""};
  assert.match(await offered(),/<option[^>]*>INSTRUCTOR<\/option>/);
  asFriend();
  const html=await offered();
  assert.match(html,/<option[^>]*>OBSERVER<\/option>/);
  assert.doesNotMatch(html,/<option[^>]*>INSTRUCTOR<\/option>/);
  assert.match(plain(html),/only for a pilot you have set as Instructor in Connections/);
});

test("an open request cannot be signed once the signer is no longer connected as instructor, and gives no credit",{skip:!enabled},async()=>{
  for(const role of ["SOLO","DUAL"]){
    const id=certifiedFlight(role),open=await invite(id,"INSTRUCTOR"),before=await experience();
    asFriend();actAs(FRIEND);
    for(const sign of [shared.signOnlyInstructorParticipation,shared.signAndAddInstructorParticipation])assert.equal(await run(sign(open,fields())),`/connections/shared/${open}`,role);
    assert.equal(signatures(id),0,role);
    assert.equal(request(open).status,"pending");
    assert.equal(await experience(),before,`${role}: no credit`);
    const html=await page("connections/shared/[id]",{id:String(open)})??"";
    assert.match(plain(html),/You cannot sign this flight: Browser Smoke Pilot does not have you connected as instructor/);
    assert.doesNotMatch(html,/>Sign/,"no signature is offered");
    assert.match(html,/Decline/);
    // The pilot names the instructor, and the same request can be signed.
    connect();actAs(FRIEND);
    assert.equal(await run(shared.signOnlyInstructorParticipation(open,fields())),"/connections");
    assert.equal(count(`flight_verifications WHERE flight_id=${id} AND status='signed'`),1);
    assert.ok(await experience()>before,`${role}: the instructor's signature counts`);
  }
});

test("a revoked signature is not given again without the instructor connection, and a given one can still be revoked",{skip:!enabled},async()=>{
  const id=certifiedFlight("DUAL"),open=await invite(id,"INSTRUCTOR");
  actAs(FRIEND);await run(shared.signOnlyInstructorParticipation(open,fields()));
  asFriend();
  assert.match(await page("connections/shared/[id]",{id:String(open)})??"",/Revoke verification/);
  await instructor.revokeFlightVerification(fields({verification_id:Number(rows(`SELECT id FROM flight_verifications WHERE flight_id=${id}`)[0].id),reason:"Not supervised by me"}));
  const history=signatures(id);
  assert.equal(await run(shared.signOnlyInstructorParticipation(open,fields())),`/connections/shared/${open}`);
  assert.equal(signatures(id),history);
  assert.equal(rows(`SELECT status FROM flight_verifications WHERE flight_id=${id}`)[0].status,"revoked");
});

test("an instructor connection counts in both directions, whoever sent the connection request",{skip:!enabled},async()=>{
  psql(`UPDATE pilot_connections SET requester_user_id=${FRIEND},recipient_user_id=${PILOT},relationship='requester_instructor',requester_label='student',recipient_label='instructor' WHERE requester_user_id=${PILOT} AND recipient_user_id=${FRIEND}`);
  const id=certifiedFlight("DUAL"),open=await invite(id,"INSTRUCTOR");
  assert.ok(open);actAs(FRIEND);
  assert.equal(await run(shared.signOnlyInstructorParticipation(open,fields())),"/connections");
  // The instructor's own flight is another matter: the student is not the instructor's instructor.
  const own=certifiedFlight("DUAL",{},FRIEND);actAs(FRIEND);
  assert.equal(await run(shared.inviteCrewMember(own,fields({participant_id:PILOT,participant_role:"INSTRUCTOR"}))),`/flights/${own}?invite=instructor`);
  assert.equal(requests(own),0);
});

test("an earlier approval signed again binds the live row to the hash that was signed",{skip:!enabled},async()=>{
  const id=certifiedFlight("DUAL"),hash=String(flight(id).certification_hash);
  const approval=Number(psql(`INSERT INTO instructor_flight_approvals(flight_id,student_user_id,instructor_user_id,record_revision,flight_hash,status) VALUES(${id},${PILOT},${FRIEND},1,'${hash}','pending') RETURNING id`));
  // No action of the application leaves another hash for the same revision; a damaged row must not survive as a mixture.
  psql(`INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,payload_hash,status) VALUES(${id},${PILOT},${FRIEND},'INSTRUCTOR',1,'other-hash','other-hash','signed')`);
  actAs(FRIEND);await instructor.approveInstructorFlight(approval,fields({confirm:"approve"}));
  assert.deepEqual(rows(`SELECT status,flight_hash,payload_hash FROM flight_verifications WHERE flight_id=${id}`),[{status:"signed",flight_hash:hash,payload_hash:hash}]);
});
