"use client";

import { createContext,useCallback,useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode,type RefObject } from "react";
import { unstable_isUnrecognizedActionError,unstable_rethrow } from "next/navigation";
import { changedFields,claimDrafts,clearAllDrafts,differences,draftKey,draftOwner,fieldId,listDrafts,parseDraft,planRestore,saveDraft,type DraftDifference,type DraftField,type DraftPlan,type FormDraft,type StoredDraft } from "@/lib/form-draft";
import { fieldLabel,withFlight } from "@/lib/form-draft-names";
import { allowLeaving,DISCARD_UNSAVED } from "@/components/use-unsaved-form-guard";

const DraftUserContext=createContext(0);
/** The user this tab could claim the store for. Only then does another owner mean that somebody signed out. */
let claimed=0;
/** 0 outside the signed-in pages, where nothing is kept. */
export const useDraftUser=()=>useContext(DraftUserContext);
/** Entries are kept for this user only. Mounted once around the signed-in pages. */
export function DraftUser({userId,children}:{userId:number;children:ReactNode}){
  useLayoutEffect(()=>{try{claimDrafts(localStorage,userId,Date.now());claimed=userId}catch{claimed=0/* Nothing can be kept in this browser. */}},[userId]);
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

const UNCONFIRMED="There is no confirmation that this was saved. The connection may have dropped, or the request was too large. Your entries are still in this form. Try again. If it was saved the first time, sending the same entry again does not add it twice.";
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
const legendOf=(control:Control)=>control.type==="radio"?control.closest("fieldset")?.querySelector("legend")?.textContent??"":"";
/** The words of a label, without the control, its hints and its help. */
function wordsOf(label:Element|undefined){
  const copy=label?.cloneNode(true) as Element|undefined;copy?.querySelectorAll("input,select,textarea,button,small,.field-hint").forEach(item=>item.remove());
  return copy?.textContent?.replace(/\s+/g," ").trim()??"";
}
const labelOf=(control:Control)=>withFlight(nameOf(control),(control.type==="hidden"?"":legendOf(control).trim()||wordsOf(control.labels?.[0])||control.getAttribute("aria-label")||"").slice(0,60)||fieldLabel(nameOf(control)));
const shownText=(control:Control)=>control instanceof HTMLSelectElement?control.selectedOptions[0]?.text:control.type==="radio"?wordsOf(control.labels?.[0]):undefined;
/** Bookkeeping of the form itself, not something the pilot could compare. */
const BOOKKEEPING=new Set(["id","rowVersion","expensesVersion","recordRevision","splitIndices","partCount","purposeSelectionPresent"]);
/** `sets` names the values that depend on each other. `all` adds the values the form derives and submits unseen. */
function read(form:HTMLFormElement,sets:Record<string,string[]>={},all=false):DraftField[]{
  const seen=new Map<string,number>(),fields:DraftField[]=[],unseen=all?[...form.elements].filter((item):item is HTMLInputElement=>item instanceof HTMLInputElement&&item.type==="hidden"&&item.dataset.draft===undefined&&item.name!==""&&!item.name.startsWith("$")&&!BOOKKEEPING.has(item.name)):[];
  for(const control of [...controls(form),...unseen]){
    const name=nameOf(control),radio=control.type==="radio",box=isBox(control),counted=box?`${name}=${control.value}`:name,index=radio?0:seen.get(counted)??0;
    seen.set(counted,index+1);
    if(radio&&!(control as HTMLInputElement).checked)continue;
    const group=control.closest<HTMLElement>("[data-draft-group]")?.dataset.draftGroup,set=Object.keys(sets).find(key=>sets[key].includes(name)),shown=shownText(control);
    fields.push({name,value:control.value,index,...(box&&!radio?{checked:control.checked}:{}),...(group?{group}:{}),...(set?{set}:{}),label:labelOf(control),...(shown&&shown!==control.value?{shown}:{})});
  }
  return fields;
}
function find(form:HTMLFormElement,field:DraftField){
  return controls(form).filter(control=>nameOf(control)===field.name&&(!isBox(control)||control.value===field.value))[field.index];
}
const filled=(control:Control|undefined,field:DraftField)=>control!==undefined&&(isBox(control)?control.checked===(field.checked??true):control.value===field.value);
/** A form may submit a value without showing its control, for example when a confirmation is not needed. */
const submitted=(form:HTMLFormElement,field:DraftField)=>field.checked!==false&&[...form.elements].some(item=>item instanceof HTMLInputElement&&item.type==="hidden"&&item.name===field.name&&item.value===field.value);
/** True while a field is filled in by this module, so that this does not count as the pilot's own change. */
let filling=false;
export const isRestoring=()=>filling;
/** Fills one field in the way typing does, so that a controlled form reacts to it like to the pilot. */
function fill(control:Control,field:DraftField){
  if(control.disabled||!isBox(control)&&!(control instanceof HTMLSelectElement)&&control.readOnly)return;
  if(isBox(control)){filling=true;try{control.click()}finally{filling=false}return}
  if(control instanceof HTMLSelectElement&&![...control.options].some(option=>option.value===field.value&&!option.disabled))return;
  const prototype=control instanceof HTMLSelectElement?HTMLSelectElement.prototype:control instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(control,field.value);
  filling=true;
  try{control.dispatchEvent(new Event("input",{bubbles:true}));control.dispatchEvent(new Event("change",{bubbles:true}))}finally{filling=false}
}
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
/** Some fields appear or change because of others, so this repeats until nothing changes. Returns what could not be filled in. */
async function refill(form:HTMLFormElement,fields:DraftField[]):Promise<DraftField[]>{
  const open=()=>fields.filter(field=>!filled(find(form,field),field)&&!submitted(form,field));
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
const shown=(field?:DraftField)=>!field?"empty":field.checked===undefined?field.shown?.trim()||field.value.trim()||"empty":field.checked?"ticked":"not ticked";
const listed=(fields:DraftField[])=>fields.filter(field=>field.value.trim()&&field.checked!==false).map(field=>`${field.label}: ${shown(field)}`).join(", ")||"nothing entered";
const time=(value:number)=>new Date(value).toLocaleString("en-GB",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});

type Options={
  /** Identifies the form and its record, for example "flight:12". */
  form:string;
  /** The version of the record this form shows; "" for a new record. */
  version?:string;
  /** Values that depend on each other, by the name the pilot sees. They are never mixed from two versions. */
  sets?:Record<string,string[]>;
  /** One line that tells the pilot which entry this is. */
  describe?:(fields:DraftField[])=>string;
  /** Values that are not fields. Null means that there is nothing worth keeping yet. */
  extra?:()=>unknown;
  restoreExtra?:(extra:unknown,/** The fields the pilot typed or chose, by fieldId(). */own:string[])=>void;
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
  const slot=useRef(""),baseline=useRef<{fields:DraftField[];all:DraftField[];extra:string}|null>(null),own=useRef(new Set<string>()),touched=useRef(false),busy=useRef(false),sentAt=useRef(-Infinity),timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),flushRef=useRef<()=>void>(()=>{});
  const[offers,setOffers]=useState<StoredDraft[]>([]),[restoring,setRestoring]=useState(false),[result,setResult]=useState<{missing:DraftField[];held:DraftPlan["held"];differing:DraftDifference[];newer:boolean}|null>(null),[unavailable,setUnavailable]=useState(false);
  const form=options.form;

  const snapshot=useCallback((element:HTMLFormElement)=>({fields:read(element,latest.current.sets),all:read(element,latest.current.sets,true),extra:JSON.stringify(latest.current.extra?.()??null)}),[]);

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
      setUnavailable(saveDraft(localStorageOrNone(),key,userId,{savedAt:Date.now(),version,fields:now.fields,before:baseline.current.fields,own:[...own.current],...(extra?{extra:kept}:{})})==="unavailable");
    };
    flushRef.current=flush;
    const changed=()=>{touched.current=true;clearTimeout(timer.current);timer.current=setTimeout(flush,400)};
    const edited=(event:Event)=>{
      const control=event.target;
      // A chosen file is not kept, so it is not an entry by itself.
      if(!(control instanceof HTMLInputElement||control instanceof HTMLSelectElement||control instanceof HTMLTextAreaElement)||control.type==="file")return;
      if(!filling){const at=controls(element).filter(item=>nameOf(item)===nameOf(control)&&(!isBox(item)||item.value===control.value)).indexOf(control);own.current.add(fieldId({name:nameOf(control),value:control.value,index:control.type==="radio"?0:Math.max(0,at),...(control.type==="checkbox"?{checked:true}:{})}))}
      changed();
    };
    // A button inside a form can change values too ("Use LKLT for local flight", removing an expense).
    const clicked=(event:Event)=>{
      if(!(event.target instanceof Element)||!event.target.closest("button[type=button]"))return;
      const before=snapshot(element);
      setTimeout(()=>{const now=snapshot(element),change=changedFields(before.fields,now.fields);for(const field of change.fields)own.current.add(fieldId(field));if(change.fields.length||change.groups.length||now.extra!==before.extra)changed()},0);
    };
    // The same submission cannot start twice, whatever the button looks like at that moment.
    const submitted=(event:Event)=>{const now=performance.now();if(busy.current||now-sentAt.current<700){event.preventDefault();event.stopImmediatePropagation()}else sentAt.current=now};
    // Until the pilot changes something, the form as it is now is what a change is compared with.
    const focused=()=>{if(!touched.current&&!busy.current)baseline.current=snapshot(element)};
    const hidden=()=>{if(document.visibilityState==="hidden")flush()};
    const discard=()=>{touched.current=false;own.current.clear();clearTimeout(timer.current);try{localStorage.removeItem(key)}catch{/* Nothing was kept. */}};
    element.addEventListener("input",edited);element.addEventListener("change",edited);element.addEventListener("click",clicked,true);element.addEventListener("submit",submitted);element.addEventListener("focusin",focused);
    window.addEventListener("pagehide",flush);window.addEventListener(DISCARD_UNSAVED,discard);document.addEventListener("visibilitychange",hidden);
    return()=>{
      flush();clearTimeout(timer.current);
      element.removeEventListener("input",edited);element.removeEventListener("change",edited);element.removeEventListener("click",clicked,true);element.removeEventListener("submit",submitted);element.removeEventListener("focusin",focused);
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
      const later=element?.isConnected?changedFields(sent.fields,read(element,latest.current.sets)):{fields:[],groups:[]};
      baseline.current=sent;touched.current=later.fields.length+later.groups.length>0;own.current=new Set(later.fields.map(fieldId));clearTimeout(timer.current);setResult(null);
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
    // The form as it was opened is the record as it is saved now.
    if(!touched.current||!baseline.current)baseline.current=snapshot(element);
    const record=baseline.current,newer=draft.version!==(latest.current.version??""),plan=planRestore(draft,record.fields,newer),dependent=newer?read(element,latest.current.sets).filter(field=>field.set!==undefined):[];
    if(draft.extra!==undefined)latest.current.restoreExtra?.(draft.extra,draft.own);
    if(plan.groups.length)element.dispatchEvent(new CustomEvent<DraftPlan>(RESTORE_ROWS,{detail:plan}));
    await pause(50);
    const missing=await refill(element,plan.fields);
    // Filling in one field can change others. Values that belong together stay as they were in the form;
    // one that has no field any more shows up as a difference below.
    if(dependent.length)await refill(element,dependent);
    missing.push(...plan.derived.filter(field=>!filled(find(element,field),field)&&!submitted(element,field)));
    own.current=new Set(newer?[...own.current,...plan.fields.map(fieldId)]:draft.own);
    touched.current=true;flushRef.current();
    drop(offer);setRestoring(false);
    setResult({missing:missing.filter(field=>(field.checked===undefined?field.value.trim():field.checked)||find(element,field)),held:plan.held,differing:newer?differences(record.all,read(element,latest.current.sets,true)):[],newer});
  };
  useEffect(()=>{if(result)noticeRef.current?.focus()},[result]);

  const offer=offers[0],blocked=offer?options.blocked?.(offer)??"":"",summary=offer?options.describe?.(offer.fields)??"":"",newer=offer&&offer.version!==(options.version??"");
  const notice=!offer&&!result&&!unavailable?null:<section ref={noticeRef} tabIndex={-1} className="entry-section wide" data-draft-notice role="status">
    {offer?<><p><strong>You have an unsaved entry from {time(offer.savedAt)}</strong>{summary?` · ${summary}`:""}</p>
      <p className="muted">{blocked||(newer?"The record changed after this entry was made. Restoring puts only your changes on top of the current record. Check them before you save.":"It was kept on this device because it was not saved. Restoring fills in the form; nothing is saved until you save it.")}{offers.length>1?` ${offers.length-1} older unsaved ${offers.length===2?"entry is":"entries are"} offered after this one.`:""}</p>
      <div className="field-actions"><button type="button" className="primary-button" disabled={restoring||Boolean(blocked)} aria-busy={restoring||undefined} onClick={()=>void restore(offer)}>{restoring?"Restoring…":"Restore unsaved entry"}</button><button type="button" className="secondary-button" disabled={restoring} onClick={()=>drop(offer)}>Discard</button></div></>:null}
    {result?<><p><strong>Your entry was restored. It is not saved yet.</strong> {result.newer?"The record changed after this entry was made, so check every value before you save.":"Check it, then save it."}</p>
      {result.missing.length?<><p className="field-message-error">These values could not be filled in again:</p><ul>{result.missing.map(field=><li key={`${field.name}-${field.index}-${field.value}`}>{field.label}: {shown(field)}</li>)}</ul></>:null}
      {result.held.length?<><p className="field-message-error">These values belong together and the record changed, so they were not filled in. Enter them again if yours are right:</p><ul>{result.held.map(({name,mine,saved})=><li key={name}><strong>{name}.</strong> Yours: {listed(mine)}. Saved now: {listed(saved)}.</li>)}</ul></>:null}
      {result.newer?<><p>{result.differing.length?"The form now differs from the saved record in these values. Some may follow from your changes:":"The form shows the same values as the saved record."}</p><ul>{result.differing.map(({now,saved})=>{const field=(now??saved)!;return <li key={`${field.name}-${field.index}-${field.value}`}>{field.label}: {shown(now)} (saved now: {shown(saved)})</li>})}</ul></>:null}</>:null}
    {unavailable?<p className="field-message-error">This browser cannot keep unsaved entries, because its storage is full or switched off. Save before you leave this page.</p>:null}
  </section>;
  return{formRef,notice,send,changed,reload};
}
const NO_STORAGE={length:0,key:()=>null,getItem:()=>{throw new Error("No storage")},setItem:()=>{throw new Error("No storage")},removeItem:()=>{}};
function localStorageOrNone(){try{return window.localStorage}catch{return NO_STORAGE}}

/** Why the record was not saved, with a way to the current one. `reload` keeps the entry and offers it again. */
export function StaleReload({stale,reload,label="Reload and keep my changes to restore"}:{stale?:boolean;reload:()=>void;label?:string}){
  return stale?<div className="field-actions"><button type="button" className="secondary-button" onClick={reload}>{label}</button></div>:null;
}
