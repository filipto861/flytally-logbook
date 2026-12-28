"use client";

import { createContext,useContext,useEffect,useRef } from "react";

type Mode="gps"|"manual";
export type AddedAircraft={registration:string;mode:Mode;token:number}|null;

/** The aircraft just added from the flight entry dialog, for the form that was open at the time. */
export const AddedAircraftContext=createContext<{added:AddedAircraft;setGpsTrackLoaded:(loaded:boolean)=>void}>({added:null,setGpsTrackLoaded:()=>{}});

/** The GPS form has an aircraft field only once a track is loaded, so the notice must not promise a selection earlier. */
export function addedAircraftNotice(added:AddedAircraft,gpsTrackLoaded:boolean){
  if(!added)return"";
  return`${added.registration} added. It ${added.mode==="gps"&&!gpsTrackLoaded?"will be selected in the flight form once a track is loaded":"is selected in the flight form"}.`;
}

/** Selects the added aircraft once the refreshed list contains it. Runs once for each added aircraft. The GPS form also reports whether a track is loaded. */
export function useSelectAddedAircraft(mode:Mode,registrations:string[],select:(registration:string)=>void,gpsTrackLoaded=false){
  const{added,setGpsTrackLoaded}=useContext(AddedAircraftContext),handled=useRef(0);
  useEffect(()=>{if(mode==="gps")setGpsTrackLoaded(gpsTrackLoaded)},[mode,gpsTrackLoaded,setGpsTrackLoaded]);
  useEffect(()=>{
    if(!added||added.mode!==mode||handled.current===added.token||!registrations.includes(added.registration))return;
    handled.current=added.token;select(added.registration);
  },[added,mode,registrations,select]);
}
