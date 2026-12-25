"use client";

import { createContext,useCallback,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode,type RefObject } from "react";
import { unstable_isUnrecognizedActionError,unstable_rethrow } from "next/navigation";
import { changedFields,claimDrafts,clearAllDrafts,draftKey,draftOwner,listDrafts,parseDraft,planRestore,saveDraft,type DraftField,type DraftPlan,type FormDraft,type StoredDraft } from "@/lib/form-draft";
import { allowLeaving,DISCARD_UNSAVED } from "@/components/use-unsaved-form-guard";

const DraftUserContext=createContext(0);
/** The user this tab could claim the store for. Only then does another owner mean that somebody signed out. */
let claimed=0;
/** 0 outside the signed-in pages, where nothing is kept. */
export const useDraftUser=()=>useContext(DraftUserContext);
/** Entries are kept for this user only. Mounted once around the signed-in pages. */
export function DraftUser({userId,children}:{userId:number;children:ReactNode}){
  useLayoutEffect(()=>{try{claimDrafts(localStorage,userId);claimed=userId}catch{claimed=0/* Nothing can be kept in this browser. */}},[userId]);
  return <DraftUserContext.Provider value={userId}>{children}</DraftUserContext.Provider>;
}
/** Signing out ends the ownership of everything that was kept, on this device and in its other tabs. */
export function ForgetDrafts(){
  useEffect(()=>{try{clearAllDrafts(localStorage)}catch{/* Nothing was kept. */}},[]);
  return null;
}
export function keptDrafts(userId:number,form:string|null=null):StoredDraft[]{
  try{return userId?listDrafts(localStorage,userId,form,Date.now()):[]}catch{return[]}
}

const UNCONFIRMED="There is no confirmation that this was saved. The connection may have dropped, or the request was too large. Your entries are still in this form. Try again; if it was saved the first time, it is not added twice.";
const UPDATED="FlyTally was updated while this form was open, so it could not be saved from here. Reload the page and restore your entry.";
const SIGNED_OUT="You signed out in another tab, or another pilot signed in there. Nothing was saved and your entries are still in this form. Sign in as yourself in another tab, then save again here.";
/** Tells the parts of a form that hold rows in state to show the kept ones. */
export const RESTORE_ROWS="flytally:draft-restore-rows";

type Control=HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement;
const isBox=(control:Control):control is HTMLInputElement=>control instanceof HTMLInputElement&&(control.type==="checkbox"||control.type==="radio");
const SKIPPED=new Set(["password","file","submit","button","image","reset"]);
const nameOf=(control:Control)=>control.name||control.dataset.draftName||"";
function controls(form:HTMLFormElement):Control[]{
  return[...form.elements].filter((item):item is Control=>(item instanceof HTMLInputElement&&!SKIPPED.has(item.type)&&(item.type!=="hidden"||item.dataset.draft!==undefined)||item instanceof HTMLSelectElement||item instanceof HTMLTextAreaElement)&&nameOf(item)!=="");
}
const labelOf=(control:Control)=>(control.labels?.[0]?.firstChild?.textContent??control.getAttribute("aria-label")??"").replace(/\s*Required.*$/,"").trim().slice(0,60)||nameOf(control);
function read(form:HTMLFormElement):DraftField[]{
  const seen=new Map<string,number>(),fields:DraftField[]=[];
  for(const control of controls(form)){
    const name=nameOf(control),radio=control.type==="radio",box=isBox(control),counted=box?`${name}=${control.value}`:name,index=radio?0:seen.get(counted)??0;
    seen.set(counted,index+1);
    if(radio&&!(control as HTMLInputElement).checked)continue;
    const group=control.closest<HTMLElement>("[data-draft-group]")?.dataset.draftGroup;
    fields.push({name,value:control.value,index,...(box&&!radio?{checked:control.checked}:{}),...(group?{group}:{}),...(control.type==="hidden"?{}:{label:labelOf(control)})});
  }
  return fields;
}
function find(form:HTMLFormElement,field:DraftField){
  return controls(form).filter(control=>nameOf(control)===field.name&&(!isBox(control)||control.value===field.value))[field.index];
}
const filled=(control:Control|undefined,field:DraftField)=>control!==undefined&&(isBox(control)?control.checked===(field.checked??true):control.value===field.value);
/** Fills one field in the way typing does, so that a controlled form reacts to it like to the pilot. */
function fill(control:Control,field:DraftField){
  if(control.disabled||!isBox(control)&&!(control instanceof HTMLSelectElement)&&control.readOnly)return;
  if(isBox(control)){control.click();return}
  if(control instanceof HTMLSelectElement&&![...control.options].some(option=>option.value===field.value&&!option.disabled))return;
  const prototype=control instanceof HTMLSelectElement?HTMLSelectElement.prototype:control instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(control,field.value);
  control.dispatchEvent(new Event("input",{bubbles:true}));control.dispatchEvent(new Event("change",{bubbles:true}));
}
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
/** Some fields appear or change because of others, so this repeats until nothing changes. Returns what could not be filled in. */
async function refill(form:HTMLFormElement,fields:DraftField[]):Promise<DraftField[]>{
  const open=()=>fields.filter(field=>!filled(find(form,field),field));
  for(let pass=0;pass<8;pass+=1){
    for(const field of open()){const control=find(form,field);if(control&&!filled(control,field)){fill(control,field);await pause(0)}}
    // Give effects and suggestions of the form time to react before it counts as filled in.
    await pause(pass?250:50);
    if(!open().length&&pass)break;
  }
  return open();
}

