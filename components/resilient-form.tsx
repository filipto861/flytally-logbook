"use client";

import { Fragment,useEffect,useRef,useState,type ReactNode,type SyntheticEvent } from "react";
import Link from "next/link";
import { StaleReload,useFormDraft } from "@/components/form-draft";
import type { FormResult } from "@/lib/form-result";

/**
 * A form for one server action that never loses what was typed. A refused, failed or interrupted save
 * leaves the fields as they are, an entry that was not saved is offered again later, and an edit is sent
 * with the version of the record it started from.
 */
export function ResilientForm({action,draft,version="",versionName="rowVersion",className,children}:{action:(form:FormData)=>Promise<FormResult>;/** Identifies the form and its record, for example "licence:12". */draft:string;version?:string;versionName?:string;className?:string;children:ReactNode}){
  // The form keeps the version it was opened with, even when the page around it is refreshed.
  const[held,setHeld]=useState(version),[generation,setGeneration]=useState(0),[result,setResult]=useState<FormResult>({}),saved=useRef(false),errorRef=useRef<HTMLParagraphElement>(null);
  const{formRef,notice,send,changed,reload}=useFormDraft({form:draft,version:held});
  useEffect(()=>{if(version!==held&&!changed()){setHeld(version);setGeneration(value=>value+1)}},[version,held,changed]);
  useEffect(()=>{if(result.error)errorRef.current?.focus()},[result]);
  const submit=async(form:FormData)=>{
    setResult({});saved.current=false;
    const answer=await send(()=>action(form));
    setResult(answer??{});
    if(answer?.error)return;
    // What was typed while the save was running stays, and the new version belongs to it.
    if(answer&&"version" in answer&&answer.version)setHeld(answer.version);
    saved.current=!changed();
    if(saved.current)setGeneration(value=>value+1);
  };
  const revealInvalid=(event:SyntheticEvent)=>{const section=(event.target as HTMLElement).closest("details");if(section)section.open=true};
  return <form ref={formRef} action={submit} className={className} onInvalidCapture={revealInvalid} onReset={event=>{if(!saved.current)event.preventDefault()}}>
    {notice}
    {version?<input type="hidden" name={versionName} value={held}/>:null}
    <Fragment key={generation}>{children}</Fragment>
    {result.error?<p ref={errorRef} className="form-error wide" role="alert" tabIndex={-1}>{result.error}</p>:null}
    <StaleReload stale={result.stale} reload={reload}/>
    {result.success?<p className="form-success wide" role="status">{result.success}</p>:null}
    {result.link?<Link className="secondary-link" href={result.link.href}>{result.link.label}</Link>:null}
  </form>;
}
