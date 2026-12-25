"use client";

import { useEffect,useState } from "react";
import { flightInterval,type FlightTimes,type OverlapFlight } from "@/lib/flight-overlap";
import { FlightOverlapWarning } from "@/components/flight-overlap-warning";

/** Looks up overlapping flights while the pilot enters the times. A failed lookup stays silent: it must never stand in the way of saving. */
export function FlightOverlapCheck({id=0,registration,date,offBlock,takeoff,landing,onBlock}:{[K in keyof FlightTimes]:string}&{id?:number;registration:string}){
  const complete=Boolean(registration)&&flightInterval({date,offBlock,takeoff,landing,onBlock})!==null;
  const query=complete?new URLSearchParams({id:String(id),registration,date,offBlock,takeoff,landing,onBlock}).toString():"";
  const[result,setResult]=useState<{query:string;flights:OverlapFlight[]}>({query:"",flights:[]});
  useEffect(()=>{
    if(!query)return;
    const controller=new AbortController(),timer=window.setTimeout(async()=>{
      try{
        const response=await fetch(`/api/flights/overlaps?${query}`,{signal:controller.signal});
        if(response.ok)setResult({query,flights:(await response.json() as {flights:OverlapFlight[]}).flights});
      }catch{/* The saved flight shows the same warning. */}
    },400);
    return()=>{window.clearTimeout(timer);controller.abort()};
  },[query]);
  return <div aria-live="polite">{query&&result.query===query?<FlightOverlapWarning flights={result.flights} newTab/>:null}</div>;
}
