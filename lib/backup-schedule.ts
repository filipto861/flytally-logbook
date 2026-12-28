import "server-only";
import { sql } from "@/lib/db";
import { createStoredBackup } from "@/lib/backup-center";

/** The function is killed at 300 s: no account is started after 220 s, and none may take longer than 60 s. */
const START_BUDGET_MS=220_000,ACCOUNT_LIMIT_MS=60_000;

type CreateBackup=(userId:number,kind:"automatic",signal:AbortSignal)=>Promise<unknown>;
export type ScheduledBackupOptions={started?:number;now?:()=>number;accountLimitMs?:number;create?:CreateBackup};
export type ScheduledBackupRun={users:number;processed:number;created:number;failed:number;remaining:number};

/** Gives up waiting at the limit even if the work ignores the signal. */
async function withinLimit(create:CreateBackup,userId:number,limitMs:number){
  const signal=AbortSignal.timeout(limitMs);
  let giveUp=()=>{};
  const limit=new Promise<never>((_,reject)=>{giveUp=()=>reject(signal.reason);signal.addEventListener("abort",giveUp,{once:true})});
  // The timer of AbortSignal.timeout alone does not keep Node.js running.
  const keepAlive=setInterval(()=>{},limitMs);
  try{return await Promise.race([create(userId,"automatic",signal),limit])}
  finally{signal.removeEventListener("abort",giveUp);clearInterval(keepAlive)}
}

/**
 * Backs up every active account without a recent automatic backup, within the time budget.
 *
 * Failed attempts are not stored, so an account that fails or runs into its limit every night always counts
 * as waiting longest. Two queues therefore share the time equally: one from a place that moves with the date,
 * and one with the longest-waiting account first. The next account comes from the queue that has used less
 * time so far, beginning with the moving one. Whatever such accounts consume, the other queue moves on.
 */
export async function runScheduledBackups({now=Date.now,started=now(),accountLimitMs=ACCOUNT_LIMIT_MS,create=createStoredBackup}:ScheduledBackupOptions={}):Promise<ScheduledBackupRun>{
  const rows=await sql`SELECT u.id FROM users u
    LEFT JOIN LATERAL (SELECT b.created_at FROM account_backups b WHERE b.user_id=u.id AND b.kind='automatic' ORDER BY b.created_at DESC,b.id DESC LIMIT 1) last ON TRUE
    WHERE u.active=1 AND (last.created_at IS NULL OR last.created_at<=NOW()-INTERVAL '20 hours')
    ORDER BY last.created_at NULLS FIRST,u.id` as Array<{id:number|string}>;
  const waiting=rows.map(row=>Number(row.id)),done=new Set<number>();
  // A large prime step, so that every place has its day.
  const start=waiting.length?Math.floor(started/86_400_000)*7919%waiting.length:0;
  const moving={next:0,used:0,ids:[...waiting.slice(start),...waiting.slice(0,start)]},longest={next:0,used:0,ids:waiting};
  let created=0,failed=0;
  while(done.size<waiting.length&&now()-started<START_BUDGET_MS){
    const queue=moving.used<=longest.used?moving:longest;
    while(done.has(queue.ids[queue.next]))queue.next++;
    const userId=queue.ids[queue.next],from=now();
    done.add(userId);
    try{if(await withinLimit(create,userId,accountLimitMs))created++}
    catch(error){failed++;console.error("scheduled-user-backup-failed",{userId,error})}
    queue.used+=now()-from;
  }
  return{users:waiting.length,processed:done.size,created,failed,remaining:waiting.length-done.size};
}