type Answer={error?:string;stale?:boolean;saved?:boolean;ok?:boolean}|undefined|void;
const redirectTarget=(error:unknown)=>{const digest=(error as {digest?:unknown}|null)?.digest;return typeof digest==="string"&&digest.startsWith("NEXT_REDIRECT;")?digest.split(";").slice(2,-2).join(";"):null};
const shown=(field:DraftField)=>field.checked===undefined?field.value.trim()||"empty":field.checked?"ticked":"not ticked";
const time=(value:number)=>new Date(value).toLocaleString("en-GB",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});

type Options={
  /** Identifies the form and its record, for example "flight:12". */
  form:string;
  /** The version of the record this form shows; "" for a new record. */
  version?:string;
  /** One line that tells the pilot which entry this is. */
  describe?:(fields:DraftField[])=>string;
  /** Values that are not fields. Null means that there is nothing worth keeping yet. */
  extra?:()=>unknown;
  restoreExtra?:(extra:unknown)=>void;
  /** Added when a save gets no answer, for example the file size limit. */
  hint?:string;
  /** Why this entry cannot be restored at the moment, for example because its track file is missing. */
  blocked?:(draft:FormDraft)=>string;
};
export type FormDraftControl={
  formRef:RefObject<HTMLFormElement|null>;
  /** Shown above the fields: the offer to restore, its result, and what cannot be kept. */
  notice:ReactNode;
  /** Sends the form. A failure becomes an error in the open form, and the entry stays kept until it is saved. */
  send:<T extends Answer>(run:()=>Promise<T>)=>Promise<T|{error:string}>;
  /** True after the pilot changed something that is not saved. */
  changed:()=>boolean;
  /** Reloads the page, for example after the record changed elsewhere. The entry is offered again afterwards. */
  reload:()=>void;
};

