// Account deletion through the real deleteAccount() server action on the full production-like
// schema: when FlyTally Training has to confirm, and what is left of the pilot afterwards.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before,beforeEach,describe,test } from "node:test";
import { form,requestFrom,runAction,useRequestStubs } from "./request-context.ts";
import { bootstrapProductionSchema,importServerModule } from "./server-modules.ts";

const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const PILOT=9001,OTHER=9002,EMAIL="leaving.pilot@example.test",NAME="Leaving Pilot";
process.env.SESSION_SECRET??="test-session-secret-not-for-production-0123456789";
process.env.SIGNING_SECRET??="test-signing-secret-not-for-production-0123456789";
process.env.FLYTALLY_IDENTITY_SECRET="test-identity-secret-not-for-production-0123456789";

function sql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}
const count=(query:string)=>Number(sql(`SELECT COUNT(*) FROM ${query}`));
/** Every table that still has a row mentioning the text, in any column. */
const tablesMentioning=(text:string)=>sql("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1").split("\n")
  .filter(table=>count(`"${table}" t WHERE to_jsonb(t)::text ILIKE '%${text}%'`)>0);

let calls:string[]=[];
const training=(answer:()=>Response)=>{calls=[];globalThis.fetch=(async(url:URL)=>{calls.push(String(url));return answer()}) as unknown as typeof fetch};
const unreachable=()=>{throw new Error("Training must not be called")};
/** Signs a pilot in with a real session and runs one server action. Returns where it redirected or what it returned. */
async function act(userId:number,file:string,action:string,...values:unknown[]){
  useRequestStubs();requestFrom("192.0.2.1");
  const{createSession}=await importServerModule<{createSession:(userId:number,role:string)=>Promise<string>}>("lib/auth/session.ts");
  await createSession(userId,"user");
  const actions=await importServerModule<Record<string,(...values:unknown[])=>Promise<unknown>>>(`app/(protected)/${file}.ts`);
  const outcome=await runAction(()=>actions[action](...values));
  return"redirect" in outcome?outcome.redirect:outcome.state;
}
const deleteAccount=(confirm="DELETE MY ACCOUNT")=>act(PILOT,"profile/actions","deleteAccount",form({confirm}));
/** A complete dual flight of the other pilot, certified through the real action. */
async function certifiedDualFlight(id:number){
  sql(`INSERT INTO flights(id,user_id,date,evidence,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,operation_type,engine_type,departure,arrival,off_block,takeoff,landing,on_block,role,dual_minutes,starts,landings_day,movement_evidence_recorded,takeoffs_day,approaches_day,commander,instructor,task)
    VALUES(${id},${OTHER},'2026-10-${id-9930+10}','EASA','OK-DUAL','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','SP','SE','LKLT','LKPR','11:00','11:05','11:50','12:00','DUAL',60,1,1,TRUE,1,1,'${NAME}','${NAME}','Training')`);
  await act(OTHER,"flights/certification-actions","certifyFlight",id,form({confirm:"certify",rowVersion:sql(`SELECT xmin::text FROM flights WHERE id=${id}`)}));
  assert.equal(count(`flights WHERE id=${id} AND certified_at IS NOT NULL`),1,"the dual flight is certified");
}
const active=()=>sql(`SELECT active FROM users WHERE id=${PILOT}`)==="1";
const grant=(state:string)=>sql(`INSERT INTO account_entitlements(user_id,entitlement_key,source,external_reference,valid_from,valid_until,revoked_at) VALUES(${PILOT},'training.access','manual','synthetic',NOW()-INTERVAL '2 days',${state})`);

