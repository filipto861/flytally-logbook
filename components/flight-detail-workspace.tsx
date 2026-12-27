"use client";

import { createContext,useContext,useEffect,useState,type Dispatch,type KeyboardEvent,type ReactNode,type SetStateAction } from "react";
import Link from "next/link";
import { keptDrafts,useDraftUser } from "@/components/form-draft";
import { DISCARD_UNSAVED } from "@/components/use-unsaved-form-guard";
import type { StoredDraft } from "@/lib/form-draft";
import { FlightWorkflowProgress,type FlightWorkflowState } from "@/components/flight-workflow-progress";

type Tab = "overview" | "gps" | "logbook";
type CompletionState="draft-saved"|"certified"|"certification-blocked"|"certification-deferred"|null;
type FlightEditState={unsaved:boolean;submitting:boolean;setUnsaved:Dispatch<SetStateAction<boolean>>;setSubmitting:Dispatch<SetStateAction<boolean>>};
const FlightEditContext=createContext<FlightEditState|null>(null);
export const useFlightEditState=()=>useContext(FlightEditContext);
const TABS:Tab[]=["overview","gps","logbook"];

export type CertificationBlocker={code:string;field:string;message:string};
// Compliance issues name the stored column; these are the controls in the flight form that change it.
const BLOCKER_CONTROL:Record<string,string>={
  aircraft:"registration",off_block:"offBlock",on_block:"onBlock",engine_type:"engineType",operation_type:"operationType",
  night_minutes:"nightTime",ifr_minutes:"ifrTime",landings_day:"landingsDay",launch_method:"launchMethod",
  balloon_class:"balloonClass",balloon_group:"balloonGroup",balloon_operation:"balloonOperation",
  movement_evidence_recorded:"movementEvidenceRecorded",verification_name:"verificationName",verification_reference:"verificationReference",
};
function focusBlockedField(field:string){
  const form=document.querySelector<HTMLFormElement>("#flight-panel-logbook form.flight-form");
  const control=form?.querySelector<HTMLElement>(`[name="${BLOCKER_CONTROL[field]??field}"]:not([type="hidden"])`);
  for(let section=control?.closest("details")??null;section;section=section.parentElement?.closest("details")??null)section.open=true;
  if(control)requestAnimationFrame(()=>control.focus());else form?.scrollIntoView({block:"start"});
}
function CertificationBlockers({blockers}:{blockers:CertificationBlocker[]}){
  return <ul className="certification-blockers" aria-label="Issues to fix before certification">{blockers.map(item=><li key={`${item.code}:${item.message}`}><button type="button" onClick={()=>focusBlockedField(item.field)}>{item.message}</button></li>)}</ul>;
}

