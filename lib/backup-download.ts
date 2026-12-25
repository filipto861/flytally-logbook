export const BACKUP_DOWNLOAD_INCOMPLETE="The download stopped before the backup was complete, so no file was saved. This also happens if your logbook changes during the download. Try again.";
export const BACKUP_DOWNLOAD_SIGNED_OUT="You are signed out. Sign in and try again.";
/** Pieces are handed to the browser as a Blob in portions of this size, so they are not all held twice at the end. */
const PORTION=8*1024*1024;
/** A complete backup ends with its server signature; see writePortableBackup in lib/portable-backup-stream.ts. */
const COMPLETE_ENDING=/"payload_sha256":\s*"[a-f0-9]{64}"[^{}]*\}\s*\}\s*$/;

/** Reads a backup response to the end. Throws a message for the pilot unless the whole backup arrived. */
export async function readBackupDownload(response:Response,onProgress:(bytes:number)=>void=()=>{}):Promise<{file:Blob;name:string}>{
  if(response.status===401)throw new Error(BACKUP_DOWNLOAD_SIGNED_OUT);
  if(!response.ok||!response.body)throw new Error("The backup could not be prepared. Please try again.");
  const portions:Blob[]=[],reader=response.body.getReader();
  let parts:Uint8Array<ArrayBuffer>[]=[],held=0,bytes=0;
  const handOver=()=>{portions.push(new Blob(parts));parts=[];held=0};
  try{for(;;){const{done,value}=await reader.read();if(done)break;parts.push(value);held+=value.byteLength;bytes+=value.byteLength;if(held>=PORTION)handOver();onProgress(bytes)}}
  catch{throw new Error(BACKUP_DOWNLOAD_INCOMPLETE)}
  handOver();
  const file=new Blob(portions,{type:"application/json"});
  if(!COMPLETE_ENDING.test(await file.slice(-1024).text()))throw new Error(BACKUP_DOWNLOAD_INCOMPLETE);
  return{file,name:/filename="?([\w.-]+)"?/.exec(response.headers.get("content-disposition")??"")?.[1]??"flytally-backup.json"};
}