describe("account deletion",{skip:!enabled},()=>{
  before(()=>{
    bootstrapProductionSchema();
  });
  beforeEach(()=>{
    // Brings the pilot back after the deletion in an earlier test.
    sql(`UPDATE users SET active=1,deleted_at=NULL,email='${EMAIL}',display_name='${NAME}' WHERE id=${PILOT};
      INSERT INTO user_credentials(user_id,password_hash) VALUES(${PILOT},'synthetic') ON CONFLICT DO NOTHING;
      DELETE FROM account_entitlements;`);
    delete process.env.TRAINING_APP_URL;
    training(unreachable);
  });

  test("a pilot without Training is deleted without calling it",async()=>{
    assert.equal(await deleteAccount("delete"),undefined);
    assert.ok(active(),"the confirmation text is required");
    assert.equal(await deleteAccount(),"/login?signedOut=1");
    assert.deepEqual(calls,[]);
    assert.ok(!active());
  });

  test("where a Training app is connected, only its confirmation lets the deletion proceed",async()=>{
    process.env.TRAINING_APP_URL="https://training.example";
    for(const answer of [()=>new Response("",{status:503}),()=>{throw new TypeError("network")}]){
      training(answer);
      assert.equal(await deleteAccount(),"/profile?view=privacy&privacyError=training-erasure");
      assert.ok(active());assert.equal(count(`user_credentials WHERE user_id=${PILOT}`),1);
    }
    training(()=>new Response("{}"));
    assert.equal(await deleteAccount(),"/login?signedOut=1");
    assert.deepEqual(calls,["https://training.example/api/internal/privacy/erase"]);
    assert.ok(!active());
  });

  for(const[name,state]of [["current","NULL,NULL"],["expired","NOW()-INTERVAL '1 day',NULL"],["revoked","NULL,NOW()"]] as const){
    test(`a ${name} own Training entitlement keeps the account when Training is not connected`,async()=>{
      grant(state);
      assert.equal(await deleteAccount(),"/profile?view=privacy&privacyError=training-erasure");
      assert.ok(active());
    });
  }

  test("nothing personal is left except the listed evidence",async()=>{
    sql(`
      INSERT INTO auth_invites(email,token_hash,expires_at,created_by_user_id) VALUES(' ${EMAIL.toUpperCase()} ','pending',NOW()+INTERVAL '1 day',${OTHER}),('someone.else@example.test','other',NOW()+INTERVAL '1 day',${OTHER});
      INSERT INTO auth_invites(email,token_hash,expires_at,created_by_user_id,used_at,used_by_user_id) VALUES('${EMAIL}','used',NOW(),${OTHER},NOW(),${PILOT});
      INSERT INTO auth_identities(user_id,provider,provider_subject,provider_email) VALUES(${PILOT},'google','subject','${EMAIL}');
      INSERT INTO auth_password_resets(user_id,token_hash,expires_at) VALUES(${PILOT},'reset',NOW());
      INSERT INTO auth_events(user_id,event_type,details) VALUES(${PILOT},'google_linked','{"email":"${EMAIL}"}');
      INSERT INTO auth_sessions(id,user_id,token_hash,expires_at) VALUES('00000000-0000-0000-0000-00000000000a',${PILOT},'synthetic',NOW()+INTERVAL '1 day');
      INSERT INTO push_subscriptions(user_id,session_id,endpoint,p256dh,auth) VALUES(${PILOT},'00000000-0000-0000-0000-00000000000a','https://push.example/x','k','a');
      INSERT INTO account_backups(user_id,kind,version,exported_at,payload_base64,payload_sha256,raw_bytes,compressed_bytes) VALUES(${PILOT},'manual',13,NOW(),'x','x',1,1);
      INSERT INTO aircraft(user_id,registration) VALUES(${PILOT},'OK-PHOTO');
      INSERT INTO aircraft_photos(aircraft_id,user_id,image_base64) SELECT id,${PILOT},'photo' FROM aircraft WHERE user_id=${PILOT} LIMIT 1;
      INSERT INTO aircraft_profile_shares(id,source_user_id,recipient_user_id,source_aircraft_id,snapshot_data,status)
        SELECT 1,${PILOT},${OTHER},(SELECT MIN(id) FROM aircraft),'{"note":"mine"}'::jsonb,'accepted' UNION ALL SELECT 2,${OTHER},${PILOT},(SELECT MIN(id) FROM aircraft),'{}'::jsonb,'pending';
      INSERT INTO pilot_licences(user_id,licence_type,licence_number,validity_mode) VALUES(${PILOT},'PPL(A)','LICENCE-1','unlimited');
      INSERT INTO flight_tracks(user_id,flight_id,file_name) SELECT ${PILOT},id,'track.gpx' FROM flights WHERE user_id=${PILOT} LIMIT 1;
      INSERT INTO flights(id,user_id,date,registration,role,instructor,certified_at,certification_hash,locked_at) VALUES(9901,${OTHER},'2026-09-01','OK-BBB','DUAL','${NAME}',NOW(),'hash',NOW());
      INSERT INTO instructor_flight_approvals(id,flight_id,student_user_id,instructor_user_id,record_revision,flight_hash,status) VALUES(9911,9901,${OTHER},${PILOT},1,'hash','approved');
      INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,status,credential_snapshot,server_signature) VALUES(9901,${OTHER},${PILOT},'INSTRUCTOR',1,'hash','signed','{"identity":"${NAME}"}','signature');
      INSERT INTO pilot_qualifications(id,user_id,qualification_type,validity_mode,verified_by_user_id,verification_snapshot) VALUES(9921,${OTHER},'SEP','unlimited',${PILOT},'{"identity":"${NAME}"}');
      INSERT INTO user_notifications(user_id,kind,title,body,href,dedupe_key) VALUES
        (${OTHER},'signature_completed','Flight approved and signed','${NAME} signed revision 1.','/flights/9901','approval-signed:9911'),
        (${OTHER},'aircraft_training_signed','Aircraft training signed','${NAME} signed B23 training evidence.','/credentials','aircraft-training-signed:9921'),
        (${OTHER},'aircraft_share','Aircraft profile','${NAME} shared an aircraft profile with you.','/connections/aircraft/1','aircraft-share:1'),
        (${OTHER},'info','Unrelated','Somebody signed something.','/flights','unrelated');`);
    const evidence=()=>sql(`SELECT to_jsonb(f)::text FROM flights f WHERE id=9901;SELECT to_jsonb(v)::text FROM flight_verifications v;SELECT to_jsonb(q)::text FROM pilot_qualifications q WHERE id=9921;SELECT to_jsonb(a)::text FROM instructor_flight_approvals a`),before=evidence();
    assert.ok(tablesMentioning(EMAIL).includes("auth_invites"));

    assert.equal(await deleteAccount(),"/login?signedOut=1");
    assert.deepEqual(tablesMentioning(EMAIL),[]);
    assert.deepEqual(tablesMentioning("LICENCE-1"),[]);
    // The pilot's signature and name on another pilot's records, and in the history of those records, stay as they were.
    assert.equal(evidence(),before);
    assert.deepEqual(tablesMentioning(NAME),["flight_audit_log","flight_verification_history","flight_verifications","flights","pilot_qualifications"]);
    assert.equal(count(`flight_audit_log a WHERE to_jsonb(a)::text LIKE '%${NAME}%' AND NOT EXISTS(SELECT 1 FROM flights f WHERE f.id=a.flight_id AND f.user_id=${OTHER})`),0);
    assert.deepEqual(sql(`SELECT body FROM user_notifications WHERE user_id=${OTHER} ORDER BY body`).split("\n"),["Deleted pilot signed B23 training evidence.","Deleted pilot signed revision 1.","Somebody signed something."]);
    // Of all tables with an owner, only the pilot's own flight records and their history remain.
    const owned=sql("SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='user_id' ORDER BY 1").split("\n").filter(table=>count(`"${table}" WHERE user_id=${PILOT}`)>0);
    assert.deepEqual(owned,["flight_audit_log","flights"]);
    assert.equal(count("aircraft_profile_shares"),0);
    assert.equal(sql("SELECT email FROM auth_invites"),"someone.else@example.test");
    assert.equal(sql(`SELECT email||'|'||display_name FROM users WHERE id=${PILOT}`),`deleted-${PILOT}@flytally.invalid|Deleted pilot`);
  });

  test("other pilots' notifications stop naming the deleted pilot, whichever action wrote them",async()=>{
    sql(`DELETE FROM user_notifications;
      UPDATE pilot_connections SET status='accepted',revoked_at=NULL,relationship='recipient_instructor',requester_label='instructor',recipient_label='student' WHERE id=7001;
      INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,active) VALUES
        (${OTHER},'OK-DUAL','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','EASA','DUAL','BLOCK',1);
      INSERT INTO aircraft(id,user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_class,regulatory_category,evidence,default_role,billing_basis,active) VALUES
        (9941,${PILOT},'OK-KEPT','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','EASA','PIC','BLOCK',1),(9942,${PILOT},'OK-GONE','B23','BRM Aero','Bristell B23','SEP','AEROPLANE','EASA','PIC','BLOCK',1);`);
    // Two signed flights: the current request, and an approval of the kind older versions created.
    await certifiedDualFlight(9931);await certifiedDualFlight(9932);
    await act(OTHER,"flights/instructor-actions","requestInstructorApproval",9931,form({instructor_id:String(PILOT)}));
    await act(PILOT,"flights/shared-actions","signOnlyInstructorParticipation",Number(sql("SELECT id FROM flight_participations WHERE source_flight_id=9931")),form({note:""}));
    sql(`INSERT INTO instructor_flight_approvals(id,flight_id,student_user_id,instructor_user_id,record_revision,flight_hash,status) SELECT 9951,id,user_id,${PILOT},record_revision,certification_hash,'pending' FROM flights WHERE id=9932`);
    await act(PILOT,"flights/instructor-actions","approveInstructorFlight",9951,form({confirm:"approve"}));
    // Signed aircraft training.
    await act(OTHER,"credentials/aircraft-actions","addAircraftQualification",form({completed_on:"2026-10-01",training_kind:"differences",class_or_type:"SEP",aircraft_model:"Bristell B23"}));
    const training=sql(`SELECT id FROM pilot_qualifications WHERE user_id=${OTHER} AND record_kind='aircraft_training'`);
    await act(OTHER,"credentials/aircraft-actions","requestAircraftQualificationSignature",form({id:training,signer_user_id:String(PILOT)}));
    await act(PILOT,"credentials/aircraft-actions","signAircraftQualification",Number(training),form({}));
    // Two shared aircraft profiles; deleting the second aircraft also deletes the record of its share.
    for(const aircraft of ["9941","9942"]){
      const shared=await act(PILOT,"connections/aircraft-share-actions","shareAircraftProfile",{ok:false,message:""},form({aircraft_id:aircraft,recipient_user_id:String(OTHER)}));
      assert.equal((shared as {ok:boolean}).ok,true,JSON.stringify(shared));
    }
    assert.equal((await act(PILOT,"database/actions","deleteAircraftWithResult",form({id:"9942"})) as {ok:boolean}).ok,true);
    assert.equal(count("aircraft_profile_shares"),1);
    const named=()=>sql(`SELECT split_part(dedupe_key,':',1) FROM user_notifications WHERE user_id=${OTHER} AND to_jsonb(user_notifications)::text LIKE '%${NAME}%' ORDER BY 1`).split("\n").filter(Boolean);
    assert.deepEqual(named(),["aircraft-share","aircraft-share","aircraft-training-signed","approval-signed","participation-signed"]);
    const evidence=()=>sql("SELECT to_jsonb(v)::text FROM flight_verifications v ORDER BY id;SELECT to_jsonb(f)::text FROM flights f WHERE id IN (9931,9932) ORDER BY id;SELECT to_jsonb(q)::text FROM pilot_qualifications q ORDER BY id"),before=evidence();
    assert.equal(count("flight_verifications WHERE status='signed' AND flight_id IN (9931,9932)"),2);

    assert.equal(await deleteAccount(),"/login?signedOut=1");
    assert.deepEqual(named(),[]);
    assert.deepEqual(sql(`SELECT body FROM user_notifications WHERE user_id=${OTHER} AND body LIKE 'Deleted pilot%' ORDER BY body`).split("\n"),[
      "Deleted pilot shared an aircraft profile with you. Review what you want to add to your logbook.",
      "Deleted pilot signed Bristell B23 training evidence.","Deleted pilot signed revision 1.","Deleted pilot signed revision 1."]);
    assert.equal(evidence(),before,"signed evidence of the other pilot is untouched");
  });
});
