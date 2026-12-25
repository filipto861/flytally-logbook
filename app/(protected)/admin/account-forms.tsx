"use client";

import { useActionState,useRef,type FormEvent } from "react";
import { PendingActionButton } from "@/components/pending-action-button";
import { createUser,resetUserPassword,type AccountState } from "./actions";

type AccountAction=(state:AccountState,form:FormData)=>Promise<AccountState>;

/** React resets a form after its action; after an error the entries must stay for correction. */
function useAccountForm(run:AccountAction){
  const failed=useRef(false);
  const[state,action]=useActionState(async(previous:AccountState,form:FormData)=>{
    const result=await run(previous,form);
    failed.current=Boolean(result.error);
    return result;
  },{});
  return{state,form:{action,onReset:(event:FormEvent)=>{if(failed.current)event.preventDefault()}}};
}

function Result({state}:{state:AccountState}){
  if(state.error)return <p className="form-error" role="alert">{state.error}</p>;
  return state.success?<p className="form-success" role="status">{state.success}</p>:null;
}

export function CreateAccountForm(){
  const{state,form}=useAccountForm(createUser);
  return <><form {...form} className="inline-editor">
    <input name="display_name" aria-label="Name" placeholder="Name" required/>
    <input name="email" type="email" aria-label="Email" placeholder="Email" required/>
    <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} aria-label="Initial password" placeholder="Initial password" required/>
    <select name="role" aria-label="Role" defaultValue="user"><option value="user">user</option><option value="admin">admin</option></select>
    <PendingActionButton className="primary-button" pendingLabel="Creating…">Create account</PendingActionButton>
  </form><Result state={state}/></>;
}

export function SetPasswordForm({id,name}:{id:string;name:string}){
  const{state,form}=useAccountForm(resetUserPassword);
  return <><form {...form} className="inline-action">
    <input type="hidden" name="id" value={id}/>
    <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} aria-label={`New password for ${name}`} placeholder="New password" required/>
    <PendingActionButton className="secondary-button" pendingLabel="Saving…">Set</PendingActionButton>
  </form><Result state={state}/></>;
}
