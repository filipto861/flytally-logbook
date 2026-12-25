// Sign-in, password reset, invitation sign-up and password change, run through the real server
// actions against the full production-like schema.
import assert from "node:assert/strict";
import { spawn,spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { before,beforeEach,describe,test } from "node:test";
import { bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { form,requestFrom,runAction,useRequestStubs } from "./request-context.ts";

const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1",databaseUrl=process.env.DATABASE_URL??"",root=path.resolve(import.meta.dirname,"../..");
process.env.SESSION_SECRET??="test-session-secret-not-for-production-0123456789";
process.env.SIGNING_SECRET??="test-signing-secret-not-for-production-0123456789";

type State={error?:string;success?:string};
type Action=(state:State,data:FormData)=>Promise<State>;
const OWNER={id:9001,email:"owner@sign-in.test"},OTHER={id:9002,email:"other@sign-in.test"};
const PASSWORD="Correct horse battery",NEXT_PASSWORD="Another long password";
const WRONG="Invalid email or password.",LIMITED=/temporarily unavailable/;

// Every scrypt run is recorded, so tests can compare the work done and not the time taken.
const scryptRuns:Array<{N?:number;r?:number;p?:number}>=[];
const realScrypt=crypto.scrypt;
crypto.scrypt=((...args:unknown[])=>{scryptRuns.push(args[3] as {N:number});return Reflect.apply(realScrypt,crypto,args)}) as typeof crypto.scrypt;
syncBuiltinESMExports();

let login:Action,resetPassword:Action,joinWithPassword:Action,changePassword:Action,createUser:Action,resetUserPassword:Action;
let hashPassword:(password:string)=>Promise<string>,tokenHash:(value:string)=>string,accountHash:(email:string)=>string;
let passwordHash="";

function sql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}
const signIn=(email:string,password:string,returnTo="/flights")=>runAction(()=>login({},form({email,password,returnTo})));
const errorOf=(outcome:Awaited<ReturnType<typeof signIn>>)=>"state" in outcome?outcome.state.error??"":"";
const failures=()=>Number(sql("SELECT COUNT(*) FROM auth_login_attempts"));
const storedHash=(id:number)=>sql(`SELECT password_hash FROM user_credentials WHERE user_id=${id}`);
function resetToken(userId:number,expiry="+INTERVAL '30 minutes'"){
  const token=crypto.randomBytes(32).toString("base64url");
  sql(`INSERT INTO auth_password_resets(user_id,token_hash,expires_at) VALUES(${userId},'${tokenHash(token)}',NOW()${expiry})`);
  return token;
}
function inviteToken(email:string){
  const token=crypto.randomBytes(32).toString("base64url");
  sql(`INSERT INTO auth_invites(email,token_hash,expires_at,created_by_user_id) VALUES('${email}','${tokenHash(token)}',NOW()+INTERVAL '1 day',${OWNER.id})`);
  return token;
}
const reset=(token:string,password:string,confirm=password)=>runAction(()=>resetPassword({},form({token,password,confirm})));
const join=(token:string,password:string)=>runAction(()=>joinWithPassword({},form({token,name:"New Pilot",password,confirm:password})));
const change=(current:string,next:string,confirm=next)=>runAction(()=>changePassword({},form({current_password:current,new_password:next,confirm_password:confirm})));
const adminCreate=(email:string,password:string)=>runAction(()=>createUser({},form({email,display_name:"Created Pilot",password,role:"user"})));
const adminReset=(id:number,password:string)=>runAction(()=>resetUserPassword({},form({id:String(id),password})));
const successOf=(outcome:Awaited<ReturnType<typeof signIn>>)=>"state" in outcome?outcome.state.success??"":"";

describe("sign-in and password handling",{skip:!enabled},()=>{
  before(async()=>{
    bootstrapProductionSchema();
    // The browser fixture may lack these tables and the user_credentials/users defaults that invitation sign-up relies on.
    for(const[table,file]of [["auth_invites","db-optimization"],["auth_password_resets","db-optimization"],["account_entitlements","v290-schema"]]){
      const source=fs.readFileSync(path.join(root,`lib/${file}.ts`),"utf8");
      const statement=source.match(new RegExp("sql`(CREATE TABLE IF NOT EXISTS "+table+" [\\s\\S]*?)`"))?.[1];
      assert.ok(statement,table);
      sql(statement);
    }
    sql(fs.readFileSync(path.join(root,"lib/db-optimization.ts"),"utf8").match(/sql`(CREATE UNIQUE INDEX IF NOT EXISTS idx_flytally_users_email_normalized [^`]*)`/)![1]);
    sql("ALTER TABLE user_credentials ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()");
    sql("CREATE SEQUENCE IF NOT EXISTS sign_in_test_user_ids START 9100;ALTER TABLE users ALTER COLUMN id SET DEFAULT nextval('sign_in_test_user_ids')");
    useRequestStubs();
    ({login}=await importServerModule<{login:Action}>("app/login/actions.ts"));
    ({resetPassword}=await importServerModule<{resetPassword:Action}>("app/reset-password/actions.ts"));
    ({joinWithPassword}=await importServerModule<{joinWithPassword:Action}>("app/join/actions.ts"));
    ({changePassword}=await importServerModule<{changePassword:Action}>("app/(protected)/profile/actions.ts"));
    ({createUser,resetUserPassword}=await importServerModule<{createUser:Action;resetUserPassword:Action}>("app/(protected)/admin/actions.ts"));
    ({hashPassword}=await importServerModule<{hashPassword:typeof hashPassword}>("lib/auth/password.ts"));
    ({tokenHash}=await importServerModule<{tokenHash:typeof tokenHash}>("lib/auth/session.ts"));
    ({accountHash}=await importServerModule<{accountHash:typeof accountHash}>("lib/auth/security.ts"));
    passwordHash=await hashPassword(PASSWORD);
  });
  beforeEach(()=>{
    sql(`DELETE FROM auth_login_attempts;DELETE FROM auth_password_resets;DELETE FROM auth_invites;DELETE FROM auth_sessions;
      UPDATE users SET email='${OWNER.email}',active=1,role='user' WHERE id=${OWNER.id};
      UPDATE users SET email='${OTHER.email}',active=1 WHERE id=${OTHER.id};
      UPDATE user_credentials SET password_hash='${passwordHash}' WHERE user_id IN (${OWNER.id},${OTHER.id});`);
    requestFrom("192.0.2.1");
    scryptRuns.length=0;
  });

  test("failed attempts are counted per account and per address independently",async()=>{
    for(let round=0;round<8;round+=1){
      assert.equal(errorOf(await signIn(OWNER.email,"not-the-password")),WRONG);
      assert.deepEqual(await signIn(OTHER.email,PASSWORD),{redirect:"/flights"});
    }
    assert.match(errorOf(await signIn(OWNER.email,PASSWORD)),LIMITED);
    assert.equal(failures(),8);
  });

  test("the address limit keeps counting across accounts and past a successful sign-in",async()=>{
    for(let index=0;index<30;index+=1){
      if(index%10===5)assert.deepEqual(await signIn(OTHER.email,PASSWORD),{redirect:"/flights"});
      assert.equal(errorOf(await signIn(`pilot${index}@sign-in.test`,"not-the-password")),WRONG);
    }
    assert.match(errorOf(await signIn(OTHER.email,PASSWORD)),LIMITED);
    requestFrom("192.0.2.2");
    assert.deepEqual(await signIn(OTHER.email,PASSWORD),{redirect:"/flights"});
  });

  test("a successful sign-in clears the history of its own account",async()=>{
    for(let round=0;round<7;round+=1)await signIn(OWNER.email,"not-the-password");
    assert.deepEqual(await signIn(OWNER.email,PASSWORD),{redirect:"/flights"});
    assert.equal(failures(),0);
  });

  test("attempts made at the same time in one server cannot exceed the account limit",async()=>{
    const outcomes=await Promise.all(Array.from({length:24},()=>signIn(OWNER.email,"not-the-password")));
    assert.equal(scryptRuns.length,8);
    assert.equal(outcomes.filter(outcome=>errorOf(outcome)===WRONG).length,8);
    assert.equal(outcomes.filter(outcome=>LIMITED.test(errorOf(outcome))).length,16);
  });

  test("attempts made at the same time from separate servers cannot exceed either limit",{timeout:120_000},async()=>{
    const burst=async(targets:Array<[email:string,address:string]>)=>{
      const workers=targets.map(([email,address])=>{
        const child=spawn(process.execPath,["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON","--experimental-strip-types",path.join(import.meta.dirname,"sign-in-worker.ts"),email,address],{stdio:["pipe","pipe","inherit"],env:process.env});
        return{child,lines:createInterface({input:child.stdout})[Symbol.asyncIterator]()};
      });
      for(const worker of workers)assert.equal((await worker.lines.next()).value,"ready");
      for(const worker of workers)worker.child.stdin.write("go\n");
      const outcomes=await Promise.all(workers.map(async worker=>JSON.parse((await worker.lines.next()).value as string)));
      return outcomes.filter(outcome=>errorOf(outcome)===WRONG).length;
    };
    // Same account, different addresses: only the account limit applies.
    assert.equal(await burst(Array.from({length:16},(_,index)=>[OWNER.email,`198.51.100.${index}`])),8);
    // Different accounts, one address that already has 25 failures: five places are left.
    sql(`INSERT INTO auth_login_attempts(email_hash,ip_hash) SELECT 'seed'||n,(SELECT ip_hash FROM auth_login_attempts LIMIT 1) FROM generate_series(1,24) n`);
    const seeded=sql("SELECT ip_hash FROM auth_login_attempts WHERE email_hash='seed1'");
    const address=(await Promise.all(Array.from({length:16},async(_,index)=>{
      const {privacyHash}=await importServerModule<{privacyHash:(value:string)=>string}>("lib/auth/session.ts");
      return privacyHash(`198.51.100.${index}`)===seeded?`198.51.100.${index}`:"";
    }))).find(Boolean);
    assert.ok(address);
    assert.equal(await burst(Array.from({length:14},(_,index)=>[`pilot${index}@sign-in.test`,address])),5);
  });

  test("a completed password reset lets the owner back in, a rejected one does not",async()=>{
    for(let round=0;round<8;round+=1){requestFrom(`203.0.113.${round}`);await signIn(OWNER.email,"not-the-password");await signIn(OTHER.email,"not-the-password");}
    requestFrom("192.0.2.1");
    assert.match(errorOf(await signIn(OWNER.email,PASSWORD)),LIMITED);
    assert.match(errorOf(await reset(resetToken(OWNER.id,"-INTERVAL '1 minute'"),NEXT_PASSWORD)),/invalid, expired/);
    assert.match(errorOf(await signIn(OWNER.email,PASSWORD)),LIMITED);

    assert.deepEqual(await reset(resetToken(OWNER.id),NEXT_PASSWORD),{redirect:"/login?reset=success"});
    assert.deepEqual(await signIn(OWNER.email,NEXT_PASSWORD),{redirect:"/flights"});
    assert.match(errorOf(await signIn(OTHER.email,PASSWORD)),LIMITED);
  });

  test("a rejected sign-in does the same work for known, unknown and disabled accounts",async()=>{
    sql(`UPDATE users SET active=0 WHERE id=${OTHER.id}`);
    const work:string[]=[];
    for(const email of [OWNER.email,"nobody@sign-in.test",OTHER.email]){
      scryptRuns.length=0;
      assert.equal(errorOf(await signIn(email,PASSWORD+"x")),WRONG);
      work.push(JSON.stringify(scryptRuns));
    }
    assert.notEqual(work[0],"[]");
    assert.equal(work[1],work[0]);
    assert.equal(work[2],work[0]);
    assert.equal(errorOf(await signIn(OTHER.email,PASSWORD)),WRONG);
  });

  test("an invalid reset link or invitation is rejected before any password hashing",async()=>{
    const spent=resetToken(OWNER.id);
    sql("UPDATE auth_password_resets SET used_at=NOW()");
    for(const token of ["unknown","",spent])assert.match(errorOf(await reset(token,NEXT_PASSWORD)),/reset link is invalid, expired or has already been used/);
    const invite=inviteToken("revoked@sign-in.test");
    sql("UPDATE auth_invites SET revoked_at=NOW()");
    for(const token of ["unknown",invite])assert.match(errorOf(await join(token,NEXT_PASSWORD)),/invitation is invalid, expired or already used/);
    assert.deepEqual(scryptRuns,[]);
    assert.equal(storedHash(OWNER.id),passwordHash);
  });

  test("a reset link and an invitation each work exactly once, also when submitted twice at once",async()=>{
    const token=resetToken(OWNER.id),resets=await Promise.all([reset(token,NEXT_PASSWORD),reset(token,NEXT_PASSWORD)]);
    assert.equal(resets.filter(outcome=>"redirect" in outcome).length,1);
    const invite=inviteToken("invited@sign-in.test"),joins=await Promise.all([join(invite,NEXT_PASSWORD),join(invite,NEXT_PASSWORD)]);
    assert.equal(joins.filter(outcome=>"redirect" in outcome).length,1);
    assert.equal(sql("SELECT COUNT(*) FROM users WHERE email='invited@sign-in.test'"),"1");
  });

  test("sign-in only continues to a path inside the app",async()=>{
    assert.deepEqual(await signIn(OWNER.email,PASSWORD,"/flights/12?tab=logbook"),{redirect:"/flights/12?tab=logbook"});
    assert.deepEqual(await signIn(OWNER.email,PASSWORD,"/.//elsewhere.example/x"),{redirect:"/dashboard"});
  });

  test("Google and Training sign-in only carry a path inside the app",async()=>{
    const {NextRequest}=(await import("next/server.js")).default;
    const google=await importServerModule<{GET:(request:InstanceType<typeof NextRequest>)=>Promise<Response>}>("app/api/auth/google/start/route.ts");
    const training=await importServerModule<{GET:(request:Request)=>Promise<Response>}>("app/api/auth/training/start/route.ts");
    const location=(response:Response)=>new URL(response.headers.get("location")!);
    for(const key of ["GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET"])delete process.env[key];
    process.env.TRAINING_APP_URL="https://training.example";
    process.env.FLYTALLY_IDENTITY_SECRET="test-identity-secret-not-for-production-0123456789";
    await signIn(OWNER.email,PASSWORD);
    for(const[asked,googleTarget,trainingTarget]of [["/flights/12?tab=gps","/flights/12?tab=gps","/flights/12?tab=gps"],["/.//elsewhere.example/x","/dashboard","/"]]){
      const query=encodeURIComponent(asked);
      assert.equal(location(await google.GET(new NextRequest(`https://app.example/api/auth/google/start?returnTo=${query}`))).searchParams.get("returnTo"),googleTarget);
      const target=location(await training.GET(new Request(`https://app.example/api/auth/training/start?next=${query}`)));
      assert.equal(target.origin,"https://training.example");
      assert.equal(target.searchParams.get("next"),trainingTarget);
    }
  });

  test("signing in replaces an older, cheaper password hash with a current one",async()=>{
    const salt=crypto.randomBytes(16),digest=crypto.scryptSync(PASSWORD,salt,32,{N:16384,r:8,p:1});
    sql(`UPDATE user_credentials SET password_hash='scrypt$n=16384,r=8,p=1$${salt.toString("base64url")}$${digest.toString("base64url")}' WHERE user_id=${OWNER.id}`);
    scryptRuns.length=0;
    assert.equal(errorOf(await signIn(OWNER.email,"not-the-password")),WRONG);
    // A rejected attempt adds the work of a current hash, as for any other account.
    assert.deepEqual(scryptRuns.map(run=>run.N),[16384,131072]);
    assert.match(storedHash(OWNER.id),/^scrypt\$n=16384,/);
    assert.deepEqual(await signIn(OWNER.email,PASSWORD),{redirect:"/flights"});
    assert.match(storedHash(OWNER.id),/^scrypt\$n=131072,r=8,p=1\$/);
    assert.deepEqual(await signIn(OWNER.email,PASSWORD),{redirect:"/flights"});
  });

  test("a new password may not start or end with whitespace, wherever it is set",async()=>{
    sql(`UPDATE users SET role='admin' WHERE id=${OWNER.id}`);
    await signIn(OWNER.email,PASSWORD);
    const token=resetToken(OTHER.id),invite=inviteToken("spaces@sign-in.test");
    for(const password of [` ${NEXT_PASSWORD}`,`${NEXT_PASSWORD} `,`${NEXT_PASSWORD}\t`]){
      for(const outcome of [await change(PASSWORD,password),await reset(token,password),await join(invite,password),await adminCreate("spaces@sign-in.test",password),await adminReset(OTHER.id,password)]){
        assert.match(errorOf(outcome),/start or end with a space/);
      }
    }
    assert.equal(storedHash(OWNER.id),passwordHash);
    assert.equal(storedHash(OTHER.id),passwordHash);
    assert.equal(sql("SELECT COUNT(*) FROM users WHERE email='spaces@sign-in.test'"),"0");
    assert.deepEqual(await reset(token,"spaces in the middle"),{redirect:"/login?reset=success"});
  });

  test("an existing password with outer spaces keeps working and can be changed",async()=>{
    const existing=" older password ";
    sql(`UPDATE user_credentials SET password_hash='${await hashPassword(existing)}' WHERE user_id=${OWNER.id}`);
    assert.equal(errorOf(await signIn(OWNER.email,existing.trim())),WRONG);
    assert.deepEqual(await signIn(OWNER.email,existing),{redirect:"/flights"});
    assert.ok("state" in await change(existing,NEXT_PASSWORD));
    assert.deepEqual(await signIn(OWNER.email,NEXT_PASSWORD),{redirect:"/flights"});
  });

  test("changing a password reports what happened",async()=>{
    await signIn(OWNER.email,PASSWORD);
    assert.match(errorOf(await change("not-the-password",NEXT_PASSWORD)),/Current password is incorrect/);
    assert.match(errorOf(await change(PASSWORD,NEXT_PASSWORD,"Something else entirely")),/do not match/);
    assert.match(errorOf(await change(PASSWORD,"short")),/at least 12 characters/);
    assert.match(errorOf(await change(PASSWORD,"x".repeat(129))),/at most 128 characters/);
    assert.equal(storedHash(OWNER.id),passwordHash);

    const outcome=await change(PASSWORD,NEXT_PASSWORD);
    assert.ok("state" in outcome);
    assert.equal(outcome.state.error,undefined);
    assert.match(outcome.state.success??"",/Password changed/);
    assert.equal(errorOf(await signIn(OWNER.email,PASSWORD)),WRONG);
    assert.deepEqual(await signIn(OWNER.email,NEXT_PASSWORD),{redirect:"/flights"});
  });

  test("an administrator can create an account and set a password, and sees the result",async()=>{
    sql(`UPDATE users SET role='admin' WHERE id=${OWNER.id}`);
    await signIn(OWNER.email,PASSWORD);
    assert.match(errorOf(await adminCreate("created@sign-in.test","short")),/at least 12 characters/);
    assert.match(errorOf(await adminCreate("not-an-email",NEXT_PASSWORD)),/valid email/);
    assert.match(successOf(await adminCreate("created@sign-in.test",NEXT_PASSWORD)),/Account created/);
    assert.match(errorOf(await adminCreate("created@sign-in.test",NEXT_PASSWORD)),/already exists/);
    assert.match(errorOf(await adminReset(OWNER.id,NEXT_PASSWORD)),/Settings/);
    assert.match(errorOf(await adminReset(999999,NEXT_PASSWORD)),/not found/);
    assert.equal(storedHash(OWNER.id),passwordHash);

    // Setting a password lets the account back in; a refused one does not. Other accounts stay limited.
    requestFrom("192.0.2.1",{keepCookies:true});
    sql(`INSERT INTO auth_login_attempts(email_hash,ip_hash) SELECT '${accountHash(OTHER.email)}','elsewhere' FROM generate_series(1,8);
      INSERT INTO auth_login_attempts(email_hash,ip_hash) SELECT '${accountHash("created@sign-in.test")}','elsewhere' FROM generate_series(1,8);`);
    assert.match(errorOf(await adminReset(OTHER.id,"short")),/at least 12 characters/);
    assert.equal(failures(),16);
    assert.match(successOf(await adminReset(OTHER.id,NEXT_PASSWORD)),/Password set/);
    requestFrom("192.0.2.3");
    assert.deepEqual(await signIn(OTHER.email,NEXT_PASSWORD),{redirect:"/flights"});
    assert.match(errorOf(await signIn("created@sign-in.test",NEXT_PASSWORD)),LIMITED);
    await assert.rejects(()=>adminReset(OWNER.id,NEXT_PASSWORD),/Access denied/);
  });

  test("wrong current passwords are limited per session and leave signing in alone",async()=>{
    await signIn(OWNER.email,PASSWORD);
    scryptRuns.length=0;
    const outcomes=await Promise.all(Array.from({length:12},()=>change("not-the-password",NEXT_PASSWORD)));
    assert.equal(scryptRuns.length,8);
    assert.equal(outcomes.filter(outcome=>/Too many incorrect attempts/.test(errorOf(outcome))).length,4);
    assert.match(errorOf(await change(PASSWORD,NEXT_PASSWORD)),/Too many incorrect attempts/);
    assert.equal(storedHash(OWNER.id),passwordHash);

    // The owner's sign-in, on the same address, and password change in the new session still work.
    for(let round=0;round<7;round+=1)assert.equal(errorOf(await signIn(OWNER.email,"not-the-password")),WRONG);
    requestFrom("192.0.2.1");
    assert.deepEqual(await signIn(OWNER.email,PASSWORD),{redirect:"/flights"});
    assert.match(successOf(await change(PASSWORD,NEXT_PASSWORD)),/Password changed/);
  });

  test("a successful password change starts the count again",async()=>{
    await signIn(OWNER.email,PASSWORD);
    for(let round=0;round<7;round+=1)await change("not-the-password",NEXT_PASSWORD);
    assert.match(successOf(await change(PASSWORD,NEXT_PASSWORD)),/Password changed/);
    assert.match(errorOf(await change("not-the-password",PASSWORD)),/Current password is incorrect/);
  });

  test("old attempts are removed in limited batches, only after a successful sign-in",async()=>{
    sql(`INSERT INTO auth_login_attempts(email_hash,ip_hash,attempted_at) SELECT 'old'||n,'old',NOW()-INTERVAL '8 days' FROM generate_series(1,600) n;
      INSERT INTO auth_login_attempts(email_hash,ip_hash,attempted_at) VALUES('recent','recent',NOW()-INTERVAL '6 days');`);
    const old=()=>Number(sql("SELECT COUNT(*) FROM auth_login_attempts WHERE ip_hash='old'"));
    await signIn(OWNER.email,"not-the-password");
    assert.equal(old(),600);
    await signIn(OWNER.email,PASSWORD);
    assert.equal(old(),100);
    await signIn(OWNER.email,PASSWORD);
    assert.equal(old(),0);
    assert.equal(sql("SELECT COUNT(*) FROM auth_login_attempts WHERE ip_hash='recent'"),"1");
  });
});
