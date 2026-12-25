// Backup download, stored backups and the scheduled run, through the real route handlers and
// server actions on the full production-like schema, with an account of more than 20 MB.
import assert from "node:assert/strict";
import { spawn,spawnSync,type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { afterEach,before,describe,test } from "node:test";
import { gzipSync } from "node:zlib";
import { actAs,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";

const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1";
const databaseUrl=process.env.DATABASE_URL??"";
const LARGE=9001,SMALL=9002,MB=1024*1024;
process.env.SESSION_SECRET??="test-session-secret-not-for-production-0123456789";
process.env.SIGNING_SECRET??="test-signing-secret-not-for-production-0123456789";
process.env.CRON_SECRET="test-cron-secret";

function sql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8",maxBuffer:64*MB});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}
const count=(query:string)=>Number(sql(`SELECT COUNT(*) FROM ${query}`));

type Backup=Record<string,Array<Record<string,unknown>>>&{counts:Record<string,number>};
type RestoreState={error?:string;preview?:{authenticity:string;source:Record<string,number>}};
let exportRoute:(request:Request)=>Promise<Response>,storedRoute:(request:Request,context:{params:Promise<{id:string}>})=>Promise<Response>,cronRoute:(request:Request)=>Promise<Response>;
let restorePortableBackup:(state:RestoreState,form:FormData)=>Promise<RestoreState>;
let createStoredBackup:(userId:number,kind:string,signal?:AbortSignal)=>Promise<{id:number;digest:string;rawBytes:number}|null>;
let runScheduledBackups:(options?:{started?:number;now?:()=>number;accountLimitMs?:number;create?:(userId:number)=>Promise<unknown>})=>Promise<Record<string,number>>;
let openAccountBackup:(userId:number,signal?:AbortSignal)=>Promise<{counts:Record<string,number>}>;

const download=(user:number)=>{actAs(user);return exportRoute(new Request("https://app.example/api/export?format=json"))};
const stored=(user:number,id:number)=>{actAs(user);return storedRoute(new Request(`https://app.example/api/backups/${id}`),{params:Promise.resolve({id:String(id)})})};
async function read(response:Response){
  assert.equal(response.status,200);
  const pieces:Buffer[]=[];
  for await(const piece of response.body as unknown as AsyncIterable<Uint8Array>)pieces.push(Buffer.from(piece));
  return{text:Buffer.concat(pieces).toString("utf8"),largest:Math.max(...pieces.map(piece=>piece.length))};
}
/** A failed test must not leave a session holding its locks. */
const children:ChildProcess[]=[];
afterEach(()=>{for(const child of children.splice(0))child.kill()});
/** A second database session: runs its script, then holds its locks until finish() commits. */
async function session(script:string){
  const child=spawn("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{stdio:["pipe","pipe","inherit"]});
  children.push(child);
  child.stdin.write(`BEGIN;${script};SELECT 'ready';\n`);
  await once(child.stdout,"data");
  return{finish:async(last="")=>{const closed=once(child,"close");child.stdin.end(`${last};COMMIT;\n`);assert.equal((await closed)[0],0)}};
}
/** Runs a script with the server modules in its own process, so that it can wait on a lock while this one goes on. */
function serverProcess(script:string){
  const child=spawn(process.execPath,["--experimental-strip-types","--input-type=module","-e",`import { importServerModule } from ${JSON.stringify(new URL("./server-modules.ts",import.meta.url).href)};${script}`],{stdio:["ignore","pipe","pipe"],env:process.env});
  children.push(child);
  let output="",errors="";child.stdout.on("data",data=>{output+=data});child.stderr.on("data",data=>{errors+=data});
  return{done:once(child,"close").then(([code])=>{assert.equal(code,0,errors.slice(-2000));return output.trim()})};
}
async function untilWaiting(query:string){
  for(let round=0;round<200;round++){
    if(count(`pg_stat_activity WHERE wait_event_type='Lock' AND query ILIKE '%${query}%' AND pid<>pg_backend_pid()`)>0)return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  assert.fail(`${query} never waited for a lock`);
}
const preview=(user:number,text:string)=>{
  actAs(user);const form=new FormData();
  form.set("backup",new File([text],"backup.json"));form.set("intent","preview");
  return restorePortableBackup({},form);
};

describe("backup download and scheduled backups",{skip:!enabled},()=>{
  let large="";
  before(async()=>{
    bootstrapProductionSchema();
    sql(`
      INSERT INTO flights(id,user_id,date,evidence,registration,aircraft_type,aircraft_class,departure,arrival,off_block,on_block,role,commander,note)
        SELECT 90000+g,${LARGE},(DATE '2005-01-01'+(g%500))::text,'EASA','OK-S'||(g%20),'B23','SEP','LKLT','LKPR','08:00','09:00','PIC','Scale Pilot',E'Note "quoted" \\\\ back\\n  "integrity": { ěšč 😀 '||g FROM generate_series(1,12000) g WHERE g>7000;
      INSERT INTO flight_tracks(user_id,flight_id,file_name,point_count,coordinates_json)
        SELECT ${LARGE},g,'track.gpx',2000,(SELECT json_agg(json_build_object('lat',50+(p*g%977)/1000.0,'lon',14+(p*g%983)/1000.0,'alt',p,'time','2026-01-01T08:00:00Z'))::text FROM generate_series(1,2000) p) FROM generate_series(99971,100030) g;
      ANALYZE;`);
    const session=`data:text/javascript,${encodeURIComponent(`export const getSession=async()=>({userId:globalThis.__flytallyTestUserId,role:"user"});export const privacyHash=value=>value;export const requestMetadata=async()=>({});`)}`;
    await importServerModule("lib/db.ts");
    registerHooks({resolve:(specifier,context,next)=>specifier==="@/lib/auth/session"?{url:session,shortCircuit:true}:next(specifier,context)});
    exportRoute=(await importServerModule<{GET:typeof exportRoute}>("app/api/export/route.ts")).GET;
    storedRoute=(await importServerModule<{GET:typeof storedRoute}>("app/api/backups/[id]/route.ts")).GET;
    cronRoute=(await importServerModule<{GET:typeof cronRoute}>("app/api/cron/backups/route.ts")).GET;
    ({restorePortableBackup}=await importServerModule<{restorePortableBackup:typeof restorePortableBackup}>("app/(protected)/export/actions.ts"));
    ({createStoredBackup}=await importServerModule<{createStoredBackup:typeof createStoredBackup}>("lib/backup-center.ts"));
    ({runScheduledBackups}=await importServerModule<{runScheduledBackups:typeof runScheduledBackups}>("lib/backup-schedule.ts"));
    ({openAccountBackup}=await importServerModule<{openAccountBackup:typeof openAccountBackup}>("lib/account-backup.ts"));
  });

  test("an account of more than 20 MB downloads in small pieces, complete and in backup order",async()=>{
    const response=await download(LARGE),{text,largest}=await read(response);
    large=text;
    assert.match(response.headers.get("content-disposition")!,/^attachment; filename=flytally-backup-\d{4}-\d\d-\d\d\.json$/);
    assert.equal(response.headers.get("cache-control"),"private, no-store");
    assert.ok(text.length>20*MB,`${text.length} characters`);
    assert.ok(largest<MB,`largest piece ${largest} bytes`);
    const backup=JSON.parse(text) as Backup;
    assert.equal(JSON.stringify(backup,null,2),text,"same layout as a backup serialised in memory");
    // Many flights share date and time, and ids pass from five to six digits, so the last sort key matters.
    assert.equal(backup.flights.map(row=>row.id).join(),sql(`SELECT string_agg(id::text,',' ORDER BY date,off_block,id) FROM flights WHERE user_id=${LARGE}`));
    const track=backup.flight_tracks[7];
    assert.equal(track.coordinates_json,sql(`SELECT coordinates_json FROM flight_tracks WHERE id=${track.id}`));
    assert.equal(backup.flight_tracks.length,60);
    for(const row of [backup.flights[0],track])assert.ok(!("backup_row_version" in row));
  });

  test("the download fits into a small heap",()=>{
    const script=`
      import { importServerModule } from ${JSON.stringify(new URL("./server-modules.ts",import.meta.url).href)};
      const {openAccountBackup}=await importServerModule("lib/account-backup.ts");
      let bytes=0;for await(const piece of (await openAccountBackup(${LARGE})).text)bytes+=Buffer.byteLength(piece);
      console.log(bytes);`;
    // Holding the text, as a string of more than 20 MB twice over, does not fit next to the modules.
    const child=spawnSync(process.execPath,["--max-old-space-size=48","--experimental-strip-types","--input-type=module","-e",script],{encoding:"utf8",env:process.env});
    assert.equal(child.status,0,child.stderr.slice(-2000));
    assert.equal(Number(child.stdout),Buffer.byteLength(large));
  });

  test("the restore preview accepts the download and rejects it cut off",async()=>{
    const accepted=await preview(LARGE,large);
    assert.equal(accepted.error,undefined);
    assert.equal(accepted.preview?.authenticity,"verified");
    assert.equal(accepted.preview?.source.flights,5001);
    assert.match((await preview(LARGE,large.slice(0,large.length>>1))).error!,/not valid JSON/);
    assert.match((await preview(LARGE,large.slice(0,-1))).error!,/not valid JSON/);
    assert.match((await preview(LARGE,`${large.slice(0,large.lastIndexOf(',\n  "integrity"'))}\n}`)).error!,/no supported SHA-256/);
  });

  test("a download breaks off when a flight changes underneath it, but not for a notification that was read",async t=>{
    sql(`INSERT INTO user_notifications(user_id,kind,title) SELECT ${LARGE},'info','Hello'`);
    const calm=(await download(LARGE)).body!.getReader();
    const decoder=new TextDecoder();
    let text=decoder.decode((await calm.read()).value,{stream:true});
    sql(`UPDATE user_notifications SET read_at=NOW() WHERE user_id=${LARGE}`);
    for(;;){const{done,value}=await calm.read();if(done)break;text+=decoder.decode(value,{stream:true})}
    assert.ok((JSON.parse(text) as Backup).user_notifications.every(row=>row.read_at));

    const disturbed=(await download(LARGE)).body!.getReader();
    await disturbed.read();
    sql(`UPDATE flights SET note='changed' WHERE id=101999`);
    const logged=t.mock.method(console,"error",()=>{});
    await assert.rejects(async()=>{while(!(await disturbed.read()).done);},/changed while the backup/);
    assert.equal(logged.mock.callCount(),1);
  });

  test("a stored backup downloads in pieces, only for its owner, and not when it is damaged",async()=>{
    const created=(await createStoredBackup(LARGE,"manual"))!,{text,largest}=await read(await stored(LARGE,created.id));
    assert.equal(Buffer.byteLength(text),created.rawBytes);
    assert.ok(largest<MB);
    const backup=JSON.parse(text) as Backup;
    assert.equal(backup.flights.length,5001);
    assert.equal((backup.integrity as unknown as {payload_sha256:string}).payload_sha256,created.digest);
    assert.equal((await preview(LARGE,text)).preview?.authenticity,"verified");
    assert.equal((await stored(SMALL,created.id)).status,404);

    const save=(payload:Buffer,digest=created.digest)=>Number(sql(`INSERT INTO account_backups(user_id,kind,version,exported_at,payload_base64,payload_sha256,raw_bytes,compressed_bytes) VALUES(${LARGE},'manual',13,NOW(),'${payload.toString("base64")}','${digest}',1,1) RETURNING id`));
    assert.equal((await stored(LARGE,save(gzipSync(text.replace('"Scale Pilot"','"Other Pilot"'))))).status,404,"changed content");
    assert.equal((await stored(LARGE,save(gzipSync(text).subarray(0,-2000)))).status,404,"cut off");
    assert.equal((await stored(LARGE,save(gzipSync(text),"0".repeat(64)))).status,404,"another digest");
    // Any other layout of the same content still verifies through the full check.
    assert.deepEqual(JSON.parse((await read(await stored(LARGE,save(gzipSync(JSON.stringify(backup)))))).text),backup);
  });

  test("the backup reads one snapshot: rows committed while it is being opened are not in it",async()=>{
    const before=(await openAccountBackup(SMALL)).counts.connection_audit_log;
    // The backup process fixes its snapshot, then waits for this table late in its list of sections.
    const other=await session("LOCK TABLE connection_audit_log IN ACCESS EXCLUSIVE MODE");
    const opening=serverProcess(`const {openAccountBackup}=await importServerModule("lib/account-backup.ts");console.log((await openAccountBackup(${SMALL})).counts.connection_audit_log);`);
    await untilWaiting("FROM connection_audit_log");
    await other.finish(`INSERT INTO connection_audit_log(actor_user_id,subject_user_id,entity_type,entity_id,event_type) VALUES(${SMALL},${LARGE},'connection',1,'synthetic')`);
    assert.equal(Number(await opening.done),before);
    assert.equal((await openAccountBackup(SMALL)).counts.connection_audit_log,before+1);
  });

  test("no copy survives when the account is deleted while its backup is being stored",async()=>{
    sql(`DELETE FROM account_backups;
      INSERT INTO users(id,email,display_name,role,active,email_verified_at) VALUES(19001,'leaving@example.test','Leaving','user',1,NOW())`);
    // The deletion has already removed the stored backups when it stops at this table; then the backup wants to be stored.
    const other=await session("LOCK TABLE auth_events IN ACCESS EXCLUSIVE MODE");
    const deletion=serverProcess(`const {eraseAccountForPrivacy}=await importServerModule("lib/privacy-account.ts");await eraseAccountForPrivacy(19001);`);
    await untilWaiting("DELETE FROM auth_events");
    const storing=serverProcess(`const {createStoredBackup}=await importServerModule("lib/backup-center.ts");console.log(await createStoredBackup(19001,"manual"));`);
    await untilWaiting("INSERT INTO account_backups");
    await other.finish();
    await deletion.done;
    assert.equal(await storing.done,"null");
    assert.equal(count("account_backups WHERE user_id=19001"),0);
    assert.equal(sql("SELECT active FROM users WHERE id=19001"),"0");
  });

  test("an aborted backup stops and stores nothing",async()=>{
    const reason=new Error("limit reached");
    await assert.rejects(createStoredBackup(LARGE,"manual",AbortSignal.abort(reason)),reason);
    assert.equal(count(`account_backups WHERE user_id=${LARGE}`),0);
  });

  describe("scheduled run",()=>{
    const reset=(users:number)=>sql(`DELETE FROM account_backups;DELETE FROM users WHERE id>=20000;
      INSERT INTO users(id,email,display_name,role,active,email_verified_at) SELECT 20000+g,'scheduled'||g||'@example.test','Pilot','user',1,NOW() FROM generate_series(1,${users}) g;`);
    const backedUp=(id:number,hours:number)=>sql(`INSERT INTO account_backups(user_id,kind,version,exported_at,created_at,payload_base64,payload_sha256,raw_bytes,compressed_bytes) VALUES(${id},'automatic',13,NOW(),NOW()-INTERVAL '${hours} hours','','',0,0)`);

    test("every active account waiting for a backup is due, the longest-waiting first",async()=>{
      reset(700);
      sql(`UPDATE users SET active=0 WHERE id=20700`);
      backedUp(20001,30);backedUp(20002,50);backedUp(20003,5);
      const seen:number[]=[];
      const run=await runScheduledBackups({now:()=>0,create:async id=>{seen.push(id);return{}}});
      const due=Number(sql("SELECT COUNT(*) FROM users WHERE active=1"))-1;
      assert.deepEqual(run,{users:due,processed:due,created:due,failed:0,remaining:0});
      assert.equal(new Set(seen).size,due);
      assert.ok(!seen.includes(20003)&&!seen.includes(20700));
      assert.ok(seen.indexOf(20002)<seen.indexOf(20001),"the older backup first");
    });

    test("the run stops at its time budget and one failing account does not stop the others",async t=>{
      const logged=t.mock.method(console,"error",()=>{});
      let clock=0;
      const run=await runScheduledBackups({now:()=>clock,create:async id=>{clock+=10_000;if(id%5===0)throw new Error("synthetic");return{}}});
      assert.equal(run.processed,22);
      assert.equal(run.remaining,run.users-22);
      assert.ok(run.failed>0&&run.created+run.failed===22);
      assert.equal(logged.mock.callCount(),run.failed);
    });

    test("accounts that use up their time every night cannot keep the others from their backup",async t=>{
      t.mock.method(console,"error",()=>{});
      for(const stuck of [1,6]){
        // The stuck accounts wait longest, never succeed and ignore the abort signal. A night has room for about ten others.
        reset(30+stuck);sql("UPDATE users SET active=0 WHERE id<20000");
        const others=30,limit=60_000;let clock=0;
        for(let night=0;night<12;night++){
          const started=(20_000+night)*86_400_000;clock=started;let attempted=0;
          const run=await runScheduledBackups({started,now:()=>clock,accountLimitMs:5,create:async id=>{
            attempted++;
            if(id<=20000+stuck){clock+=limit;return new Promise(()=>{})}
            clock+=20_000;backedUp(id,0);return{};
          }});
          assert.equal(run.processed,attempted);
          // With several stuck accounts a single night can be poor, when both queues meet them; the nights together must not be.
          if(stuck===1)assert.ok(run.created>=4,`night ${night}: ${run.created} backups`);
          assert.ok(clock-started<=280_000,"the run ends before the function is killed");
          sql("UPDATE account_backups SET created_at=created_at-INTERVAL '1 day'");
        }
        assert.equal(Number(sql(`SELECT COUNT(DISTINCT user_id) FROM account_backups WHERE user_id>${20000+stuck}`)),others,`${stuck} stuck`);
      }
      sql("UPDATE users SET active=1 WHERE id<19000");
    });

    test("the cron route stores the backups, reports the run and needs its secret",async t=>{
      reset(3);sql(`DELETE FROM flights WHERE user_id=${LARGE} AND id<101900`);
      const call=(secret:string)=>cronRoute(new Request("https://app.example/api/cron/backups",{headers:{authorization:`Bearer ${secret}`}}));
      assert.equal((await call("wrong")).status,401);
      const response=await call("test-cron-secret"),body=await response.json() as Record<string,unknown>;
      assert.equal(response.status,200);
      assert.equal(body.created,5);assert.equal(body.remaining,0);
      assert.equal(count("account_backups WHERE kind='automatic'"),5);
      assert.equal((await (await call("test-cron-secret")).json() as Record<string,unknown>).users,0,"nobody is due twice a day");

      const logged=t.mock.method(console,"error",()=>{});
      sql("DELETE FROM account_backups;DROP TABLE auth_password_resets");
      const partial=await call("test-cron-secret"),state=await partial.json() as Record<string,unknown>;
      assert.equal(partial.status,207);
      assert.equal(state.retentionSwept,false);assert.equal(state.created,5,"a failed clean-up does not cost anyone the backup");
      assert.equal(logged.mock.callCount(),1);
    });
  });
});
