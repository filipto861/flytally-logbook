"use client";

import {useState,type KeyboardEvent,type PointerEvent} from "react";
import type {DashboardPaceView,PaceCategory} from "@/lib/dashboard-pace";

const categories=[["total","All flights"],["ull","ULL"],["easa","EASA"]] as const;
const monthLabel=(key:string)=>new Intl.DateTimeFormat("en",{month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(key+"-01T00:00:00Z"));

function Hours({minutes}:{minutes:number}){
  return <>{Math.floor(minutes/60)}<small>h</small> {minutes%60}<small>m</small></>;
}

export function DashboardPace({pace,allTime,safetyMinutes,safetyFlights}:{
  pace:DashboardPaceView;allTime:Record<PaceCategory,number>;safetyMinutes:number;safetyFlights:number;
}){
  const [range,setRange]=useState("total-12");
  const [selected,setSelected]=useState<number|null>(null);
  const category=categories.find(([key])=>range.startsWith(key+"-"))?.[0]??"total";
  const length=Number(range.split("-")[1]);
  const months=pace.months.slice(-length);
  const available=pace.status==="available"&&months.length>0;
  const minutes=months.reduce((sum,m)=>sum+m[category],0);
  const maxHours=Math.max(2,Math.ceil(Math.max(0,...months.map(m=>m[category]))/120)*2);
  const active=selected??months.length-1;
  const point=months[active];
  const value=point?`${monthLabel(point.month)} · ${Math.floor(point[category]/60)}h ${point[category]%60}m${point.month===pace.currentMonth?" to date":""}`:"";
  const readPoint=(event:PointerEvent<HTMLDivElement>)=>{
    const rect=event.currentTarget.getBoundingClientRect();
    const relative=(event.clientX-rect.left)/rect.width;
    if(rect.width>0)setSelected(Math.min(months.length-1,Math.max(0,Math.floor(relative*months.length))));
  };
  const keys=(event:KeyboardEvent<HTMLDivElement>)=>{
    const next=event.key==="Home"?0:event.key==="End"?months.length-1:event.key==="ArrowLeft"?active-1:event.key==="ArrowRight"?active+1:null;
    if(next===null)return;
    event.preventDefault();
    setSelected(Math.max(0,Math.min(months.length-1,next)));
  };
  return <section className="ft-activity" aria-label="Flight time">
    <div className="ov-heading"><h2>Flight time</h2>
      {available&&<label className="ov-range">
        <span aria-hidden="true">{category!=="total"?category.toUpperCase()+" · ":""}Last {length} months</span>
        <select aria-label="Chart period and logbook" value={range} onChange={event=>{setSelected(null);setRange(event.target.value)}}>
          {categories.map(([key,label])=><optgroup key={key} label={label}>
            {[12,24].map(size=><option key={size} value={key+"-"+size}>{label} · Last {size} months</option>)}
          </optgroup>)}
        </select>
      </label>}
    </div>
    <div className="ov-hours">
      <strong><Hours minutes={available?minutes:allTime.total}/></strong>
      <span>All time{available&&<b><Hours minutes={allTime[category]}/></b>}</span>
    </div>
    {category==="total"&&safetyFlights>0&&<small className="ov-safety">All time includes <Hours minutes={safetyMinutes}/> as safety pilot · Overview only</small>}
    {available?<div className="ov-chart">
      <div className="ov-scale" aria-hidden="true">{[maxHours,maxHours/2,0].map(h=><span key={h}>{h}h</span>)}</div>
      <div className="ov-bars" role="slider" tabIndex={0} aria-label="Monthly flying time" aria-valuemin={0} aria-valuemax={months.length-1}
        aria-valuenow={active} aria-valuetext={value} onKeyDown={keys} onFocus={()=>setSelected(active)} onBlur={()=>setSelected(null)}
        onPointerDown={event=>{event.currentTarget.setPointerCapture(event.pointerId);readPoint(event)}}
        onPointerMove={event=>{if(event.pointerType==="mouse"||event.buttons)readPoint(event)}}
        onPointerLeave={event=>{if(event.pointerType==="mouse")setSelected(null)}}>
        {months.map((month,i)=><span key={month.month} data-active={active===i} aria-hidden="true">
          <i style={{height:month[category]===0?0:Math.max(2,100*month[category]/(maxHours*60))+"%"}}/>
          <small>{i%(length/12)===0?monthLabel(month.month).slice(0,3):""}</small>
        </span>)}
        {selected!==null&&<output aria-hidden="true" style={{left:`clamp(min(50%, 96px), ${100*(active+.5)/months.length}%, max(50%, 100% - 96px))`}}>{value}</output>}
      </div>
    </div>:<p className="muted">{pace.status==="empty"?"No flights in the last 24 months.":pace.reason??"Monthly flying pace unavailable."}</p>}
  </section>;
}
