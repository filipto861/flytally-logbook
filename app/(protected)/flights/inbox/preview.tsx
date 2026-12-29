"use client";

import { useState } from "react";
import type { Section } from "@/lib/online/store";
import styles from "./inbox.module.css";

const clock=(ms:number)=>new Date(ms).toISOString().slice(11,16);
const altitude=(feet:number|null)=>feet===null?"No altitude":feet.toLocaleString("en")+" ft";

export function FlightPreview({part}:{part:Section}){
  const {samples,peak,nearStart,nearEnd}=part.preview;
  const [selected,select]=useState<number|null>(null);
  const first=samples[0],last=samples.at(-1)!;
  const current=selected===null?null:samples[selected];
  const floor=Math.min(0,...samples.map(p=>p[3]??0));
  const ceiling=Math.max(peak??0,floor+100);
  const x=(t:number)=>6+288*t/Math.max(1,last[0]);
  const y=(ft:number)=>94-84*(ft-floor)/(ceiling-floor);
  const route=samples.map(([,a,b,,gap],i)=>(!i||gap?"M":"L")+a+" "+b).join(" ");
  const profile=samples.map(([t,,,ft,gap],i)=>ft===null?"":(!i||gap||samples[i-1][3]===null?"M":"L")+x(t)+" "+y(ft)).join(" ");
  const label=nearStart||nearEnd?"Near "+(nearStart||"…")+" → "+(nearEnd||"…"):"Route · N ↑";
  return <div className={styles.charts}>
    <div>
      <strong>{label}</strong>
      <svg viewBox="0 0 208 124" role="img" aria-label="Route, north up. Green start and orange end.">
        <path d={route} fill="none" stroke="var(--ft-blue)" strokeWidth="2" strokeLinejoin="round"/>
        <circle cx={first[1]} cy={first[2]} r="6" fill="var(--ft-green)"/>
        <circle cx={last[1]} cy={last[2]} r="3.5" fill="var(--ft-amber)" stroke="var(--ft-base)"/>
        {current?<circle cx={current[1]} cy={current[2]} r="5" fill="var(--ft-ink)" stroke="var(--ft-base)" strokeWidth="2"/>:null}
      </svg>
    </div>
    <div>
      <strong>{current?clock(part.start+current[0]*1000)+" UTC · "+altitude(current[3]):peak===null?"Altitude unavailable":"Peak "+altitude(peak)}</strong>
      <svg viewBox="0 0 300 124" role="img" aria-label="Altitude profile over time in feet"
        onPointerLeave={()=>select(null)} onPointerMove={event=>{
          const rect=event.currentTarget.getBoundingClientRect();
          const at=150+(event.clientX-rect.left-rect.width/2)/Math.min(rect.width/300,rect.height/124);
          select(samples.reduce((best,p,i)=>Math.abs(x(p[0])-at)<Math.abs(x(samples[best][0])-at)?i:best,0));
        }}>
        <path d="M6 10H294 M6 52H294 M6 94H294" stroke="var(--ft-rule)" strokeDasharray="4 3"/>
        <path d={profile} fill="none" stroke="var(--ft-blue)" strokeWidth="2" strokeLinejoin="round"/>
        <g fill="var(--ft-muted)" fontSize="12"><text x="6" y="115">{clock(part.start)}</text><text x="294" y="115" textAnchor="end">{clock(part.end)}</text></g>
        {current?<path d={`M${x(current[0])} 5V98`} stroke="var(--ft-ink)"/>:null}
        {current&&current[3]!==null?<circle cx={x(current[0])} cy={y(current[3])} r="4" fill="var(--ft-ink)"/>:null}
      </svg>
    </div>
  </div>;
}
