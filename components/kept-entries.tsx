"use client";

import Link from "next/link";
import { useEffect,useState } from "react";
import { keptDrafts,useDraftUser } from "@/components/form-draft";
import { draftForm,type StoredDraft } from "@/lib/form-draft";
import { draftPlace } from "@/lib/form-draft-names";

export const keptEntryText=(draft:StoredDraft)=>`${draftPlace(draftForm(draft)).title} (${new Date(draft.savedAt).toLocaleString("en-GB",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})})`;

/** Every unsaved entry on this device, also one whose record no longer exists and therefore has no form. */
export function KeptEntries(){
  const userId=useDraftUser(),[entries,setEntries]=useState<StoredDraft[]>([]);
  useEffect(()=>setEntries(keptDrafts(userId)),[userId]);
  if(!entries.length)return null;
  const discard=(draft:StoredDraft)=>{try{localStorage.removeItem(draft.key)}catch{/* It is gone. */}setEntries(current=>current.filter(item=>item.key!==draft.key))};
  return <section className="panel" aria-labelledby="kept-entries-title" data-kept-entries>
    <h2 id="kept-entries-title">Unsaved entries on this device</h2>
    <p className="muted">They are deleted after 7 days, when you sign out, or when you discard them.</p>
    <ul>{entries.map(draft=><li key={draft.key}><span>{keptEntryText(draft)}</span><div className="form-actions"><Link className="secondary-button" href={draftPlace(draftForm(draft)).href}>Open</Link><button type="button" className="secondary-button" aria-label={`Discard ${keptEntryText(draft)}`} onClick={()=>discard(draft)}>Discard</button></div></li>)}</ul>
  </section>;
}
