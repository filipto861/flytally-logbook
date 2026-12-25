"use client";

import Link from "next/link";
import { TRACK_FILE_MAX_BYTES } from "@/lib/track-upload";

/** Also shown when the server or the network refuses a request before a flight action could run, for example because it is too large. */
export default function FlightsError({reset}:{reset:()=>void}){
  return <section className="panel ui-page-stack" role="alert">
    <h1>This request was not completed</h1>
    <p>FlyTally has no confirmation that anything was saved. Check your flights before you send it again.</p>
    <p className="muted">If you were sending a GPS file, it may be too large. Files can be up to {TRACK_FILE_MAX_BYTES/1024/1024} MB. Export one flight instead of the whole log, or use a longer recording interval.</p>
    <div className="field-actions"><button className="primary-button" type="button" onClick={()=>reset()}>Start again</button><Link className="secondary-button" href="/flights">Check your flights</Link></div>
  </section>;
}
