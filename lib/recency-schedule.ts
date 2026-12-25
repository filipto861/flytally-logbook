import "server-only";
import { sql } from "@/lib/db";
import { notifyUserOnce } from "@/lib/notifications";
import { recencyAlertsFromState,refreshRecencyState } from "@/lib/recency-service";

/** The function is killed at 300 s: no pilot is started after 240 s, and none may take longer than 20 s. */
const START_BUDGET_MS=240_000,PILOT_LIMIT_MS=20_000;

/** Gives up waiting at the limit. Work that still finishes later only stores its own pilot's snapshot. */
async function withinLimit<T>(work:Promise<T>,limitMs:number):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(`No result within ${limitMs} ms`)),limitMs)})])}
  finally{clearTimeout(timer)}
}

async function refreshAndNotify(userId:number,refresh:typeof refreshRecencyState):Promise<number>{
  const alerts=recencyAlertsFromState((await refresh(userId)).state);
  for(const alert of alerts)await notifyUserOnce(userId,{kind:"recency_warning",title:alert.title,body:alert.body,href:"/credentials?view=recency",dedupeKey:alert.dedupeKey});
  return alerts.length;
}

/**
 * Longest-waiting pilot first. Every second place goes to the next pilot from a point that moves with
 * each daily run, so accounts that fail every time cannot keep the others from their turn.
 */
export function recencyOrder(waiting:readonly number[],day:number):number[]{
  const start=waiting.length?day*7919%waiting.length:0; // A large prime step, so every place has its day.
  const rotated=[...waiting.slice(start),...waiting.slice(0,start)];
  return[...new Set(waiting.flatMap((id,index)=>[id,rotated[index]]))];
}

export type RecencyRun={users:number;processed:number;notifications:number;failed:number;remaining:number};
export async function runRecencyRefresh({now=Date.now,pilotLimitMs=PILOT_LIMIT_MS,refresh=refreshRecencyState}:{now?:()=>number;pilotLimitMs?:number;refresh?:typeof refreshRecencyState}={}):Promise<RecencyRun>{
  const started=now();
  const rows=await sql`SELECT s.user_id FROM user_settings s JOIN users u ON u.id=s.user_id WHERE COALESCE(u.active,1)=1
    ORDER BY s.preferences_json::jsonb->'recency_snapshot'->>'generatedAt' NULLS FIRST,s.user_id` as Array<{user_id:number|string}>;
  const order=recencyOrder(rows.map(row=>Number(row.user_id)),Math.floor(started/86_400_000));
  let attempted=0,processed=0,notifications=0,failed=0;
  for(const userId of order){
    if(now()-started>=START_BUDGET_MS)break;
    attempted++;
    try{
      notifications+=await withinLimit(refreshAndNotify(userId,refresh),pilotLimitMs);
      processed++;
    }catch(error){failed++;console.error("recency cron user failed",userId,error)}
  }
  return{users:order.length,processed,notifications,failed,remaining:order.length-attempted};
}
