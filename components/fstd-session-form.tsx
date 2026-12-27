"use client";

import type { ReactNode } from "react";
import type { FstdActionState } from "@/app/(protected)/fstd/actions";
import { ResilientForm } from "@/components/resilient-form";

/** Shows why an FSTD session was not saved and keeps the entered values until they are saved. */
export function FstdSessionForm({action,draft,version,className,submit,children}:{action:(state:FstdActionState,form:FormData)=>Promise<FstdActionState>;draft:string;version?:string;className:string;submit:ReactNode;children:ReactNode}){
  return <ResilientForm action={form=>action({},form)} draft={draft} version={version} className={className}>
    {children}
    {submit}
  </ResilientForm>;
}
