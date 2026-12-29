"use client";

import { useActionState,useState } from "react";
import { searchFlights } from "./actions";
import styles from "./inbox.module.css";

type Props={aircraft:{registration:string;type:string}[];today:string;earliest:string;registration?:string;day?:string};
export function Search({aircraft,today,earliest,registration="",day}:Props){
  const [message,action,pending]=useActionState(searchFlights,"");
  const known=aircraft.some(a=>a.registration===registration);
  const [other,setOther]=useState(!aircraft.length||Boolean(registration&&!known));
  const [fleet,setFleet]=useState(known?registration:aircraft.length===1?aircraft[0].registration:"");
  const [manual,setManual]=useState(known?"":registration);
  const [date,setDate]=useState(day??today);
  const [hex,setHex]=useState("");
  return <form action={action} aria-busy={pending} className={styles.search}>
    <input type="hidden" name="mode" value={other?"other":"fleet"}/>
    <div className={styles.tabs} role="group" aria-label="Aircraft source">
      <button type="button" aria-pressed={!other} disabled={!aircraft.length||pending} onClick={()=>{setOther(false);setHex("")}}>My fleet</button>
      <button type="button" aria-pressed={other} disabled={pending} onClick={()=>{setOther(true);setHex("")}}>Other aircraft</button>
    </div>
    {other?<label>Registration<input name="registration" placeholder="OK-ABC" autoComplete="off" autoCapitalize="characters" maxLength={18} required value={manual} onChange={e=>{setManual(e.target.value.toUpperCase());setHex("")}}/></label>:
      <label>Aircraft<select name="registration" required value={fleet} onChange={e=>{setFleet(e.target.value);setHex("")}}>
        <option value="" disabled>Choose aircraft</option>
        {aircraft.map(a=><option key={a.registration} value={a.registration}>{a.registration}{a.type?" · "+a.type:""}</option>)}
      </select></label>}
    <label>Date in UTC<input type="date" name="day" required value={date} onChange={e=>setDate(e.target.value)} min={earliest} max={today}/></label>
    <label>ICAO address (optional)<input name="hex" value={hex} onChange={e=>setHex(e.target.value)} placeholder="Auto-detect" autoComplete="off" maxLength={6} pattern="[0-9a-fA-F]{6}" title="Optional six hexadecimal digits from the transponder"/></label>
    <button className="primary-button" disabled={pending}>{pending?"Searching…":"Find flights"}</button>
    {other?<small>Search without adding the aircraft to your fleet.</small>:<label className={styles.watch}><input type="checkbox" name="watch" value="yes"/> Check this aircraft daily</label>}
    {message?<p className={styles.message} role="status">{message}</p>:null}
  </form>;
}
