"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect,useRef,useState,type FormEvent,type SyntheticEvent } from "react";
import { useFormDraft } from "@/components/form-draft";
import { AircraftTypePicker } from "@/components/aircraft-type-picker";
import { AIRCRAFT_PROFILE_CLASSES,aircraftProfileRegulatoryCategory } from "@/lib/aircraft-profile-context";
import { listSupportedIsoCurrencies } from "@/lib/iso4217-currency-registry";
import type { SaveableCalendarDefault } from "@/lib/data/user-calendar";

type AircraftSaveResult={ok:boolean;message:string;registration?:string};
type SaveAction=(form:FormData)=>Promise<AircraftSaveResult>;

const roles=[
  {value:"PIC",label:"PIC — Pilot in command"},
  {value:"SOLO",label:"SOLO — Supervised solo"},
  {value:"DUAL",label:"DUAL — Training with instructor"},
  {value:"SPIC",label:"SPIC — Student pilot in command"},
  {value:"PICUS",label:"PICUS — PIC under supervision"},
  {value:"INSTRUCTOR",label:"INSTRUCTOR — Giving instruction"},
  {value:"EXAMINER",label:"EXAMINER"},
  {value:"SAFETY PILOT",label:"SAFETY PILOT"},
  {value:"CO-PILOT",label:"CO-PILOT"},
  {value:"CRUISE-RELIEF CO-PILOT",label:"CRUISE-RELIEF CO-PILOT"},
];
const classLabel=(value:string)=>value==="HELICOPTER"?"Helicopter":value==="BALLOON"?"Balloon":value;
const balloonClasses=[
  {value:"HOT_AIR_BALLOON",label:"Hot-air balloon"},
  {value:"GAS_BALLOON",label:"Gas balloon"},
  {value:"HOT_AIR_AIRSHIP",label:"Hot-air airship"},
  {value:"MIXED_BALLOON",label:"Mixed balloon"},
];

