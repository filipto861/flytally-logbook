import "server-only";
import { once } from "node:events";
import { pipeline,Readable } from "node:stream";
import { createGunzip,createGzip,gunzipSync } from "node:zlib";
import { sql } from "@/lib/db";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { BackupChangedError,openAccountBackup } from "@/lib/account-backup";
import { parsePortableBackup } from "@/lib/portable-backup";
import { createBackupTextVerifier } from "@/lib/portable-backup-stream";

export type BackupKind="automatic"|"manual"|"pre_restore";
export type StoredBackup={id:number;kind:BackupKind;version:number;exportedAt:string;createdAt:string;digest:string;rawBytes:number;compressedBytes:number;counts:Record<string,number>};

const mapCounts=(value:unknown):Record<string,number>=>{let source=value;if(typeof source==="string")try{source=JSON.parse(source)}catch{source={}};if(!source||typeof source!=="object"||Array.isArray(source))return{};return Object.fromEntries(Object.entries(source as Record<string,unknown>).map(([key,count])=>[key,Number(count)||0]))};

async function pruneBackups(userId:number){
  await sql`WITH automatic AS (
      SELECT id,created_at,ROW_NUMBER() OVER(ORDER BY created_at DESC,id DESC) daily_rank FROM account_backups WHERE user_id=${userId} AND kind='automatic'
    ), weekly_representatives AS (
      SELECT DISTINCT ON (date_trunc('week',created_at)) id,created_at FROM account_backups WHERE user_id=${userId} AND kind='automatic' ORDER BY date_trunc('week',created_at),created_at DESC,id DESC
    ), weekly AS (SELECT id,ROW_NUMBER() OVER(ORDER BY created_at DESC,id DESC) rank FROM weekly_representatives), monthly_representatives AS (
      SELECT DISTINCT ON (date_trunc('month',created_at)) id,created_at FROM account_backups WHERE user_id=${userId} AND kind='automatic' ORDER BY date_trunc('month',created_at),created_at DESC,id DESC
    ), monthly AS (SELECT id,ROW_NUMBER() OVER(ORDER BY created_at DESC,id DESC) rank FROM monthly_representatives), manual AS (
      SELECT id,ROW_NUMBER() OVER(ORDER BY created_at DESC,id DESC) rank FROM account_backups WHERE user_id=${userId} AND kind='manual'
    ), pre_restore AS (
      SELECT id,ROW_NUMBER() OVER(ORDER BY created_at DESC,id DESC) rank FROM account_backups WHERE user_id=${userId} AND kind='pre_restore'
    ), keep AS (
      SELECT id FROM automatic WHERE daily_rank<=7 UNION SELECT id FROM weekly WHERE rank<=4 UNION SELECT id FROM monthly WHERE rank<=6 UNION SELECT id FROM manual WHERE rank<=10 UNION SELECT id FROM pre_restore WHERE rank<=5
    ) DELETE FROM account_backups WHERE user_id=${userId} AND id NOT IN(SELECT id FROM keep)`;
}

const MAX_COMPRESSED=50*1024*1024;

/**
 * Compresses the backup while it is read, so only the compressed bytes are held in memory. They are
 * stored as one column value, which is why those (at most 50 MB) cannot be written in parts.
 */
async function compressAccountBackup(userId:number,signal?:AbortSignal){
  const backup=await openAccountBackup(userId,signal),gzip=createGzip({level:9}),parts:Buffer[]=[];
  let rawBytes=0,compressedBytes=0,digest="";
  gzip.on("data",(part:Buffer)=>{parts.push(part);compressedBytes+=part.byteLength});
  try{
    for(;;){
      signal?.throwIfAborted();
      const next=await backup.text.next();
      if(next.done){digest=next.value;break}
      const piece=Buffer.from(next.value,"utf8");rawBytes+=piece.byteLength;
      if(!gzip.write(piece))await once(gzip,"drain");
      if(compressedBytes>MAX_COMPRESSED)break;
    }
    if(digest){gzip.end();await once(gzip,"end")}
  }finally{gzip.destroy()}
  if(compressedBytes>MAX_COMPRESSED)throw new Error("Compressed backup exceeds the 50 MB storage safety limit.");
  return{version:backup.version,exportedAt:backup.exportedAt,counts:backup.counts,digest,rawBytes,compressedBytes,payload:Buffer.concat(parts,compressedBytes).toString("base64")};
}

async function compressUnchangedAccount(userId:number,signal?:AbortSignal){
  for(let attempt=1;;attempt++)try{return await compressAccountBackup(userId,signal)}catch(error){if(!(error instanceof BackupChangedError)||attempt===3)throw error}
}

