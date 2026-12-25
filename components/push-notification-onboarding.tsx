"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect,useState } from "react";
import { NavIcon } from "@/components/nav-icon";
import { enablePush,loadPushConfig,pushDeviceState,type PushConfig,type PushDeviceState } from "@/lib/push-client";

const DISMISS_KEY="flytally.push-onboarding.dismissed-until.v1";
const dismissForDays=(days:number)=>{try{localStorage.setItem(DISMISS_KEY,String(Date.now()+days*86400000))}catch{}};
const dismissed=()=>{try{return Number(localStorage.getItem(DISMISS_KEY)||0)>Date.now()}catch{return false}};
/** Nothing is being filled in or decided: no dialog is open and no form is on screen. */
const pageIsCalm=()=>!document.querySelector('[aria-modal="true"],dialog[open]')&&![...document.querySelectorAll("#main-content form")].some(form=>form.checkVisibility());

/**
 * Invitation to enable push alerts. It appears only on the dashboard, takes its own space at the end of
 * the page and never covers a form or a dialog. "Not now" silences it for 14 days, ignoring it for one.
 */
export function PushNotificationOnboarding(){
  const onDashboard=usePathname()==="/dashboard";
  const[config,setConfig]=useState<PushConfig|null>(null),[state,setState]=useState<PushDeviceState>("loading"),[calm,setCalm]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
  useEffect(()=>{
    if(!onDashboard||dismissed())return;
    let active=true;
    void Promise.all([loadPushConfig(),pushDeviceState()]).then(([loaded,device])=>{
      if(!active||!loaded?.configured)return;
      // Permission that is granted without a subscription means the pilot turned alerts off on this device.
      if(device!=="install-required"&&!(device==="available"&&Notification.permission==="default"))return;
      setConfig(loaded);setState(device);
    });
    return()=>{active=false;setConfig(null);setError("")};
  },[onDashboard]);
  useEffect(()=>{
    if(!config)return;
    const check=()=>setCalm(pageIsCalm());
    check();
    const observer=new MutationObserver(check);
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["open","hidden","aria-modal"]});
    return()=>{observer.disconnect();setCalm(false)};
  },[config]);
  const visible=onDashboard&&Boolean(config)&&calm;
  useEffect(()=>{if(visible)dismissForDays(1)},[visible]);
  if(!visible||!config)return null;
  const install=state==="install-required";
  const close=()=>{dismissForDays(14);setConfig(null)};
  const activate=async()=>{setBusy(true);setError("");try{await enablePush(config.publicKey);setConfig(null);try{localStorage.removeItem(DISMISS_KEY)}catch{}}catch(reason){setError(reason instanceof Error?reason.message:"Notifications could not be enabled.");setState(await pushDeviceState())}finally{setBusy(false)}};
  return <section className="push-onboarding" aria-label="Enable FlyTally notifications">
    <button className="push-onboarding-close" type="button" onClick={close} aria-label="Not now"><NavIcon name="close"/></button>
    <div className="push-onboarding-icon" aria-hidden="true"><NavIcon name="notifications"/></div>
    <div className="push-onboarding-copy"><p className="eyebrow">STAY UP TO DATE</p><strong>{install?"Get alerts on your iPhone":"Never miss an important flying deadline"}</strong><p>{install?"Add FlyTally to your Home Screen first. Then FlyTally can alert you about recency, licences and requests even when the app is closed.":"FlyTally can alert you when recency, a licence, rating or medical needs attention — and when another pilot sends you something."}</p>{error?<small className="form-error" role="alert">{error}</small>:null}</div>
    <div className="push-onboarding-actions">{install?<Link className="primary-button" href="/profile" onClick={close}>Open setup</Link>:<button className="primary-button" type="button" disabled={busy} aria-busy={busy||undefined} data-loading={busy?"true":undefined} onClick={()=>void activate()}>{busy?"Enabling…":"Enable notifications"}</button>}<button className="secondary-button" type="button" onClick={close}>Not now</button></div>
  </section>;
}
