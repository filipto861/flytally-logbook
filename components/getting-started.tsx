import Link from "next/link";
import { NavIcon } from "@/components/nav-icon";
import type { GettingStartedStep } from "@/lib/getting-started";

const STEPS:Record<GettingStartedStep["key"],{title:string;detail:string;links:{href:string;label:string}[]}>={
  aircraft:{title:"Add your aircraft",detail:"Each flight takes its logbook and class from the aircraft.",links:[{href:"/database",label:"Add aircraft"}]},
  flight:{title:"Log your first flight",detail:"Enter it by hand or import a GPS track. You can save a draft and certify it later.",links:[{href:"/flights/new",label:"Log flight"}]},
  licence:{title:"Add your licence and ratings",detail:"Recency is evaluated only from the licence and ratings you record. Add your medical to see when it expires.",links:[{href:"/credentials?view=licences",label:"Add licence"},{href:"/credentials?view=documents",label:"Add medical"}]},
};

export function GettingStarted({steps}:{steps:GettingStartedStep[]}){
  if(!steps.length)return null;
  const next=steps.find(step=>!step.done)?.key;
  return <section className="getting-started" aria-labelledby="getting-started-title">
    <header><h2 id="getting-started-title">Getting started</h2><span>{steps.filter(step=>step.done).length} of {steps.length} done</span></header>
    <ol>{steps.map((step,index)=>{const{title,detail,links}=STEPS[step.key];return <li key={step.key} data-step={step.key} data-done={step.done}>
      <span className="getting-started-mark" aria-hidden="true">{step.done?<NavIcon name="check"/>:index+1}</span>
      <div><strong>{title}</strong>{step.done?null:<small>{detail}</small>}</div>
      <div className="getting-started-actions">{step.done?<span>Done</span>:links.map((link,position)=><Link key={link.href} className={step.key===next&&!position?"primary-link":"secondary-button"} href={link.href}>{link.label}</Link>)}</div>
    </li>})}</ol>
  </section>;
}