export function QuickAircraftForm({action,calendarDefault,onSaved,fixedRegistration}:{fixedRegistration?:string;action:SaveAction;calendarDefault:SaveableCalendarDefault;onSaved?:(registration:string)=>void}){
  const router=useRouter();
  const[logbook,setLogbook]=useState(""),[aircraftClass,setAircraftClass]=useState(""),[regulatoryCategory,setRegulatoryCategory]=useState(""),[balloonClass,setBalloonClass]=useState(""),[rate,setRate]=useState(""),[defaultEngineType,setDefaultEngineType]=useState(""),[engineDefaultTouched,setEngineDefaultTouched]=useState(false),[saving,setSaving]=useState(false),[status,setStatus]=useState<AircraftSaveResult|null>(null);
  const initialRateDate=calendarDefault.status==="resolved"?calendarDefault.date:"";
  const{formRef,notice,send}=useFormDraft({form:"aircraft-quick"});
  const errorRef=useRef<HTMLParagraphElement>(null);
  // A TMG can be flown as an aeroplane or as a sailplane, so the pilot chooses. Other classes have one category.
  const categoryFor=(nextLogbook:string,nextClass:string)=>!nextClass||nextClass==="TMG"?"":aircraftProfileRegulatoryCategory(nextLogbook,nextClass);
  const changeLogbook=(value:string)=>{const nextClass=value==="ULL"?"ULL":"";setLogbook(value);setAircraftClass(nextClass);setRegulatoryCategory(categoryFor(value,nextClass))};
  const changeClass=(value:string)=>{setAircraftClass(value);setRegulatoryCategory(categoryFor(logbook,value))};
  useEffect(()=>{if(status&&!status.ok)errorRef.current?.focus()},[status]);
  // The browser can only point at an invalid field that is visible, so open the section it is in.
  const revealInvalid=(event:SyntheticEvent)=>{const section=(event.target as HTMLElement).closest("details");if(section)section.open=true};
  // Submitted here instead of through the form action, because React resets the fields after an action.
  const submit=async(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();if(saving)return;const form=new FormData(event.currentTarget);setSaving(true);setStatus(null);try{const answer=await send(()=>action(form)),result="ok" in answer?answer:{ok:false,message:answer.error};setStatus(result);if(result.ok){router.refresh();onSaved?.(("registration" in result?result.registration:undefined)??String(form.get("registration")??"").trim().toUpperCase())}}finally{setSaving(false)}};
  return <form ref={formRef} onSubmit={submit} onInvalidCapture={revealInvalid} className="aircraft-dialog-form quick-aircraft-form">
    {notice}
    <div className="quick-aircraft-intro wide"><strong>Start with the aircraft identity.</strong><span>Search the aircraft catalogue first. If the type is missing, enter it manually below.</span></div>
    <label><span>Registration <span className="field-hint" aria-hidden="true">Required</span></span><input name="registration" value={fixedRegistration} readOnly={!!fixedRegistration} placeholder="OK-ABC" autoCapitalize="characters" required autoFocus/><small>The registration shown in your logbook.</small></label>
    <label><span>Logbook <span className="field-hint" aria-hidden="true">Required</span></span><select name="evidence" value={logbook} onChange={event=>changeLogbook(event.target.value)} required><option value="">Choose logbook…</option><option value="ULL">ULL</option><option value="EASA">EASA</option></select><small>Choose where flights with this aircraft normally belong.</small></label>
    <AircraftTypePicker requireMake={logbook==="EASA"} requireModel onEngineSuggestion={value=>{if(!engineDefaultTouched)setDefaultEngineType(value)}}/>
    {logbook==="EASA"?<label><span>Class / category <span className="field-hint" aria-hidden="true">Required</span></span><select name="aircraft_class" value={aircraftClass} onChange={event=>changeClass(event.target.value)} required><option value="">Choose class…</option>{AIRCRAFT_PROFILE_CLASSES.map(value=><option key={value} value={value}>{classLabel(value)}</option>)}</select>{aircraftClass==="OTHER"?<small className="field-message-error">You can keep this aircraft in your list, but FlyTally has no category for class “Other”, so flights with it cannot be logged.</small>:<small>Choose the regulatory aircraft category; type/model stays the aircraft identity above. Catalogue hints are informational only.</small>}</label>:<input type="hidden" name="aircraft_class" value={aircraftClass}/>}
    {logbook==="EASA"&&aircraftClass==="BALLOON"?<><label><span>Balloon class <span className="field-hint" aria-hidden="true">Required</span></span><select name="balloon_class" value={balloonClass} onChange={event=>setBalloonClass(event.target.value)} required><option value="">Choose balloon class…</option>{balloonClasses.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select><small>Part-BFCL privileges and recency are class-specific.</small></label>{balloonClass==="HOT_AIR_BALLOON"?<label><span>Hot-air group <span className="field-hint" aria-hidden="true">Required</span></span><select name="balloon_group" defaultValue="" required><option value="">Choose group…</option><option>A</option><option>B</option><option>C</option><option>D</option></select><small>Stored explicitly; FlyTally does not infer the group from the type name.</small></label>:<input type="hidden" name="balloon_group" value=""/>}</>:<><input type="hidden" name="balloon_class" value=""/><input type="hidden" name="balloon_group" value=""/></>}
    {logbook==="EASA"&&aircraftClass==="TMG"?<label><span>Regulatory context <span className="field-hint" aria-hidden="true">Required</span></span><select name="regulatory_category" value={regulatoryCategory} onChange={event=>setRegulatoryCategory(event.target.value)} required><option value="">Choose context…</option><option value="AEROPLANE">Aeroplane · Part-FCL</option><option value="SAILPLANE">Sailplane · SPL / Part-SFCL</option></select><small>Choose the normal regulatory context for this TMG.</small></label>:<><input type="hidden" name="regulatory_category" value={regulatoryCategory}/>{logbook==="EASA"&&aircraftClass==="GLIDER"?<div><strong>Regulatory context</strong><small>Sailplane · SPL / Part-SFCL</small></div>:logbook==="EASA"&&aircraftClass==="HELICOPTER"?<div><strong>Regulatory context</strong><small>Helicopter · Part-FCL · type-specific</small></div>:logbook==="EASA"&&aircraftClass==="BALLOON"?<div><strong>Regulatory context</strong><small>Balloon · BPL / Part-BFCL · class-specific</small></div>:null}</>}
    <input type="hidden" name="billing_share" value="1"/>
    <details className="quick-aircraft-advanced wide"><summary>More aircraft settings <small>optional</small></summary><div className="quick-aircraft-advanced-grid">
      <label>Variant<input name="aircraft_variant" placeholder="Optional variant"/></label>
      <label>Default role<select name="default_role" defaultValue="PIC">{roles.map(role=><option key={role.value} value={role.value}>{role.label}</option>)}</select></label>
      <label>Default operation<select name="default_operation_type" defaultValue=""><option value="">No default</option><option value="SP">SP · single-pilot</option><option value="MP">MP · multi-pilot</option></select><small>Optional prefill for new flights.</small></label>
      <label>Default engine<select name="default_engine_type" value={defaultEngineType} onChange={event=>{setEngineDefaultTouched(true);setDefaultEngineType(event.target.value)}}><option value="">No default</option><option value="SE">SE · single-engine</option><option value="ME">ME · multi-engine</option></select><small>{!engineDefaultTouched&&defaultEngineType?"Suggested from the selected catalogue type · editable.":"Optional prefill for new flights."}</small></label>
      <label>Billing time<select name="billing_basis" defaultValue=""><option value="">Not tracked</option><option>BLOCK</option><option>AIR</option></select><small>Optional aircraft-cost default.</small></label>
      <label>Hourly rate<input name="initial_price_per_hour" type="number" min="0" step="0.01" placeholder="Optional" value={rate} onChange={event=>setRate(event.target.value)}/>{calendarDefault.status==="needs_configuration"?<small className="field-message-error">Automatic rate date needs timezone configuration. Add the aircraft without a rate or <Link href="/profile">open Settings</Link> first.</small>:calendarDefault.status==="unavailable"?<small>Automatic rate date is temporarily unavailable. Add the aircraft without a rate and set it later.</small>:null}</label>
      <label><span>Rate currency {rate.trim()?<span className="field-hint" aria-hidden="true">Required</span>:null}</span><select name="initial_currency" defaultValue="" required={Boolean(rate.trim())}><option value="">Choose currency…</option>{listSupportedIsoCurrencies().map(item=><option key={item.code} value={item.code}>{item.code} — {item.name}</option>)}</select><small>{rate.trim()?"Choose the currency of this hourly rate.":"Needed only with an hourly rate."}</small></label>
      <input type="hidden" name="initial_valid_from" value={initialRateDate}/>
      <label className="wide">Notes<textarea name="note" rows={2} placeholder="Optional"/></label>
    </div></details>
    {status&&!status.ok?<p ref={errorRef} className="form-error wide" role="alert" tabIndex={-1}>{status.message}</p>:null}
    <div className="form-actions wide"><button className="primary-button" disabled={saving} aria-busy={saving||undefined} data-loading={saving?"true":undefined}>{saving?"Saving…":"Add aircraft"}</button></div>
  </form>;
}
