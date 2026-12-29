"use client";

import { useEffect,useMemo,useRef,useState,type ReactNode } from "react";
import { GuidedEntry } from "@/components/flight-guide";
import { QuickAircraftForm } from "@/components/quick-aircraft-form";
import { addedAircraftNotice,AddedAircraftContext,type AddedAircraft } from "@/components/added-aircraft";
import { keptDrafts,useDraftUser } from "@/components/form-draft";
import { draftForm } from "@/lib/form-draft";
import { NavIcon } from "@/components/nav-icon";
import type { SaveableCalendarDefault } from "@/lib/data/user-calendar";

type Mode="gps"|"manual"|"guided";
type AircraftSaveResult={ok:boolean;message:string;registration?:string};
type AircraftAction=(form:FormData)=>Promise<AircraftSaveResult>;

export function FlightEntryWorkspace({gps,manual,aircraftAction,aircraftCount,calendarDefault,initialMode="manual"}:{gps:ReactNode;manual:ReactNode;aircraftAction:AircraftAction;aircraftCount:number;calendarDefault:SaveableCalendarDefault;initialMode?:Mode}){
  const[mode,setMode]=useState<Mode>(initialMode),[aircraftOpen,setAircraftOpen]=useState(false),[gpsTrackLoaded,setGpsTrackLoaded]=useState(false),[added,setAdded]=useState<AddedAircraft>(null);
  const aircraftNotice=addedAircraftNotice(added,gpsTrackLoaded),addedAircraft=useMemo(()=>({added,setGpsTrackLoaded}),[added]);
  // Show the way of adding a flight that has an entry which was not saved.
  const userId=useDraftUser();
  useEffect(()=>setMode(initialMode),[initialMode]);
  useEffect(()=>{const newest=keptDrafts(userId).map(draftForm).find(form=>form==="flight-new"||form==="gps-import");if(newest&&initialMode==="manual")setMode(newest==="gps-import"?"gps":"manual")},[userId,initialMode]);
  const closeButton=useRef<HTMLButtonElement>(null),dialog=useRef<HTMLElement>(null),opener=useRef<HTMLButtonElement|null>(null);
  const openAircraft=(button:HTMLButtonElement)=>{opener.current=button;setAircraftOpen(true)};
  const closeAircraft=()=>{setAircraftOpen(false);requestAnimationFrame(()=>opener.current?.focus())};
  useEffect(()=>{
    if(!aircraftOpen)return;
    const onKey=(event:KeyboardEvent)=>{
      if(event.key==="Escape"){event.preventDefault();closeAircraft();return}
      if(event.key!=="Tab"||!dialog.current)return;
      const controls=[...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')].filter(node=>!node.hasAttribute("hidden")&&node.getAttribute("aria-hidden")!=="true");
      if(!controls.length){event.preventDefault();closeButton.current?.focus();return}
      const first=controls[0],last=controls.at(-1)!;
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
    };
    document.addEventListener("keydown",onKey);closeButton.current?.focus();
    return()=>document.removeEventListener("keydown",onKey);
  },[aircraftOpen]);
  const aircraftSaved=(registration:string)=>{setAircraftOpen(false);setAdded(current=>({registration,mode:mode==="gps"?"gps":"manual",token:(current?.token??0)+1}));requestAnimationFrame(()=>opener.current?.focus())};
  return <AddedAircraftContext.Provider value={addedAircraft}><div className="flight-entry-workspace" data-entry-mode={mode}>
    <section className="entry-choice" aria-label="Choose how to add a flight">
      <button type="button" className={mode==="guided"?"active":""} aria-pressed={mode==="guided"} onClick={()=>setMode("guided")}><strong>Guided</strong></button>
      <button type="button" className={mode==="manual"?"active":""} aria-pressed={mode==="manual"} onClick={()=>setMode("manual")}><strong>Manual entry</strong><small>Full form</small></button>
      <button type="button" className={mode==="gps"?"active":""} aria-pressed={mode==="gps"} onClick={()=>setMode("gps")}><strong>Import GPS track</strong><small>KML, GPX or CSV</small></button>
    </section>
    {!aircraftCount?<section className="first-aircraft-callout" aria-labelledby="first-aircraft-heading"><div><span aria-hidden="true"><NavIcon name="flights"/></span><div><strong id="first-aircraft-heading">Start by adding the aircraft you fly</strong><p>FlyTally will remember its logbook, class and defaults so future flights need fewer choices.</p></div></div><button type="button" className="primary-button" aria-haspopup="dialog" aria-expanded={aircraftOpen} aria-controls="quick-aircraft-dialog" onClick={event=>openAircraft(event.currentTarget)}>Add first aircraft</button></section>:null}
    {aircraftNotice?<p className="aircraft-added-notice" role="status">{aircraftNotice}</p>:null}
    <section className="panel entry-mode-panel" aria-live="polite">
      <header>{mode==="gps"?<div><p className="eyebrow">GPS IMPORT</p><h2>Review a GPS track</h2><p className="muted">Upload the track first. You will review every detected flight before anything is saved.</p></div>:mode==="manual"?<div><h2>Flight details</h2></div>:null}{aircraftCount?<button type="button" className="entry-aircraft-context-action" aria-haspopup="dialog" aria-expanded={aircraftOpen} aria-controls="quick-aircraft-dialog" onClick={event=>openAircraft(event.currentTarget)}><NavIcon name="add"/> Add aircraft</button>:null}</header>
      <div hidden={mode!=="gps"}>{gps}</div>
      <div hidden={mode==="gps"}><GuidedEntry.Provider value={mode==="guided"}>{manual}</GuidedEntry.Provider></div>
    </section>
    {aircraftOpen?<div className="modal-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget)closeAircraft()}}><section ref={dialog} id="quick-aircraft-dialog" className="modal-card" role="dialog" aria-modal="true" aria-labelledby="aircraft-dialog-title"><header><div><p className="eyebrow">AIRCRAFT</p><h2 id="aircraft-dialog-title">Add aircraft</h2><p className="muted">Registration, logbook, model and class are enough to start. Everything else is optional.</p></div><button ref={closeButton} type="button" className="modal-close" aria-label="Close" onClick={closeAircraft}><NavIcon name="close"/></button></header><QuickAircraftForm action={aircraftAction} calendarDefault={calendarDefault} onSaved={aircraftSaved}/></section></div>:null}
  </div></AddedAircraftContext.Provider>;
}
