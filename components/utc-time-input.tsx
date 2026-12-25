"use client";

import { useId,useState,type KeyboardEvent,type ReactNode } from "react";
import { completeUtcTime,finishedUtcTime,typedUtcTime,utcTimeError } from "@/lib/utc-time-input";

/**
 * 24-hour UTC time, typed on the numeric keypad. A native time field follows the locale of the device
 * and then shows AM/PM, and neither `lang` nor CSS changes that. It submits the same HH:MM (or empty)
 * as the native field: an incomplete time never reaches `onChange`, and the pattern stops the form from
 * being submitted with it. `utcHint` adds the unit to the label where no heading shows it.
 */
export function UtcTimeInput({label,name,value,onChange,utcHint=false,describedBy,children}:{label:string;name:string;value:string;onChange:(value:string)=>void;utcHint?:boolean;describedBy?:string;children?:ReactNode}){
  const[typed,setTyped]=useState(""),[checked,setChecked]=useState(false),errorId=useId();
  // Show an unfinished text only until the value is changed from outside, for example by GPS. A stored
  // value that is not a valid time stays visible, so that saving cannot erase it unnoticed.
  const shown=completeUtcTime(typed)===value?typed:value,error=checked?utcTimeError(shown,label):undefined;
  const change=(text:string)=>{setTyped(text);const next=completeUtcTime(text);if(next!==value)onChange(next)};
  const finish=()=>{const text=finishedUtcTime(shown);if(text!==shown)change(text);setChecked(true)};
  // Enter submits the form without leaving the field.
  const onKeyDown=(event:KeyboardEvent)=>{if(event.key==="Enter")finish()};
  return <div>
    <label>{utcHint?<span>{label} <span className="field-hint">UTC</span></span>:label}<input name={name} type="text" inputMode="numeric" autoComplete="off" placeholder="HH:MM" maxLength={5} pattern="([01][0-9]|2[0-3]):[0-5][0-9]" title="24-hour UTC time, for example 09:30" value={shown} aria-invalid={Boolean(error)||undefined} aria-describedby={[error?errorId:"",describedBy||""].filter(Boolean).join(" ")||undefined} onChange={event=>{setChecked(false);change(typedUtcTime(event.target.value))}} onKeyDown={onKeyDown} onBlur={finish} onInvalid={()=>setChecked(true)}/>{children}</label>
    {error?<small id={errorId} role="alert" className="field-note field-message-error">{error}</small>:null}
  </div>;
}
