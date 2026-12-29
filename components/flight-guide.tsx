"use client";

import {createContext, useContext, useRef, useState} from "react";
import {NavIcon} from "@/components/nav-icon";

export const GuidedEntry = createContext(false);
const stages = ["Route","Aircraft & crew","Times & landings","Details","Review"] as const;

export function useFlightGuide(editing:boolean){
  const enabled=useContext(GuidedEntry)&&!editing;
  const [index,setIndex]=useState(0);
  const title=useRef<HTMLHeadingElement>(null);
  function go(to:number,focus=true){
    if(!enabled)return;
    setIndex(to);
    if(focus)requestAnimationFrame(()=>{
      title.current?.focus({preventScroll:true});
      title.current?.scrollIntoView({block:"start"});
    });
  }
  function reveal(control:HTMLElement){
    if(!enabled)return;
    const step=control.closest("[data-guide-step]")?.getAttribute("data-guide-step");
    if(step!==undefined&&step!==null)go(Number(step),false);
  }
  const header=enabled?<div className="ft-progress">
    <nav aria-label="Flight entry steps">{stages.map((label,i)=>
      <button key={label} type="button" onClick={()=>go(i)} aria-current={index===i?"step":undefined} data-past={i<index}>
        <span>{label}</span>
      </button>)}</nav>
    <div><h2 tabIndex={-1} ref={title}>{stages[index]}</h2><span>{index+1} of {stages.length}</span></div>
  </div>:null;
  const footer=enabled?<div className="ft-guide-actions">
    {index>0?<button type="button" className="secondary-button" onClick={()=>go(index-1)}>Back</button>:null}
    {index<4?<>{index<3?<button type="button" className="ft-text" onClick={()=>go(4)}>Review</button>:null}<button type="button" className="primary-button" onClick={()=>go(index+1)}>{index===3?"Review flight":"Continue"}</button></>:null}
  </div>:null;
  return {enabled,index,header,footer,reveal,go};
}
export function RecentRoutes({routes,departure,arrival,select}:{routes:[string,string][];departure:string;arrival:string;select:(from:string,to:string)=>void}){
  if(departure||arrival)return <button type="button" className="ft-text" onClick={()=>select(arrival,departure)}>Swap airports</button>;
  if(!routes.length)return null;
  return <section className="ft-recent"><h3>Recent routes</h3>{routes.map(([from,to])=>
    <button key={from+"-"+to} type="button" onClick={()=>select(from,to)}><NavIcon name="flights"/>{from} → {to}</button>)}</section>;
}
