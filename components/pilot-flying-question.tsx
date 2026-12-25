"use client";

import { useId } from "react";

/** The pilot must choose; nothing is preselected and an unanswered question submits no value. */
export function PilotFlyingQuestion({name,value,onChange,children}:{name:string;value:""|"yes"|"no";onChange:(value:"yes"|"no")=>void;children?:React.ReactNode}){
  const helpId=useId();
  return <fieldset className="pilot-flying-question" aria-describedby={helpId} data-pilot-flying={value||"unanswered"}>
    <legend>Were you the pilot flying (PF)?</legend>
    <div className="pilot-flying-options">
      <label><input type="radio" name={name} value="yes" checked={value==="yes"} onChange={()=>onChange("yes")}/> Yes</label>
      <label><input type="radio" name={name} value="no" checked={value==="no"} onChange={()=>onChange("no")}/> No</label>
    </div>
    <small id={helpId}>{value===""?"Required to certify. Choose Yes if you flew the recorded take-offs, approaches and landings yourself. You can save a draft without an answer. A saved No has to be chosen again when you certify.":value==="yes"?"The recorded take-offs, approaches and landings are stored as your own PF movements.":"No PF take-offs, approaches or landings are stored for this flight."}</small>
    {children}
  </fieldset>;
}
