import { createHash } from "node:crypto";
import type { BackupRow } from "./portable-backup.ts";

/** One data section: its declared row count and its rows, read page by page in backup order. */
export type BackupStreamSection={name:string;count:number;pages:()=>AsyncIterable<BackupRow[]>};
export type BackupIntegrity={algorithm:string;payload_sha256:string;signature_version?:number;server_signature?:string};

/** Text is handed on in pieces of about this many characters. */
const PIECE=64*1024;
const nested=(value:unknown,indent:string)=>JSON.stringify(value,null,2).replaceAll("\n",`\n${indent}`);

/**
 * Writes a portable backup piece by piece. The text equals JSON.stringify(backup,null,2) and the digest
 * equals the SHA-256 of JSON.stringify(payload), exactly as when the whole backup is held in memory.
 * "integrity" is the last key of the format, so the digest and signature are known when it is written,
 * and a file that was cut off never has them.
 */
export async function* writePortableBackup(head:Record<string,unknown>,sections:readonly BackupStreamSection[],seal:(digest:string)=>BackupIntegrity):AsyncGenerator<string,string>{
  const hash=createHash("sha256");
  hash.update(JSON.stringify(head).slice(0,-1));
  let text=JSON.stringify(head,null,2).slice(0,-2);
  for(const section of sections){
    const key=JSON.stringify(section.name);
    hash.update(`,${key}:[`);text+=`,\n  ${key}: [`;
    let written=0;
    for await(const page of section.pages())for(const row of page){
      hash.update(`${written?",":""}${JSON.stringify(row)}`);
      text+=`${written?",":""}\n    ${nested(row,"    ")}`;
      written++;
      if(text.length>=PIECE){yield text;text=""}
    }
    if(written!==section.count)throw new Error(`Backup section ${section.name} is incomplete.`);
    hash.update("]");text+=written?"\n  ]":"]";
  }
  hash.update("}");
  const digest=hash.digest("hex");
  yield `${text},\n  "integrity": ${nested(seal(digest),"  ")}\n}`;
  return digest;
}

const INTEGRITY=Buffer.from(',\n  "integrity": {');
const QUOTE=0x22,BACKSLASH=0x5c;

/**
 * Checks the text of a stored backup piece by piece: recomputes the payload digest and compares it with
 * the embedded one. finish() returns the digest, or null when the text is damaged, cut off or laid out differently.
 */
export function createBackupTextVerifier(){
  const hash=createHash("sha256");
  let rest:Buffer=Buffer.alloc(0),trailer:Buffer|null=null,inString=false,escaped=false;
  // The digest covers the compact form, so whitespace outside strings is left out.
  const payload=(bytes:Buffer)=>{
    const compact=Buffer.allocUnsafe(bytes.length);let length=0;
    for(const byte of bytes){
      if(inString){if(escaped)escaped=false;else if(byte===BACKSLASH)escaped=true;else if(byte===QUOTE)inString=false}
      else if(byte===0x20||byte===0x0a||byte===0x0d||byte===0x09)continue;
      else if(byte===QUOTE)inString=true;
      compact[length++]=byte;
    }
    hash.update(compact.subarray(0,length));
  };
  return{
    update(chunk:Buffer){
      if(trailer){trailer=Buffer.concat([trailer,chunk]);return}
      const bytes=rest.length?Buffer.concat([rest,chunk]):chunk,at=bytes.indexOf(INTEGRITY);
      if(at>=0){payload(bytes.subarray(0,at));rest=Buffer.alloc(0);trailer=Buffer.alloc(0);this.update(bytes.subarray(at+INTEGRITY.length));return}
      const keep=Math.min(bytes.length,INTEGRITY.length-1);
      payload(bytes.subarray(0,bytes.length-keep));rest=Buffer.from(bytes.subarray(bytes.length-keep));
    },
    finish():string|null{
      hash.update("}");
      const digest=hash.digest("hex");
      let embedded:unknown;try{embedded=(JSON.parse(`{"integrity":{${trailer?.toString("utf8")??""}`) as {integrity:BackupIntegrity}).integrity.payload_sha256}catch{}
      return embedded===digest?digest:null;
    },
  };
}

/** A response body that asks for the next piece only when the client is ready for it. A failure breaks the response off. */
export function backupBody(chunks:AsyncIterator<string|Uint8Array>,onError:(error:unknown)=>void):ReadableStream<Uint8Array<ArrayBuffer>>{
  const encoder=new TextEncoder();
  let cancelled=false;
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller){
      try{
        const next=await chunks.next();
        if(cancelled)return; // The client left while this piece was being read.
        if(next.done)controller.close();
        else controller.enqueue(typeof next.value==="string"?encoder.encode(next.value):new Uint8Array(next.value));
      }catch(error){onError(error);throw error}
    },
    async cancel(){cancelled=true;await chunks.return?.()},
  },{highWaterMark:0});
}
