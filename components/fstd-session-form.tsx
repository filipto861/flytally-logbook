"use client";

import { useActionState,type ReactNode } from "react";
import type { FstdActionState } from "@/app/(protected)/fstd/actions";

/** Shows why an FSTD session was not saved and keeps the entered values after an error. */
export function FstdSessionForm({action,className,submit,children}:{action:(state:FstdActionState,form:FormData)=>Promise<FstdActionState>;className:string;submit:ReactNode;children:ReactNode}){
  const[state,formAction]=useActionState(action,{});
  return <form action={formAction} className={className} onReset={event=>{if(state.error)event.preventDefault()}}>
    {children}
    {state.error?<p className="form-error wide" role="alert">{state.error}</p>:null}{state.success?<p className="form-success wide" role="status">{state.success}</p>:null}
    {submit}
  </form>;
}
