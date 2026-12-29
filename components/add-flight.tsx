"use client";

import Link from "next/link";
import {useRef,useState,useEffect} from "react";
import {createPortal} from "react-dom";
import {NavIcon} from "@/components/nav-icon";

export function AddFlight({className="primary-link",compact=false}:{className?:string;compact?:boolean}){
  const chooser=useRef<HTMLDialogElement>(null)
  const [open,setOpen]=useState(false)
  useEffect(()=>{if(open)chooser.current?.showModal()},[open])
  return <>
    <button className={className} type="button" aria-haspopup="dialog" aria-label="Add flight" onClick={()=>setOpen(true)}>
      <NavIcon name="add"/><span>{compact?"Add":"Add flight"}</span>
    </button>
    {open&&createPortal(<dialog onClose={()=>setOpen(false)} ref={chooser} className="ft-sheet" aria-label="Add flight" onClick={e=>{if(e.target===e.currentTarget)chooser.current?.close()}}>
      <div>
        <header><h2>Add flight</h2><button type="button" aria-label="Close" onClick={()=>chooser.current?.close()}><NavIcon name="close"/></button></header>
        <Link href="/flights/new?mode=guided" onClick={()=>chooser.current?.close()}><NavIcon name="flights"/><span>Enter manually<small>Start with the date and route</small></span></Link>
        <Link href="/flights/new?mode=gps" onClick={()=>chooser.current?.close()}><NavIcon name="map"/><span>Import GPS track<small>GPX, KML or CSV</small></span></Link>
        <Link href="/flights/inbox" onClick={()=>chooser.current?.close()}><NavIcon name="flights"/><span>Import ADS-B flights<small>Flight inbox · Search by aircraft and date</small></span></Link>
        <Link href="/flights/new" onClick={()=>chooser.current?.close()}><NavIcon name="database"/><span>Full form<small>All fields on one page</small></span></Link>
      </div>
    </dialog>,document.body)}
  </>
}
