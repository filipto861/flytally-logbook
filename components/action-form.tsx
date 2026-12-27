"use client";

import { useEffect,useRef,useState,type ReactNode } from "react";
import { unstable_rethrow } from "next/navigation";
import { StaleReload } from "@/components/form-draft";
import type { FormResult } from "@/lib/form-result";

/** A form with nothing typed in it, for example "Certify", that shows why the action was refused. */
export function ActionForm({action,className,children}:{action:(form:FormData)=>Promise<FormResult>;className?:string;children:ReactNode}){
  const[result,setResult]=useState<FormResult>({}),errorRef=useRef<HTMLParagraphElement>(null);
  useEffect(()=>{if(result.error)errorRef.current?.focus()},[result]);
  const submit=async(form:FormData)=>{
    setResult({});
    try{setResult(await action(form)??{})}
    catch(error){unstable_rethrow(error);setResult({error:"There is no confirmation that this was done. Reload the page and check the record before you try again.",stale:true})}
  };
  return <form action={submit} className={className}>
    {children}
    {result.error?<p ref={errorRef} className="form-error" role="alert" tabIndex={-1}>{result.error}</p>:null}
    <StaleReload stale={result.stale} reload={()=>window.location.reload()} label="Reload the record"/>
  </form>;
}
