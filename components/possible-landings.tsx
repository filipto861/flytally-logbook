"use client";

import { POSSIBLE_LANDING_TEXT,type PossibleLanding } from "@/lib/gps-flight-detection";
import { utcParts } from "@/lib/track-time";

/** Landings FlyTally is not sure about. They count only after a Yes; nothing is preselected. */
export function PossibleLandings({namePrefix,events,answers,checking,totalEntered,onAnswer}:{namePrefix:string;events:PossibleLanding[];answers:Record<number,"yes"|"no">;/** The airfields are still being looked up. */checking:boolean;totalEntered:boolean;onAnswer:(index:number,answer:"yes"|"no")=>void}){
  if(!events.length)return null;
  if(checking)return <p className="value-origin-note" role="status"><span>Checking</span>Looking up the airfields near this track to count the landings.</p>;
  if(totalEntered)return <p className="value-origin-note"><span>Possible</span>The track shows {events.length} more possible {events.length===1?"landing":"landings"}. You entered the total yourself, so nothing is added to it.</p>;
  return <>{events.map((event,position)=>{
    const stamp=utcParts(event.time),name=`${namePrefix}possibleLanding_${event.index}`,helpId=`${name}-help`,answer=answers[event.index]??"";
    return <fieldset className="pilot-flying-question" aria-describedby={helpId} data-possible-landing={answer||"unanswered"} key={event.index}>
      <legend>Possible landing{events.length>1?` ${position+1}`:""}{stamp?` at ${stamp.time} UTC`:""}: did you land?</legend>
      <div className="pilot-flying-options">
        <label><input type="radio" name={name} value="yes" checked={answer==="yes"} onChange={()=>onAnswer(event.index,"yes")}/> Yes</label>
        <label><input type="radio" name={name} value="no" checked={answer==="no"} onChange={()=>onAnswer(event.index,"no")}/> No</label>
      </div>
      <small id={helpId}>{POSSIBLE_LANDING_TEXT[event.reason]} {answer==="yes"?"Counted in the landing total.":answer==="no"?"Not counted.":"Not counted until you answer."}</small>
    </fieldset>;
  })}</>;
}
