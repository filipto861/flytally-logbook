import { runScheduledBackups } from "@/lib/backup-schedule";
import { cronRequestAuthorized } from "@/lib/cron-auth";
import { runPrivacyRetentionSweep } from "@/lib/privacy-account";

export const dynamic="force-dynamic";
export const maxDuration=300;

export async function GET(request:Request){
  if(!cronRequestAuthorized(process.env.CRON_SECRET,request.headers.get("authorization")))return Response.json({error:"Unauthorized"},{status:401});
  const started=Date.now();
  let retentionSwept=true;
  try{await runPrivacyRetentionSweep()}catch(error){retentionSwept=false;console.error("privacy-retention-sweep-failed",error)}
  const run=await runScheduledBackups({started}),ok=retentionSwept&&run.failed===0;
  if(run.remaining)console.warn("scheduled-backups-incomplete",run);
  return Response.json({ok,retentionSwept,...run,completedAt:new Date().toISOString()},{status:ok?200:207});
}
