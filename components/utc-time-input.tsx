"use client";

import { useState } from "react";
import { completeUtcTime,finishedUtcTime,typedUtcTime } from "@/lib/utc-time-input";

/**
 * 24-hour UTC time. A native time field follows the locale of the device and then shows AM/PM,
 * and neither `lang` nor CSS changes that. It submits the same HH:MM (or empty) as the native field:
 * an incomplete time never reaches `onChange`, and the pattern stops the form from being submitted with it.
 */
export function UtcTimeInput({name,value,onChange}:{name:string;value:string;onChange:(value:string)=>void}){
  const[typed,setTyped]=useState("");
  // Show an unfinished text only until the value is changed from outside, for example by GPS. A stored
  // value that is not a valid time stays visible, so that saving cannot erase it unnoticed.
  const shown=completeUtcTime(typed)===value?typed:value;
  const change=(text:string)=>{setTyped(text);const next=completeUtcTime(text);if(next!==value)onChange(next)};
  return <input name={name} type="text" inputMode="numeric" autoComplete="off" placeholder="HH:MM" maxLength={5} pattern="([01][0-9]|2[0-3]):[0-5][0-9]" title="24-hour UTC time, for example 14:05" value={shown} onChange={event=>change(typedUtcTime(event.target.value))} onBlur={()=>change(finishedUtcTime(shown))}/>;
}
