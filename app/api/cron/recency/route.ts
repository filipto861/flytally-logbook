import { NextRequest,NextResponse } from "next/server";
import { ensureV1353Schema } from "@/lib/v1353-schema";
import { ensureV151Schema } from "@/lib/v151-schema";
import { cronRequestAuthorized } from "@/lib/cron-auth";
import { runRecencyRefresh } from "@/lib/recency-schedule";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=300;

export async function GET(request:NextRequest){
  if(!cronRequestAuthorized(process.env.CRON_SECRET,request.headers.get("authorization")))return NextResponse.json({error:"Unauthorized"},{status:401});
  await Promise.all([ensureV1353Schema(),ensureV151Schema()]);
  const run=await runRecencyRefresh();
  return NextResponse.json({ok:run.failed===0,...run});
}
