import assert from "node:assert/strict";
import test from "node:test";
import { BACKUP_DOWNLOAD_INCOMPLETE,readBackupDownload } from "../lib/backup-download.ts";
import { parsePortableBackup,portableBackupDigest,portableBackupRequiredSections,type BackupRow } from "../lib/portable-backup.ts";
import { backupBody,createBackupTextVerifier,writePortableBackup } from "../lib/portable-backup-stream.ts";

const NAMES=portableBackupRequiredSections(13);
const TRICKY='Line\nbreak "quoted" \\ back\\\\ ,\n  "integrity": { ěšč 😀 \ud800';
const flights:BackupRow[]=Array.from({length:400},(_,index)=>({id:index+1,user_id:7,note:`${TRICKY} ${"x".repeat(index)}`,empty:"",none:null,nested:{list:[],object:{},values:[1,"a b"]},at:new Date(0)}));
const head={format:"pilot-logbook-portable",version:13,exported_at:"2026-01-01T00:00:00.000Z",profile:{id:7},counts:Object.fromEntries(NAMES.map(name=>[name,name==="flights"?flights.length:0]))};
const seal=(digest:string)=>({algorithm:"SHA-256",payload_sha256:digest,signature_version:1,server_signature:"a".repeat(64)});
const write=()=>writePortableBackup(head,NAMES.map(name=>({name,count:name==="flights"?flights.length:0,pages:async function*(){if(name==="flights"){yield flights.slice(0,250);yield flights.slice(250)}}})),seal);
async function collect(){
  const pieces:string[]=[],text=write();
  for(;;){const next=await text.next();if(next.done)return{pieces,json:pieces.join(""),digest:next.value};pieces.push(next.value)}
}

test("a backup written in pieces is identical to one serialised in memory, digest included",async()=>{
  const payload={...head,...Object.fromEntries(NAMES.map(name=>[name,name==="flights"?flights:[]]))},{pieces,json,digest}=await collect();
  assert.equal(digest,await portableBackupDigest(JSON.stringify(payload)));
  assert.equal(json,JSON.stringify({...payload,integrity:seal(digest)},null,2));
  assert.ok(pieces.length>2);
  assert.equal((await parsePortableBackup(json)).digest,digest);
});

test("a section that ends early fails the backup instead of closing it",async()=>{
  const text=writePortableBackup(head,[{name:"flights",count:2,pages:async function*(){yield flights.slice(0,1)}}],seal);
  await assert.rejects(async()=>{for await(const _ of text);},/flights is incomplete/);
});

test("the backup check rejects a file that was cut off, wherever the cut is",async()=>{
  const{json}=await collect();
  for(const cut of [1,2,json.length-1,json.length-2,json.length-100,json.indexOf(',\n  "integrity": {'),json.length>>1])await assert.rejects(parsePortableBackup(json.slice(0,cut)),/not valid JSON/);
  // Closed by hand after the cut, so it is valid JSON again.
  await assert.rejects(parsePortableBackup(`${json.slice(0,json.lastIndexOf(',\n  "integrity": {'))}\n}`),/no supported SHA-256/);
  await assert.rejects(parsePortableBackup(json.replace('"note": "Line','"note": "line')),/Integrity check failed/);
});

test("stored backup text is verified across any piece boundary",async()=>{
  const{json,digest}=await collect(),bytes=Buffer.from(json);
  const verify=(source:Buffer,size:number)=>{const verifier=createBackupTextVerifier();for(let at=0;at<source.length;at+=size)verifier.update(source.subarray(at,at+size));return verifier.finish()};
  for(const size of [1,7,4096,bytes.length])assert.equal(verify(bytes,size),digest);
  assert.equal(verify(bytes.subarray(0,-1),4096),null);
  assert.equal(verify(bytes.subarray(0,bytes.length>>1),4096),null);
  assert.equal(verify(Buffer.from(json.replace('"note": "Line','"note": "line')),4096),null);
});

const response=(chunks:AsyncIterator<string|Uint8Array>)=>new Response(backupBody(chunks,()=>{}),{headers:{"content-disposition":"attachment; filename=flytally-backup-2026-01-01.json"}});
test("the browser saves a download only when all of it arrived",async()=>{
  const{json,pieces}=await collect(),progress:number[]=[];
  const{file,name}=await readBackupDownload(response(write()),bytes=>progress.push(bytes));
  assert.equal(await file.text(),json);
  assert.equal(name,"flytally-backup-2026-01-01.json");
  assert.equal(progress.at(-1),Buffer.byteLength(json));
  const incomplete={message:BACKUP_DOWNLOAD_INCOMPLETE};
  await assert.rejects(readBackupDownload(response(async function*(){yield pieces[0];throw new Error("database gone")}())),incomplete);
  await assert.rejects(readBackupDownload(response(async function*(){yield* pieces.slice(0,-1)}())),incomplete);
  await assert.rejects(readBackupDownload(new Response("Unauthorized",{status:401})),/signed out/);
  await assert.rejects(readBackupDownload(new Response("",{status:500})),/could not be prepared/);
});

test("a response body reads the backup only as fast as the client takes it, and stops when the client leaves",async()=>{
  let produced=0,closed=false;
  const body=backupBody(async function*(){try{for(;;){produced++;yield "x"}}finally{closed=true}}(),()=>{}),reader=body.getReader();
  await reader.read();await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(produced,1);
  await reader.cancel();
  assert.ok(closed);
});

test("a client that leaves while a piece is being read is not reported as a failure, a real failure is",async()=>{
  const logged:unknown[]=[],log=(error:unknown)=>{logged.push(error)};
  let deliver=()=>{},reading=()=>{};
  const started=new Promise<void>(resolve=>{reading=resolve});
  const leaving=backupBody(async function*(){await new Promise<void>(resolve=>{deliver=resolve;reading()});yield "x"}(),log).getReader();
  const pending=leaving.read();
  await started;
  const left=leaving.cancel();
  deliver();await Promise.all([pending,left]);
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(logged,[]);
  const failure=new Error("database gone"),failing=backupBody(async function*():AsyncGenerator<string>{throw failure}(),log).getReader();
  await assert.rejects(failing.read(),failure);
  assert.deepEqual(logged,[failure]);
});
