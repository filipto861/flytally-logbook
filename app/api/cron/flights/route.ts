import { setTimeout as wait } from "node:timers/promises";
import { cronRequestAuthorized } from "@/lib/cron-auth";
import { cleanup,loadWatches,sync } from "@/lib/online/store";
import { dayMs } from "@/lib/online/track";

export const dynamic="force-dynamic";
export const maxDuration=300;

export async function GET(request:Request){
  if(!cronRequestAuthorized(process.env.CRON_SECRET,request.headers.get("authorization")))return Response.json({error:"Unauthorized"},{status:401});
  const started=Date.now(),day=new Date(started-dayMs).toISOString().slice(0,10);
  await cleanup();
  const watches=await loadWatches(day);
  let checked=0,failed=0,last=0;
  for(const watch of watches){
    if(Date.now()-started>220000)break;
    await wait(Math.max(0,last+7100-Date.now()));
    last=Date.now();
    try{
      const {report}=await sync(watch,day);
      if(/unavailable|retry in|http:|check ICAO/.test(report))failed++;
    }catch{failed++}
    checked++;
  }
  const remaining=watches.length-checked;
  return Response.json({day,checked,failed,remaining},{status:failed||remaining?207:200});
}
