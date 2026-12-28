"use client";

import { useState } from "react";

type Pilot={id:string;name:string;instructor:boolean};

/** The pilot and role of an invitation. An instructor signature is offered only for a pilot who is connected as instructor; the server checks it again. */
export function CrewInviteFields({pilots,roles}:{pilots:Pilot[];roles:string[]}){
  const [pilotId,setPilotId]=useState(pilots[0]?.id??""),[role,setRole]=useState("");
  const pilot=pilots.find(item=>item.id===pilotId),withheld=roles.includes("INSTRUCTOR")&&!pilot?.instructor,offered=roles.filter(item=>item!=="INSTRUCTOR"||pilot?.instructor);
  return <>
    <label>Pilot<select name="participant_id" required value={pilotId} onChange={event=>setPilotId(event.target.value)}>{pilots.map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
    <label>Role<select name="participant_role" required value={offered.includes(role)?role:offered[0]??""} onChange={event=>setRole(event.target.value)}>{offered.map(item=><option key={item}>{item}</option>)}</select>{withheld?<small>INSTRUCTOR asks for a signature, so it is offered only for a pilot you have set as Instructor in Connections.</small>:null}</label>
  </>;
}
