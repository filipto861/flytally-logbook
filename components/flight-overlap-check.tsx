"use client";

import { useEffect,useState } from "react";
import type { FlightOverlaps } from "@/lib/data/flight-overlaps";
import { hasFlightTime,validFlightTimes,type FlightTimes } from "@/lib/flight-overlap";
import { FlightOverlapWarning } from "@/components/flight-overlap-warning";

/** Looks for flights that may be the same one while the pilot enters the times. A failed lookup stays silent: it must never stand in the way of saving. */
export function FlightOverlapCheck({id=0,registration,date,offBlock,takeoff,landing,onBlock}:{[K in keyof FlightTimes]:string}&{id?:number;registration:string}){
  const flight={date,offBlock,takeoff,landing,onBlock},ready=Boolean(registration)&&hasFlightTime(flight)&&validFlightTimes(flight);
  const query=ready?new URLSearchParams({id:String(id),registration,...flight}).toString():"";
  const[result,setResult]=useState<FlightOverlaps&{query:string}>({query:"",overlapping:[],untimed:[]});
  useEffect(()=>{
    if(!query)return;
    const controller=new AbortController(),timer=window.setTimeout(async()=>{
      try{
        const response=await fetch(`/api/flights/overlaps?${query}`,{signal:controller.signal});
        if(response.ok)setResult({query,...await response.json() as FlightOverlaps});
      }catch{/* The saved flight shows the same warning. */}
    },400);
    return()=>{window.clearTimeout(timer);controller.abort()};
  },[query]);
  return <div aria-live="polite">{query&&result.query===query?<FlightOverlapWarning overlapping={result.overlapping} untimed={result.untimed} newTab/>:null}</div>;
}
