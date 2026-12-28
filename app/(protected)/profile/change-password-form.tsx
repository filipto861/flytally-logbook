"use client";

import { useActionState,useState } from "react";
import { PendingActionButton } from "@/components/pending-action-button";
import { changePassword,type ChangePasswordState } from "./actions";

const EMPTY={current:"",next:"",confirm:""};

export function ChangePasswordForm(){
  // Controlled fields: React resets a form after its action, but after an error the entries must stay.
  const[values,setValues]=useState(EMPTY);
  const[state,action]=useActionState(async(previous:ChangePasswordState,form:FormData)=>{
    const result=await changePassword(previous,form);
    if(result.success)setValues(EMPTY);
    return result;
  },{});
  const field=(key:keyof typeof EMPTY)=>({value:values[key],onChange:(event:{target:{value:string}})=>{const{value}=event.target;setValues(current=>({...current,[key]:value}))}});
  return <form action={action} className="stack-form narrow-form">
    <label>Current password<input type="password" name="current_password" autoComplete="current-password" required {...field("current")}/></label>
    <label>New password<input type="password" name="new_password" minLength={12} maxLength={128} autoComplete="new-password" required {...field("next")}/><small>At least 12 characters.</small></label>
    <label>Confirm new password<input type="password" name="confirm_password" minLength={12} maxLength={128} autoComplete="new-password" required {...field("confirm")}/></label>
    {state.error?<p className="form-error" role="alert">{state.error}</p>:null}
    {state.success?<p className="form-success" role="status">{state.success}</p>:null}
    <PendingActionButton className="primary-button" pendingLabel="Updating…">Change password</PendingActionButton>
  </form>;
}
