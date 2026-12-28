"use client";

import { useState } from "react";
import type { ValidityMode } from "@/lib/credential-validity";

/** Validity of a licence, rating or document. Only the date that the chosen validity stores is asked for. */
export function ValidityFields({initialMode,validUntil="",recencyUntil="",withRecency=true}:{initialMode:ValidityMode;validUntil?:string;recencyUntil?:string;/** Documents have no recency. */withRecency?:boolean}){
  const[mode,setMode]=useState<ValidityMode>(initialMode);
  return <>
    <label>Validity<select name="validity_mode" value={mode} onChange={event=>setMode(event.target.value as ValidityMode)}><option value="unlimited">Unlimited</option><option value="date">Expiry date</option>{withRecency?<option value="recency">Recency</option>:null}</select></label>
    {mode==="date"?<label>Valid until<input type="date" name="valid_until" defaultValue={validUntil}/></label>:null}
    {mode==="recency"?<label>Recency until<input type="date" name="recency_until" defaultValue={recencyUntil}/></label>:null}
  </>;
}