export async function createStoredBackup(userId:number,kind:BackupKind,signal?:AbortSignal):Promise<StoredBackup|null>{
  await ensureDatabaseOptimizations();
  if(kind==="automatic"){
    const recent=await sql`SELECT id FROM account_backups WHERE user_id=${userId} AND kind='automatic' AND created_at>NOW()-INTERVAL '20 hours' LIMIT 1`;
    if(recent[0])return null;
  }
  const built=await compressUnchangedAccount(userId,signal);
  signal?.throwIfAborted();
  // The row lock orders this against account deletion, so no copy can appear after the account is erased.
  const rows=await sql`WITH owner AS (SELECT id FROM users WHERE id=${userId} AND active=1 FOR SHARE)
    INSERT INTO account_backups(user_id,kind,version,exported_at,payload_base64,payload_sha256,raw_bytes,compressed_bytes,counts)
    SELECT id,${kind},${built.version},${built.exportedAt},${built.payload},${built.digest},${built.rawBytes},${built.compressedBytes},${JSON.stringify(built.counts)}::jsonb FROM owner
    WHERE ${kind}<>'automatic' OR NOT EXISTS(SELECT 1 FROM account_backups WHERE user_id=${userId} AND kind='automatic' AND created_at>NOW()-INTERVAL '20 hours')
    RETURNING id,kind,version,exported_at,created_at,payload_sha256,raw_bytes,compressed_bytes,counts` as Array<Record<string,unknown>>;
  if(!rows[0])return null;await pruneBackups(userId);return mapStoredBackup(rows[0]);
}

const mapStoredBackup=(row:Record<string,unknown>):StoredBackup=>({id:Number(row.id),kind:String(row.kind) as BackupKind,version:Number(row.version),exportedAt:String(row.exported_at||""),createdAt:String(row.created_at||""),digest:String(row.payload_sha256||""),rawBytes:Number(row.raw_bytes||0),compressedBytes:Number(row.compressed_bytes||0),counts:mapCounts(row.counts)});

export async function listStoredBackups(userId:number):Promise<StoredBackup[]>{
  await ensureDatabaseOptimizations();const rows=await sql`SELECT id,kind,version,exported_at,created_at,payload_sha256,raw_bytes,compressed_bytes,counts FROM account_backups WHERE user_id=${userId} ORDER BY created_at DESC,id DESC LIMIT 30` as Array<Record<string,unknown>>;return rows.map(mapStoredBackup);
}

export async function loadStoredBackup(userId:number,id:number){
  await ensureDatabaseOptimizations();const rows=await sql`SELECT payload_base64,payload_sha256 FROM account_backups WHERE id=${id} AND user_id=${userId} LIMIT 1` as Array<{payload_base64:string;payload_sha256:string}>;if(!rows[0])throw new Error("Backup not found.");
  let json:string;try{json=gunzipSync(Buffer.from(rows[0].payload_base64,"base64")).toString("utf8")}catch{throw new Error("Stored backup could not be decompressed.")}
  const parsed=await parsePortableBackup(json);if(parsed.digest!==rows[0].payload_sha256)throw new Error("Stored backup integrity check failed.");return{...parsed,json};
}

/** Base64 characters per read: a multiple of 4, so every part decodes on its own. */
const STORED_PART=4*1024*1024;

async function* storedBackupText(userId:number,id:number,characters:number):AsyncGenerator<Buffer>{
  async function* parts(){
    for(let from=1;from<=characters;from+=STORED_PART){
      const rows=await sql`SELECT substring(payload_base64 FROM ${from}::int FOR ${STORED_PART}::int) part FROM account_backups WHERE id=${id} AND user_id=${userId} LIMIT 1` as Array<{part:string}>;
      if(!rows[0])throw new Error("Backup not found.");
      yield Buffer.from(rows[0].part,"base64");
    }
  }
  // A read or decompression failure reaches the reader through gunzip; there is nothing left to do in the callback.
  yield* pipeline(Readable.from(parts()),createGunzip(),()=>{}) as AsyncIterable<Buffer>;
}

/**
 * Opens a stored backup for download without ever holding its whole text. The first pass checks the
 * stored digest, so a damaged backup is refused before the download starts.
 */
export async function openStoredBackup(userId:number,id:number):Promise<{exportedAt:string;text:AsyncGenerator<Buffer>}>{
  await ensureDatabaseOptimizations();
  const rows=await sql`SELECT exported_at,payload_sha256,length(payload_base64) characters FROM account_backups WHERE id=${id} AND user_id=${userId} LIMIT 1` as Array<{exported_at:Date|string;payload_sha256:string;characters:number|string}>;
  if(!rows[0])throw new Error("Backup not found.");
  const characters=Number(rows[0].characters),verifier=createBackupTextVerifier();
  try{for await(const piece of storedBackupText(userId,id,characters))verifier.update(piece)}
  catch(error){if(String((error as {code?:unknown}).code).startsWith("Z_"))throw new Error("Stored backup could not be decompressed.");throw error}
  // The verifier knows only the text layout FlyTally writes. The full check decides about anything else, and rejects damage.
  if(verifier.finish()!==rows[0].payload_sha256)await loadStoredBackup(userId,id);
  return{exportedAt:new Date(rows[0].exported_at).toISOString(),text:storedBackupText(userId,id,characters)};
}

export async function ensureDailyBackup(userId:number){try{return await createStoredBackup(userId,"automatic")}catch(error){console.error("automatic-backup-failed",{userId,error});return null}}
