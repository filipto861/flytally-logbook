import { getSession } from "@/lib/auth/session";
import { openStoredBackup } from "@/lib/backup-center";
import { backupBody } from "@/lib/portable-backup-stream";

export const dynamic="force-dynamic";
export const maxDuration=300;

export async function GET(_request:Request,{params}:{params:Promise<{id:string}>}){
  const session=await getSession();if(!session)return new Response("Unauthorized",{status:401});const id=Number((await params).id);if(!Number.isSafeInteger(id)||id<=0)return new Response("Invalid backup",{status:400});
  try{const {exportedAt,text}=await openStoredBackup(session.userId,id),stamp=exportedAt.slice(0,10);return new Response(backupBody(text,error=>console.error("stored-backup-download-failed",{userId:session.userId,id,error})),{headers:{"content-type":"application/json; charset=utf-8","content-disposition":`attachment; filename=flytally-stored-backup-${stamp}-${id}.json`,"cache-control":"private, no-store"}})}catch(error){return new Response(error instanceof Error?error.message:"Backup not found",{status:404})}
}