export function FlightDetailWorkspace({
  flightId,
  overview,
  gps,
  logbook,
  gpsCount=0,
  initialTab="overview",
  workflow,
  completion=null,
  completionMessage="",
  blockers=[],
}:{
  flightId:number;
  overview:ReactNode;
  gps:ReactNode;
  logbook:ReactNode;
  gpsCount?:number;
  initialTab?:Tab;
  workflow:FlightWorkflowState;
  completion?:CompletionState;
  completionMessage?:string;
  blockers?:CertificationBlocker[];
}){
  const[tab,setTab]=useState<Tab>(completion==="draft-saved"||completion==="certification-blocked"||completion==="certification-deferred"?"logbook":initialTab);
  const[unsaved,setUnsaved]=useState(false),[submitting,setSubmitting]=useState(false);
  useEffect(()=>{
    if(!completion)return;
    const params=new URLSearchParams(window.location.search);
    params.delete("saved");
    params.delete("certify");
    params.delete("certified");
    const query=params.toString();
    window.history.replaceState(window.history.state,"",window.location.pathname+(query?`?${query}`:""));
  },[completion]);

  // An entry that was not saved is offered in the form, so show the form. A protected flight has none.
  const userId=useDraftUser(),[waiting,setWaiting]=useState<StoredDraft[]>([]);
  useEffect(()=>{
    const kept=keptDrafts(userId,`flight:${flightId}`);
    if(workflow.locked)setWaiting(kept);else{setWaiting([]);if(kept.length)setTab("logbook")}
  },[userId,flightId,workflow.locked]);
  const discardWaiting=()=>{for(const draft of waiting)localStorage.removeItem(draft.key);setWaiting([])};

  const selectTab=(value:Tab):boolean=>{
    if(value===tab)return true;
    if(submitting)return false;
    if(unsaved&&!window.confirm("You have unsaved flight changes. Switch tabs and discard them?"))return false;
    if(unsaved){setUnsaved(false);window.dispatchEvent(new Event(DISCARD_UNSAVED))}
    setTab(value);
    return true;
  };
  const onTabKeyDown=(event:KeyboardEvent<HTMLButtonElement>,value:Tab)=>{
    const current=TABS.indexOf(value);let next=current;
    if(event.key==="ArrowRight")next=(current+1)%TABS.length;
    else if(event.key==="ArrowLeft")next=(current-1+TABS.length)%TABS.length;
    else if(event.key==="Home")next=0;
    else if(event.key==="End")next=TABS.length-1;
    else return;
    event.preventDefault();const nextTab=TABS[next];if(selectTab(nextTab))document.getElementById(`flight-tab-${nextTab}`)?.focus();
  };

  const item=(value:Tab,label:string,badge?:number)=><button type="button" role="tab" id={`flight-tab-${value}`} aria-controls={`flight-panel-${value}`} className={tab===value?"active":""} aria-selected={tab===value} tabIndex={tab===value?0:-1} onClick={()=>selectTab(value)} onKeyDown={event=>onTabKeyDown(event,value)}><span>{label}</span>{badge!==undefined?<b>{badge}</b>:null}</button>;

  const banner=completion==="certified"
    ?{title:"Flight saved and certified.",detail:"The persisted record passed certification checks and is now locked."}
    :completion==="certification-blocked"
      ?{title:"Flight saved as draft — not certified.",detail:completionMessage||"Resolve the certification issue below, then certify the saved draft."}
      :completion==="certification-deferred"
        ?{title:"Flight saved as draft — certification deferred.",detail:completionMessage||"The draft was preserved safely. Review it before trying certification again."}
        :completion==="draft-saved"
          ?{title:"Flight saved as draft.",detail:"The record is still editable and has not been certified."}
          :null;

  const notCertified=completion==="certification-blocked"||completion==="certification-deferred",listBlockers=tab==="logbook"&&!workflow.locked&&blockers.length>0;

  return <FlightEditContext.Provider value={{unsaved,submitting,setUnsaved,setSubmitting}}><section className="flight-detail-workspace" aria-busy={submitting||undefined}>
    {banner?<div className={`flight-post-save completion-${completion}`}><div role={notCertified?"alert":"status"}><strong>{banner.title}</strong><span>{banner.detail}</span>{notCertified&&listBlockers?<CertificationBlockers blockers={blockers}/>:null}</div><Link className="secondary-link" href="/flights/new?added=1">Add another flight</Link></div>:null}
    {waiting.length?<section className="entry-section" role="status"><p><strong>You have unsaved changes to this flight on this device.</strong></p><p className="muted">{workflow.certified?"The flight is certified. Open a correction to restore them.":"The flight is locked. Unlock it to restore them."}</p><div className="field-actions"><button type="button" className="secondary-button" onClick={discardWaiting}>Discard</button></div></section>:null}
    <FlightWorkflowProgress state={workflow} activeTab={tab} onSelectTab={selectTab}/>
    <div className="detail-tabs" role="tablist" aria-label="Flight detail sections">{item("overview","Overview")}{item("gps","GPS track",gpsCount)}{item("logbook","Logbook data")}</div>
    {listBlockers&&!notCertified?<section className="certification-issues"><strong>{blockers.length===1?"1 issue must be fixed before certification":`${blockers.length} issues must be fixed before certification`}</strong><CertificationBlockers blockers={blockers}/></section>:null}
    <div className="detail-tab-content" role="tabpanel" id={`flight-panel-${tab}`} aria-labelledby={`flight-tab-${tab}`}>{tab==="overview"?overview:tab==="gps"?gps:logbook}</div>
  </section></FlightEditContext.Provider>;
}
