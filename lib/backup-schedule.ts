import "server-only";
import { sql } from "@/lib/db";
import { createStoredBackup } from "@/lib/backup-center";

/** No new account is started after START_BUDGET; a backup still running at HARD_STOP is given up. The function is killed at 300 s. */
const START_BUDGET_MS=240_000,HARD_STOP_MS=280_000;

/**
 * Longest-waiting account first. Every second place goes to the next account from a point that moves
 * with each daily run, so accounts whose backup fails every time cannot hold the front of the queue
 * and keep the others from their turn.
 */
export function backupOrder(waiting:readonly number[],day:number):number[]{
  const start=waiting.length?day*7919%waiting.length:0; // A large prime step, so every place has its day.
  const rotated=[...waiting.slice(start),...waiting.slice(0,start)];
  return[...new Set(waiting.flatMap((id,index)=>[id,rotated[index]]))];
}

export type ScheduledBackupRun={users:number;processed:number;created:number;failed:number;remaining:number};
export async function runScheduledBackups({now=Date.now,create=createStoredBackup}:{now?:()=>number;create?:(userId:number,kind:"automatic",signal:AbortSignal)=>Promise<unknown>}={}):Promise<ScheduledBackupRun>{
  const started=now();
  const rows=await sql`SELECT u.id FROM users u
    LEFT JOIN LATERAL (SELECT b.created_at FROM account_backups b WHERE b.user_id=u.id AND b.kind='automatic' ORDER BY b.created_at DESC,b.id DESC LIMIT 1) last ON TRUE
    WHERE u.active=1 AND (last.created_at IS NULL OR last.created_at<=NOW()-INTERVAL '20 hours')
    ORDER BY last.created_at NULLS FIRST,u.id` as Array<{id:number|string}>;
  const order=backupOrder(rows.map(row=>Number(row.id)),Math.floor(started/86_400_000)),signal=AbortSignal.timeout(HARD_STOP_MS);
  let processed=0,created=0,failed=0;
  for(const userId of order){
    if(now()-started>=START_BUDGET_MS)break;
    processed++;
    try{if(await create(userId,"automatic",signal))created++}
    catch(error){failed++;console.error("scheduled-user-backup-failed",{userId,error})}
  }
  return{users:order.length,processed,created,failed,remaining:order.length-processed};
}
