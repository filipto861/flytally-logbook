"use client";
import { useActionState,useEffect,useRef,useState } from "react";
import { StaleReload,useFormDraft } from "@/components/form-draft";
import { FlightExpensesEditor } from "@/components/flight-expenses-editor";
import { PendingActionButton } from "@/components/pending-action-button";
import type { FlightExpenseRecord } from "@/lib/flight-expenses";
import type { FlightActionState } from "@/app/(protected)/flights/actions";

type Action=(state:FlightActionState,data:FormData)=>Promise<FlightActionState>;

export function FlightExpensesStandalone({flightId,action,initial,defaultCurrency=""}:{flightId:number;action:Action;initial:FlightExpenseRecord[];defaultCurrency?:string}){
  const[version,setVersion]=useState(()=>initial.map(item=>Number(item.id)).sort((a,b)=>a-b).join(","));
  const{formRef,notice,send,reload}=useFormDraft({form:`flight-expenses:${flightId}`,version:`expenses/${version}`});
  const[state,formAction]=useActionState((previous:FlightActionState,data:FormData)=>send(()=>action(previous,data)) as Promise<FlightActionState>,{}),errorRef=useRef<HTMLParagraphElement>(null);
  const detailsRef=useRef<HTMLDetailsElement>(null);
  // An async validation error or save result must never be hidden in a closed panel.
  useEffect(()=>{
    if(state.expensesVersion!==undefined)setVersion(state.expensesVersion);
    if(state.error||state.success)detailsRef.current?.setAttribute("open","");
    if(state.error)errorRef.current?.focus();
  },[state]);

  const count=initial.length;
  return <details ref={detailsRef} className="panel flight-expense-panel flight-f3-expenses">
    <summary className="flight-f3-expenses-summary">
      <span><strong>Flight expenses</strong><small>Personal costs · separate from the certified record</small></span>
      <span className="flight-f3-expenses-count">{count===0?"No additional expenses":count===1?"1 recorded expense":`${count} recorded expenses`}</span>
    </summary>
    <div className="flight-f3-expenses-body">
      <p className="muted">Updating personal expenses does not create a new certified flight revision.</p>
      <form ref={formRef} action={formAction} className="expense-standalone-form" onReset={event=>event.preventDefault()}>
        {notice}
        <input type="hidden" name="expensesVersion" value={version}/>
        {/* Aircraft-rate totals belong to the source-backed Costs overview, not the personal expense sum. */}
        <FlightExpensesEditor initial={initial} defaultCurrency={defaultCurrency}/>
        {state.error?<p ref={errorRef} className="form-error" role="alert" tabIndex={-1}>{state.error}</p>:null}
        <StaleReload stale={state.stale} reload={reload}/>
        {state.success?<p className="form-success" role="status">{state.success}</p>:null}
        <PendingActionButton className="primary-button" pendingLabel="Saving expenses…">Save expenses</PendingActionButton>
      </form>
    </div>
  </details>;
}
