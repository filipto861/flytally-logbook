import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/require-user";
import { getFlightOverlaps } from "@/lib/data/flight-overlaps";

export const dynamic="force-dynamic";

/** Read only: the pilot's own flights that overlap the values being entered. */
export async function GET(request:Request){
  const{userId}=await requireUser(),query=new URL(request.url).searchParams,value=(name:string)=>query.get(name)??"";
  const flights=await getFlightOverlaps(userId,{id:Number(value("id"))||null,date:value("date"),registration:value("registration"),offBlock:value("offBlock"),takeoff:value("takeoff"),landing:value("landing"),onBlock:value("onBlock")});
  return NextResponse.json({flights},{headers:{"Cache-Control":"private, no-store"}});
}
