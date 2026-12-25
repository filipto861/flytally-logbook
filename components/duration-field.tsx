"use client";

import { useId,useState,type ReactNode } from "react";
import { DURATION_INPUT_PROPS,parseDurationInput } from "@/lib/duration-input";

/** H:MM input that says what is wrong as soon as the pilot leaves the field. The server applies the same rule. */
export function DurationField({label,name,value,placeholder="0:00",onChange,children}:{label:string;name:string;value:string;placeholder?:string;onChange:(value:string)=>void;children:ReactNode}){
  const[checked,setChecked]=useState(false),noteId=useId(),error=checked?parseDurationInput(value,label).error:undefined;
  return <div>
    <label>{label}<input {...DURATION_INPUT_PROPS} name={name} placeholder={placeholder} value={value} aria-invalid={Boolean(error)||undefined} aria-describedby={noteId} onChange={event=>onChange(event.target.value)} onBlur={()=>setChecked(true)} onInvalid={()=>setChecked(true)}/></label>
    {error?<small key="error" id={noteId} role="alert" className="field-note field-message-error">{error}</small>:<small key="hint" id={noteId} className="field-note">{children}</small>}
  </div>;
}
