"use client";

import { createContext,useContext,useEffect,useRef } from "react";

export type AddedAircraft={registration:string;mode:"gps"|"manual";token:number}|null;

/** The aircraft just added from the flight entry dialog, for the form that was open at the time. */
export const AddedAircraftContext=createContext<AddedAircraft>(null);

/** Selects the added aircraft once the refreshed list contains it. Runs once for each added aircraft. */
export function useSelectAddedAircraft(mode:"gps"|"manual",registrations:string[],select:(registration:string)=>void){
  const added=useContext(AddedAircraftContext),handled=useRef(0);
  useEffect(()=>{
    if(!added||added.mode!==mode||handled.current===added.token||!registrations.includes(added.registration))return;
    handled.current=added.token;select(added.registration);
  },[added,mode,registrations,select]);
}