export function useFormDraft(options:Options):FormDraftControl{
  const userId=useDraftUser(),formRef=useRef<HTMLFormElement>(null),noticeRef=useRef<HTMLElement>(null),latest=useRef(options);
  latest.current=options;
  const slot=useRef(""),baseline=useRef<{fields:DraftField[];extra:string}|null>(null),touched=useRef(false),busy=useRef(false),sentAt=useRef(-Infinity),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),flushRef=useRef<()=>void>(()=>{});
  const[offers,setOffers]=useState<StoredDraft[]>([]),[restoring,setRestoring]=useState(false),[result,setResult]=useState<{missing:DraftField[];replaced:DraftPlan["replaced"];newer:boolean}|null>(null),[unavailable,setUnavailable]=useState(false);
  const form=options.form;

  const snapshot=useCallback((element:HTMLFormElement)=>({fields:read(element),extra:JSON.stringify(latest.current.extra?.()??null)}),[]);

  useLayoutEffect(()=>{
    const element=formRef.current;if(!element||!userId)return;
    slot.current||=Math.random().toString(36).slice(2,10);
    const key=draftKey(userId,form,slot.current);
    baseline.current=snapshot(element);
    const flush=()=>{
      clearTimeout(timer.current);
      if(!touched.current||!baseline.current)return;
      const now=snapshot(element),{version="",extra}=latest.current,kept=extra?.();
      if(extra&&kept===null)return;
      const change=changedFields(baseline.current.fields,now.fields);
      try{if(!change.fields.length&&!change.groups.length&&now.extra===baseline.current.extra){localStorage.removeItem(key);return}}catch{return}
      setUnavailable(saveDraft(localStorageOrNone(),key,userId,{savedAt:Date.now(),version,fields:now.fields,before:baseline.current.fields,...(extra?{extra:kept}:{})})==="unavailable");
    };
    flushRef.current=flush;
    const edited=(event?:Event)=>{
      // A chosen file is not kept, so it is not an entry by itself.
      if(event?.target instanceof HTMLInputElement&&event.target.type==="file")return;
      touched.current=true;clearTimeout(timer.current);timer.current=setTimeout(flush,400);
    };
    // A button inside a form can change values too ("Use LKLT for local flight", removing an expense).
    const clicked=(event:Event)=>{if(event.target instanceof Element&&event.target.closest("button[type=button]"))edited()};
    // The same submission cannot start twice, whatever the button looks like at that moment.
    const submitted=(event:Event)=>{const now=performance.now();if(busy.current||now-sentAt.current<700){event.preventDefault();event.stopImmediatePropagation()}else sentAt.current=now};
    // Until the pilot changes something, the form as it is now is what a change is compared with.
    const focused=()=>{if(!touched.current&&!busy.current)baseline.current=snapshot(element)};
    const hidden=()=>{if(document.visibilityState==="hidden")flush()};
    const discard=()=>{touched.current=false;clearTimeout(timer.current);try{localStorage.removeItem(key)}catch{/* Nothing was kept. */}};
    element.addEventListener("input",edited);element.addEventListener("change",edited);element.addEventListener("click",clicked);element.addEventListener("submit",submitted);element.addEventListener("focusin",focused);
    window.addEventListener("pagehide",flush);window.addEventListener(DISCARD_UNSAVED,discard);document.addEventListener("visibilitychange",hidden);
    return()=>{
      flush();clearTimeout(timer.current);
      element.removeEventListener("input",edited);element.removeEventListener("change",edited);element.removeEventListener("click",clicked);element.removeEventListener("submit",submitted);element.removeEventListener("focusin",focused);
      window.removeEventListener("pagehide",flush);window.removeEventListener(DISCARD_UNSAVED,discard);document.removeEventListener("visibilitychange",hidden);
    };
  },[userId,form,snapshot]);

  useEffect(()=>{
    const found=keptDrafts(userId,form).filter(item=>item.key!==draftKey(userId,form,slot.current));
    setOffers(found);
    // An offer inside a closed section would never be seen.
    if(found.length)for(let section=formRef.current?.closest("details");section;section=section.parentElement?.closest("details"))section.open=true;
  },[userId,form]);

  const send=useCallback(async<T extends Answer>(run:()=>Promise<T>):Promise<T|{error:string}>=>{
    flushRef.current();
    const element=formRef.current,sent=element?snapshot(element):null,wasTouched=touched.current;
    try{if(userId&&claimed===userId&&draftOwner(localStorage)!==String(userId))return{error:SIGNED_OUT}}catch{/* Without storage the server decides. */}
    const saved=()=>{
      if(!sent)return;
      // What was typed while the save was running is not part of it.
      const later=element?.isConnected?changedFields(sent.fields,read(element)):{fields:[],groups:[]};
      baseline.current=sent;touched.current=later.fields.length+later.groups.length>0;clearTimeout(timer.current);setResult(null);
      if(touched.current)flushRef.current();else try{localStorage.removeItem(draftKey(userId,latest.current.form,slot.current))}catch{/* Nothing was kept. */}
    };
    busy.current=true;
    try{
      const answer=await run();
      if(!answer||answer.saved||!answer.error&&answer.ok!==false)saved();else touched.current||=wasTouched;
      return answer;
    }catch(error){
      const target=redirectTarget(error);
      // A save that succeeded may continue on another page. Being sent to sign in is not a save.
      if(target!==null&&!/^\/login(?:[?#]|$)/.test(target))saved();
      if(target===null&&unstable_isUnrecognizedActionError(error))return{error:UPDATED};
      unstable_rethrow(error);
      return{error:[UNCONFIRMED,latest.current.hint].filter(Boolean).join(" ")};
    }finally{busy.current=false;sentAt.current=-Infinity}
  },[userId,snapshot]);

  const changed=useCallback(()=>touched.current,[]);
  const reload=useCallback(()=>{flushRef.current();allowLeaving();window.location.reload()},[]);
  const drop=(draft:StoredDraft)=>{try{localStorage.removeItem(draft.key)}catch{/* It is gone. */}setOffers(current=>current.filter(item=>item.key!==draft.key))};
  const restore=async(offer:StoredDraft)=>{
    const element=formRef.current;if(!element||restoring)return;
    // Another tab may have changed or saved it since it was offered.
    let draft:FormDraft|null=offer;try{draft=parseDraft(localStorage.getItem(offer.key))}catch{/* Use the copy that is shown. */}
    if(!draft){drop(offer);return}
    setRestoring(true);setResult(null);
    const newer=draft.version!==(latest.current.version??""),plan=planRestore(draft,read(element),newer);
    if(draft.extra!==undefined)latest.current.restoreExtra?.(draft.extra);
    if(plan.groups.length)element.dispatchEvent(new CustomEvent<DraftPlan>(RESTORE_ROWS,{detail:plan}));
    await pause(50);
    const missing=[...plan.held,...await refill(element,plan.fields)];
    touched.current=true;flushRef.current();
    drop(offer);setRestoring(false);
    setResult({missing:missing.filter(field=>field.label&&(field.checked===undefined?field.value.trim():field.checked)||find(element,field)&&!plan.held.includes(field)),replaced:plan.replaced,newer});
  };
  useEffect(()=>{if(result)noticeRef.current?.focus()},[result]);

  const offer=offers[0],blocked=offer?options.blocked?.(offer)??"":"",summary=offer?options.describe?.(offer.fields)??"":"",newer=offer&&offer.version!==(options.version??"");
  const notice=!offer&&!result&&!unavailable?null:<section ref={noticeRef} tabIndex={-1} className="entry-section wide" data-draft-notice role="status">
    {offer?<><p><strong>You have an unsaved entry from {time(offer.savedAt)}</strong>{summary?` · ${summary}`:""}</p>
      <p className="muted">{blocked||(newer?"The record changed after this entry was made. Restoring puts only your changes on top of the current record. Check them before you save.":"It was kept on this device because it was not saved. Restoring fills in the form; nothing is saved until you save it.")}{offers.length>1?` ${offers.length-1} older unsaved ${offers.length===2?"entry is":"entries are"} offered after this one.`:""}</p>
      <div className="field-actions"><button type="button" className="primary-button" disabled={restoring||Boolean(blocked)} aria-busy={restoring||undefined} onClick={()=>void restore(offer)}>{restoring?"Restoring…":"Restore unsaved entry"}</button><button type="button" className="secondary-button" disabled={restoring} onClick={()=>drop(offer)}>Discard</button></div></>:null}
    {result?<><p><strong>Your entry was restored. It is not saved yet.</strong> {result.newer?"The record changed after this entry was made, so check every value before you save.":"Check it, then save it."}</p>
      {result.missing.length?<><p className="field-message-error">These values could not be filled in again:</p><ul>{result.missing.map(field=><li key={`${field.name}-${field.index}-${field.value}`}>{field.label??field.name}: {shown(field)}</li>)}</ul></>:null}
      {result.replaced.length?<><p className="field-message-error">These values were also changed elsewhere. The form shows yours:</p><ul>{result.replaced.map(({field,current})=><li key={`${field.name}-${field.index}-${field.value}`}>{field.label??field.name}: {shown(field)} (saved now: {shown(current)})</li>)}</ul></>:null}</>:null}
    {unavailable?<p className="field-message-error">This browser cannot keep unsaved entries, because its storage is full or switched off. Save before you leave this page.</p>:null}
  </section>;
  return{formRef,notice,send,changed,reload};
}
const NO_STORAGE={length:0,key:()=>null,getItem:()=>{throw new Error("No storage")},setItem:()=>{throw new Error("No storage")},removeItem:()=>{}};
function localStorageOrNone(){try{return window.localStorage}catch{return NO_STORAGE}}

/** Why the record was not saved, with a way to the current one. `reload` keeps the entry and offers it again. */
export function StaleReload({stale,reload}:{stale?:boolean;reload:()=>void}){
  return stale?<div className="field-actions"><button type="button" className="secondary-button" onClick={reload}>Reload and keep my changes to restore</button></div>:null;
}
