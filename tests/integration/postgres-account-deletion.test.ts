// Account deletion through the real deleteAccount() server action on the full production-like
// schema: when FlyTally Training has to confirm, and what is left of the pilot afterwards.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before,beforeEach,describe,test } from "node:test";
import { form,requestFrom,runAction,useRequestStubs } from "./request-context.ts";
import { bootstrapProductionSchema,createTableStatement,importServerModule } from "./server-modules.ts";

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
/** Signs the pilot in with a real session and returns where the action redirected, if it did. */
async function deleteAccount(confirm="DELETE MY ACCOUNT"){
  useRequestStubs();requestFrom("192.0.2.1");
  const{createSession}=await importServerModule<{createSession:(userId:number,role:string)=>Promise<string>}>("lib/auth/session.ts");
  await createSession(PILOT,"user");
  const{deleteAccount}=await importServerModule<{deleteAccount:(data:FormData)=>Promise<void>}>("app/(protected)/profile/actions.ts"),outcome=await runAction(()=>deleteAccount(form({confirm})));
  return"redirect" in outcome?outcome.redirect:undefined;
}
const active=()=>sql(`SELECT active FROM users WHERE id=${PILOT}`)==="1";
const grant=(state:string)=>sql(`INSERT INTO account_entitlements(user_id,entitlement_key,source,external_reference,valid_from,valid_until,revoked_at) VALUES(${PILOT},'training.access','manual','synthetic',NOW()-INTERVAL '2 days',${state})`);

describe("account deletion",{skip:!enabled},()=>{
  before(()=>{
    bootstrapProductionSchema();
    // Tables and one column the browser fixture leaves out, from the real schema modules.
    sql(`${["auth_identities","auth_invites","auth_password_resets"].map(table=>createTableStatement(table)).join("\n")}
      ${createTableStatement("account_entitlements","lib/v290-schema.ts")}
      ALTER TABLE pilot_connections ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;`);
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
    assert.equal(await deleteAccount(),"/login");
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
    assert.equal(await deleteAccount(),"/login");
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
      INSERT INTO aircraft_profile_shares(id,source_user_id,recipient_user_id,snapshot_data,status) VALUES
        ('00000000-0000-0000-0000-000000000001',${PILOT},${OTHER},'{"note":"mine"}','accepted'),('00000000-0000-0000-0000-000000000002',${OTHER},${PILOT},'{}','pending');
      INSERT INTO pilot_licences(user_id,licence_type,licence_number,validity_mode) VALUES(${PILOT},'PPL(A)','LICENCE-1','unlimited');
      INSERT INTO flight_tracks(user_id,flight_id,file_name) SELECT ${PILOT},id,'track.gpx' FROM flights WHERE user_id=${PILOT} LIMIT 1;
      INSERT INTO flights(id,user_id,date,registration,role,instructor,certified_at,certification_hash,locked_at) VALUES(9901,${OTHER},'2026-09-01','OK-BBB','DUAL','${NAME}',NOW(),'hash',NOW());
      INSERT INTO instructor_flight_approvals(id,flight_id,student_user_id,instructor_user_id,status) VALUES(9911,9901,${OTHER},${PILOT},'approved');
      INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,status,credential_snapshot,server_signature) VALUES(9901,${OTHER},${PILOT},'INSTRUCTOR',1,'hash','signed','{"identity":"${NAME}"}','signature');
      INSERT INTO pilot_qualifications(id,user_id,qualification_type,validity_mode,verified_by_user_id,verification_snapshot) VALUES(9921,${OTHER},'SEP','unlimited',${PILOT},'{"identity":"${NAME}"}');
      INSERT INTO user_notifications(user_id,kind,title,body,href,dedupe_key) VALUES
        (${OTHER},'signature_completed','Flight approved and signed','${NAME} signed revision 1.','/flights/9901','approval-signed:9911'),
        (${OTHER},'aircraft_training_signed','Aircraft training signed','${NAME} signed B23 training evidence.','/credentials','aircraft-training-signed:9921'),
        (${OTHER},'aircraft_share','Aircraft profile','${NAME} shared an aircraft profile with you.','/connections/aircraft/00000000-0000-0000-0000-000000000001','aircraft-share:1'),
        (${OTHER},'info','Unrelated','Somebody signed something.','/flights','unrelated');`);
    const evidence=()=>sql(`SELECT to_jsonb(f)::text FROM flights f WHERE id=9901;SELECT to_jsonb(v)::text FROM flight_verifications v;SELECT to_jsonb(q)::text FROM pilot_qualifications q WHERE id=9921;SELECT to_jsonb(a)::text FROM instructor_flight_approvals a`),before=evidence();
    assert.ok(tablesMentioning(EMAIL).includes("auth_invites"));

    assert.equal(await deleteAccount(),"/login");
    assert.deepEqual(tablesMentioning(EMAIL),[]);
    assert.deepEqual(tablesMentioning("LICENCE-1"),[]);
    // The pilot's signature and name on another pilot's records stay exactly as they were.
    assert.equal(evidence(),before);
    assert.deepEqual(tablesMentioning(NAME),["flight_verifications","flights","pilot_qualifications"]);
    assert.deepEqual(sql(`SELECT body FROM user_notifications WHERE user_id=${OTHER} ORDER BY body`).split("\n"),["Deleted pilot signed B23 training evidence.","Deleted pilot signed revision 1.","Somebody signed something."]);
    // Of all tables with an owner, only the pilot's own flight records remain.
    const owned=sql("SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='user_id' ORDER BY 1").split("\n").filter(table=>count(`"${table}" WHERE user_id=${PILOT}`)>0);
    assert.deepEqual(owned,["flights"]);
    assert.equal(count("aircraft_profile_shares"),0);
    assert.equal(sql("SELECT email FROM auth_invites"),"someone.else@example.test");
    assert.equal(sql(`SELECT email||'|'||display_name FROM users WHERE id=${PILOT}`),`deleted-${PILOT}@flytally.invalid|Deleted pilot`);
  });
});
