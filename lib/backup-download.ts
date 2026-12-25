export const BACKUP_DOWNLOAD_INCOMPLETE="The download stopped before the backup was complete, so no file was saved. Check your connection and try again.";
/** A complete backup ends with its server signature; see writePortableBackup in lib/portable-backup-stream.ts. */
const COMPLETE_ENDING=/"payload_sha256":\s*"[a-f0-9]{64}"[^{}]*\}\s*\}\s*$/;

/** Reads a backup response to the end. Throws a message for the pilot unless the whole backup arrived. */
export async function readBackupDownload(response:Response,onProgress:(bytes:number)=>void=()=>{}):Promise<{file:Blob;name:string}>{
  if(response.status===401)throw new Error("You are signed out. Sign in and try again.");
  if(!response.ok||!response.body)throw new Error("The backup could not be prepared. Please try again.");
  const parts:Uint8Array<ArrayBuffer>[]=[],reader=response.body.getReader();
  let bytes=0;
  try{for(;;){const{done,value}=await reader.read();if(done)break;parts.push(value);bytes+=value.byteLength;onProgress(bytes)}}
  catch{throw new Error(BACKUP_DOWNLOAD_INCOMPLETE)}
  const file=new Blob(parts,{type:"application/json"});
  if(!COMPLETE_ENDING.test(await file.slice(-1024).text()))throw new Error(BACKUP_DOWNLOAD_INCOMPLETE);
  return{file,name:/filename="?([\w.-]+)"?/.exec(response.headers.get("content-disposition")??"")?.[1]??"flytally-backup.json"};
}
