import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth/require-user";
import { getFlightOverlaps } from "@/lib/data/flight-overlaps";
import { validFlightTimes } from "@/lib/flight-overlap";

export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};

/** Read only: the pilot's own flights that may be the flight being entered. */
export async function GET(request:Request){
  const{userId}=await requireUser(),query=new URL(request.url).searchParams,value=(name:string)=>query.get(name)??"";
  const id=value("id")||"0",flight={registration:value("registration").trim(),date:value("date"),offBlock:value("offBlock"),takeoff:value("takeoff"),landing:value("landing"),onBlock:value("onBlock")};
  if(!/^\d{1,15}$/.test(id)||!flight.registration||flight.registration.length>40||/\p{Cc}/u.test(flight.registration)||!validFlightTimes(flight))return NextResponse.json({error:"Invalid flight."},{status:400,headers});
  return NextResponse.json(await getFlightOverlaps(userId,{id:Number(id),...flight}),{headers});
}
