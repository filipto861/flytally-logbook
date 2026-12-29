import { AddFlight } from "@/components/add-flight";
import { DashboardRoute } from "@/components/dashboard-route";
import Link from "next/link";
import { formatDuration,type DashboardOverviewData } from "@/lib/data/dashboard";
import { formatDateOnly } from "@/lib/display-format";
import { buildCredentialOverview,partitionCredentialDocuments,type DashboardLicenceSummary,type DashboardQualificationSummary,type DashboardDocumentSummary } from "@/lib/dashboard-credential-overview";
import type { DashboardPassengerIndicator } from "@/lib/dashboard-passenger-overview";
import type { DashboardLaplIndicator } from "@/lib/dashboard-lapl-overview";
import { dashboardRecencyView } from "@/lib/recency-status-view";
import type { RecencySnapshot } from "@/lib/recency-service";
import type { DashboardPaceView } from "@/lib/dashboard-pace";
import { DashboardPace } from "@/components/dashboard-pace";
import { PushNotificationOnboarding } from "@/components/push-notification-onboarding";
import { GettingStarted } from "@/components/getting-started";
import type { GettingStartedStep } from "@/lib/getting-started";

const numberLabel=(value:number,singular:string,plural:string)=>`${value} ${value===1?singular:plural}`;

