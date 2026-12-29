import Link from "next/link";
import { requireUser } from "@/lib/auth/require-user";
import { getAircraftOptions } from "@/lib/data/aircraft";
import { getAcceptedPicConnections } from "@/lib/flight-connected-crew";
import { getReview,listInbox,overlaps } from "@/lib/online/store";
import { enabledSources } from "@/lib/online/providers";
import { dayMs } from "@/lib/online/track";
import { KmlImportForm } from "@/components/kml-import-form";
import { PendingActionButton } from "@/components/pending-action-button";
import { detectTrackAirports,importKmlFlight } from "../actions";
import { changeInbox } from "./actions";
import { FlightPreview } from "./preview";
import { QuickAircraftForm } from "@/components/quick-aircraft-form";
import { getUserSaveableCalendarDefault } from "@/lib/data/user-calendar";
import { saveInboxAircraft } from "./actions";
import { Search } from "./search";
import styles from "./inbox.module.css";

const clock=(ms:number)=>new Date(ms).toISOString().slice(11,16);
const attribution=<small>Includes data from <a href="https://www.adsb.lol/">adsb.lol</a> under <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>. Aircraft lookup by <a href="https://www.adsbdb.com/">adsbdb</a> and <a href="https://github.com/wiedehopf/tar1090-db">tar1090-db</a>.</small>;

export default async function Inbox({searchParams}:{searchParams:Promise<{id?:string;rev?:string;part?:string;result?:string}>}){
  const {userId}=await requireUser(),params=await searchParams;
  const aircraft=await getAircraftOptions(userId);
  if(params.id){
    const review=await getReview(userId,params.id,Number(params.rev),Number(params.part));
    const matching=aircraft.filter(a=>a.registration===review?.track.registration);
    return <div className="ui-page-stack ft-entry">
      <Link href={review?"/flights/inbox?result="+review.track.id:"/flights/inbox"}>← Back to flights found</Link>
      {review?<>
        <header className="page-header"><div><p className="eyebrow">{review.track.source}</p><h1>Review {review.track.registration}</h1></div></header>
        {attribution}
        {matching.length?<KmlImportForm key={review.track.id+"-"+params.rev+"-"+params.part} action={importKmlFlight} airportAction={detectTrackAirports}
          aircraft={matching} online={review.track} picConnections={await getAcceptedPicConnections(userId)}/>:<section className={"panel "+styles.create}>
          <h2>Add {review.track.registration} to your fleet</h2>
          <p>{new Date(review.part.start).toISOString().slice(0,10)} · {clock(review.part.start)} – {clock(review.part.end)} UTC. Add the aircraft to continue to flight review.</p>
          <FlightPreview part={review.part}/>
          <QuickAircraftForm key={review.track.registration} fixedRegistration={review.track.registration} action={saveInboxAircraft} calendarDefault={await getUserSaveableCalendarDefault(userId)}/>
        </section>}
      </>:<p role="status">This suggestion has changed or expired. Open the inbox to see current tracks.</p>}
    </div>;
  }
  const result=typeof params.result==="string"&&/^\d{1,18}$/.test(params.result)?params.result:"";
  const {watches,days:all}=await listInbox(userId,result);
  const days=result?all.filter(row=>row.id===result):all;
  const found=result?days[0]:undefined;
  const address=watches.find(w=>w.registration===found?.registration)?.hex;
  const items=days.flatMap(day=>day.sections.map((part,index)=>({day,part,index,review:day.reviewed.find(r=>overlaps(r,part))})));
  const waiting=items.filter(item=>!item.review),history=items.filter(item=>item.review);
  const now=Date.now();
  function item({day,part,index,review}:typeof items[number]){
    return <li key={day.id+"-"+index}>
      <div><strong>{day.registration} · {day.day} · Flight {index+1}</strong>
        <p>{clock(part.start)} – {clock(part.end)} UTC · {Math.round((part.end-part.start)/60000)} min</p>
        <small>{part.sources.join(" + ")} · {part.count.toLocaleString("en")} points{part.gaps?" · "+part.gaps+" gaps over 1 min":""}</small></div>
      {review?.state==="added"?<span>Added</span>:<form action={changeInbox}>
        <input type="hidden" name="id" value={day.id}/><input type="hidden" name="revision" value={day.revision}/>
        <input type="hidden" name="index" value={index}/><input type="hidden" name="start" value={review?.start??""}/>
        <PendingActionButton className="secondary-button" name="op" value={review?"restore":"dismiss"}>{review?"Restore":"Dismiss"}</PendingActionButton>
        {!review?<Link prefetch={false} className="primary-link" href={`/flights/inbox?id=${day.id}&rev=${day.revision}&part=${index}`}>Review</Link>:null}
      </form>}
      {!review?<FlightPreview part={part}/>:null}
    </li>;
  }
  return <div className={"ui-page-stack "+styles.inbox}>
    <header className="page-header"><div><p className="eyebrow">Logbook</p><h1>Import ADS-B flights</h1></div><Link href="/flights">All flights</Link></header>
    <section className="panel">
      <h2>Find a recorded flight</h2>
      <p>Search by registration and UTC date. Only log flights you took part in.</p>
      <Search key={result} registration={found?.registration} day={found?.day} aircraft={aircraft.map(a=>({registration:a.registration,type:a.aircraft_type}))} today={new Date(now).toISOString().slice(0,10)} earliest={new Date(now-364*dayMs).toISOString().slice(0,10)}/>
      <small>{enabledSources(process.env).join(" · ")}. Coverage varies. Search today or yesterday for recent tracks. Older flights require an archive or historical data source.</small>
    </section>
    <section className="panel">
      <div className={styles.row}><h2>{found?found.registration+" · "+found.day:result?"Search expired":"Flight inbox"} · {waiting.length} to review</h2>
        {result?<Link href="/flights/inbox">All suggestions</Link>:null}</div>
      {found?<small role="status">{address?"ICAO "+address.toUpperCase()+" · ":""}{found.report}</small>:null}
      {waiting.length?<ul>{waiting.map(item)}</ul>:<p>{found&&!items.length?"No flights found for this aircraft and date.":"No pending flights."} If coverage is missing, <Link href="/flights/new?mode=gps">import a GPS file</Link> or <Link href="/flights/new">enter a flight manually</Link>.</p>}
      <small>Times show first and last observations. Green marks the start and orange the end. Airfields are estimates. Suggestions expire after 14 days.</small>
    </section>
    {history.length?<details className="panel"><summary>Added and dismissed · {history.length}</summary><ul>{history.map(item)}</ul></details>:null}
    {watches.length?<section className="panel">
      <h2>Aircraft searches</h2>
      <ul>{watches.map(w=><li key={w.id}><div>
        <strong>{w.registration} · {w.hex.toUpperCase()}</strong><p>{w.watching?"Daily checks":"One-time search"}</p><small>{w.report}</small>
      </div><form action={changeInbox}><input type="hidden" name="id" value={w.id}/><PendingActionButton name="op" value="disconnect" className="secondary-button">Disconnect</PendingActionButton></form></li>)}</ul>
      <small>Disconnecting stops checks and removes unsaved suggestions for this aircraft. Saved flights stay in your logbook.</small>
    </section>:null}
    {attribution}
  </div>;
}