export function DashboardEditorial({data,recencySnapshot,actionCount,attentionCount,pace,licences,qualifications,documents,passengerRecency,laplRecency,gettingStarted,asOf}:{data:DashboardOverviewData;recencySnapshot:RecencySnapshot|null;actionCount:number;attentionCount:number;pace:DashboardPaceView;licences:DashboardLicenceSummary[];qualifications:DashboardQualificationSummary[];documents:DashboardDocumentSummary[];passengerRecency:DashboardPassengerIndicator[];laplRecency:DashboardLaplIndicator|null;gettingStarted:GettingStartedStep[];asOf:string}){
  const flight=data.lastFlight;
  // The persisted snapshot is historical evidence, never a live privilege determination.
  // "not-evaluated" stays neutral: no rule was checked, so it is neither OK nor a problem.
  // "attention" covers incomplete evidence too: it must NOT be relabelled "Not current".
  const{tone:recencyTone,headline:recencyHeadline}=dashboardRecencyView(recencySnapshot?.status);
  const credentialOverview=buildCredentialOverview({licences,qualifications,documents,asOf,laplRecency});
  const laplRatingStatus=["CURRENT","NOT CURRENT","UNVERIFIED"].includes(credentialOverview.ratings.status);
  const groups=partitionCredentialDocuments(documents);
  const names=(values:string[])=>[...new Set(values.filter(Boolean))].slice(0,2).join(", ");
  // Only surface dates for fixed expiries. Stored recency dates never confer a privilege.
  const fixedDates=(records:{validityMode:string;validUntil:string;licenceType:string}[])=>
    records.filter(row=>row.validityMode==="date"&&!/^LAPL\(/i.test(row.licenceType)).map(row=>row.validUntil);
  const credentialCategories=[
    {label:"LICENCES",dates:fixedDates(licences),subtitle:names(licences.map(l=>l.licenceType)),href:"/credentials?view=licences",summary:credentialOverview.licences},
    {label:"RATINGS",dates:fixedDates(qualifications),subtitle:laplRatingStatus?"LAPL(A) · FCL.140.A":names(qualifications.map(q=>q.qualificationType)),href:laplRatingStatus?"/credentials?view=recency":"/credentials?view=licences",summary:credentialOverview.ratings},
    {label:"DOCUMENTS",dates:groups.documents.map(d=>d.expiryDate),subtitle:groups.documents.length===1?groups.documents[0].label:"",href:"/credentials?view=documents",summary:credentialOverview.documents},
    {label:"MEDICAL",dates:groups.medical.map(d=>d.expiryDate),subtitle:groups.medical.length===1?groups.medical[0].label:"",href:"/credentials?view=documents",summary:credentialOverview.medical},
  ];
  const statusText=(status:string)=>status==="CURRENT"?"Current":status==="NOT CURRENT"?"Not current":status==="UNVERIFIED"?"Unverified":status;
  const fullDate=new Intl.DateTimeFormat("en-GB",{dateStyle:"full",timeZone:"UTC"});
  const shortDate=new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
  const displayDate=(day:string)=>{
    const date=new Date(day+"T00:00:00Z");
    return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day?shortDate.format(date):formatDateOnly(day);
  };
  const credentialText=(category:typeof credentialCategories[number])=>{
    const {summary,dates}=category;
    if(summary.status!=="No date alerts")return statusText(summary.status);
    const date=dates.filter(day=>day&&day!=="9999-12-31").sort()[0];
    if(date)return (summary.count>1?"Next expiry ":"Expires ")+displayDate(date);
    if(category.label==="LICENCES"&&licences.every(l=>l.validityMode==="unlimited"||/^LAPL\([AH]\)$/i.test(l.licenceType)))return "No expiry";
    return summary.status;
  };
  const local=flight?.departure&&flight.arrival===flight.departure;
  return <div className="d1v11-page">
    <header className="d1v11-mast">
      <div><h1 aria-label="Flight overview.">Overview</h1><time dateTime={asOf}>{fullDate.format(new Date(asOf+"T00:00:00Z"))}</time></div>
      <AddFlight/>
    </header>
    {!flight&&<GettingStarted steps={gettingStarted}/>}
    <div className="d1v11-columns">
      <DashboardPace pace={pace} allTime={{total:data.total.minutes,ull:data.ull.minutes,easa:data.easa.minutes}} safetyMinutes={data.safetyMinutes} safetyFlights={data.safetyFlights}/>
      {flight&&<section className="ft-last-flight" aria-label="Last flight">
        <div className="ov-heading"><h2>Last flight</h2><Link href="/flights">Logbook</Link></div>
        <DashboardRoute {...flight}/>
        <Link className="d1v11-latest" href={`/flights/${flight.id}`}>
          <div><strong>{flight.departure||"—"}{local?<span> · Local flight</span>:<> <span>→</span> {flight.arrival||"—"}</>}</strong>
            <small>{flight.registration||"No registration"}</small></div>
          <time dateTime={flight.date}>{displayDate(flight.date)}</time>
        </Link>
      </section>}
      <PushNotificationOnboarding/>
      <section className="d1v11-summary" aria-label="Flying summary">
        <details>
          <summary>Flight breakdown</summary>
          {([["total","All flights"],["ull","ULL"],["easa","EASA"]] as const).map(([key,title])=>
            <div className="ov-breakdown" key={key}><span>{title}<small>{numberLabel(data[key].flights,"flight","flights")} · {numberLabel(data[key].landings,"landing","landings")}</small></span><b>{formatDuration(data[key].minutes)}</b></div>)}
          {data.safetyFlights>0&&<p className="muted">Total includes {numberLabel(data.safetyFlights,"safety pilot flight","safety pilot flights")} · {formatDuration(data.safetyMinutes)} on Overview only.</p>}
          {pace.comparisons&&<details><summary>Compare years</summary>
            {(["total","ull","easa"] as const).map(key=>{
              const comparison=pace.comparisons![key];
              return <div key={key} className="ov-breakdown"><span>{key==="total"?"All flights":key.toUpperCase()}<small>{comparison.currentRange} · {formatDuration(comparison.currentMinutes)}<br/>{comparison.previousRange} · {formatDuration(comparison.previousMinutes)}</small></span>
                <b>{comparison.percentChange===null?"—":`${comparison.percentChange>0?"+":""}${comparison.percentChange}%`}</b></div>;
            })}
          </details>}
        </details>
        <Link href="/statistics?period=all&section=overview">Statistics</Link>
      </section>
      <section className={`d1v11-recency d1v11-recency--${recencyTone}`} aria-labelledby="d1v11-recency-title">
        <div className="d1v11-passenger-overview" role="group" aria-label="Passenger recency, recorded flight evidence">
          <Link className="ov-heading" href="/credentials?view=recency" aria-label="PASSENGER RECENCY · Details">
            <h2 id="d1v11-recency-title">Recency</h2><span>Details</span>
          </Link>
          {passengerRecency.length?passengerRecency.map(item=>{
            const night=item.label.endsWith(" · Night");
            return <Link key={item.key} className="d1v11-passenger-row" href="/credentials?view=recency">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                {night?<path d="M21 14A9 9 0 0 1 10 3a9.2 9.2 0 1 0 11 11Z"/>:<><circle cx="12" cy="12" r="4.25"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>}
              </svg>
              <span>Passengers by {night?"night":"day"}<small>{item.label.replace(/ · (Day|Night)$/,"")}</small></span>
              <span className="ov-result">
                <span data-tone={item.dueSoon?"warning":item.tone}>{statusText(item.status)}{item.dueSoon?" · Due soon":""}</span>
                {item.ratingIssue?<small>{item.ratingIssue}</small>:item.until?<small title={`Recorded through ${formatDateOnly(item.until)}`}>Through {displayDate(item.until)}</small>:null}
              </span>
            </Link>;
          }):<p className="muted">No SEP/TMG passenger assessment available</p>}
        </div>
        <div className="d1v11-credential-overview" role="group" aria-label="Recorded credentials overview">
          <div className="ov-heading"><h2>Licences &amp; medical</h2><Link href="/credentials">View all</Link></div>
          {credentialCategories.map(category=>
            <Link key={category.label} className="d1v11-credential-row" href={category.href}>
              <span><span className="ov-name">{category.label}</span>
                {category.subtitle&&category.subtitle.toUpperCase()!==category.label&&<small>{category.subtitle}</small>}
              </span>
              <span className="ov-result">
                <span data-tone={category.summary.tone}>{credentialText(category)}</span>
                {category.summary.reviewCount>0&&<small>{category.summary.reviewCount} to review</small>}
                {category.label==="RATINGS"&&laplRatingStatus&&laplRecency?.status==="CURRENT"&&laplRecency.forecastDate&&<small>Next change {displayDate(laplRecency.forecastDate)}</small>}
                {category.label==="RATINGS"&&!laplRatingStatus&&laplRecency&&<small>LAPL(A) · {statusText(laplRecency.status)}</small>}
              </span>
            </Link>)}
        </div>
        <Link className="d1v11-recency-primary" href="/credentials">
          <span><i className="d1v11-recency-marker" aria-hidden="true"/>{recencySnapshot?recencyHeadline:"No previous check"}</span>
          {recencySnapshot&&<span>{formatDateOnly(recencySnapshot.generatedAt.slice(0,10))}</span>}
        </Link>
        <details className="ov-evidence"><summary>Recorded evidence only</summary>
          <p>Forecasts assume no new qualifying flights. These records do not authorize a flight.</p>
          {credentialCategories.map(category=><div key={category.label} className="ov-breakdown"><span className="ov-name">{category.label}</span><span>{category.summary.count} recorded</span></div>)}
        </details>
        {(attentionCount>0||actionCount>0)&&<div className="d1v11-attention" aria-label="Items requiring attention">
          {attentionCount>0&&<Link href="/flights/needs-attention">{numberLabel(attentionCount,"flight needs","flights need")} review →</Link>}
          {actionCount>0&&<Link href="/actions">{numberLabel(actionCount,"pending action","pending actions")} →</Link>}
        </div>}
      </section>
    </div>
    {flight&&<GettingStarted steps={gettingStarted}/>}
  </div>;
}
