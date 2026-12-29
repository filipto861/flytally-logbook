import { KeptEntries } from "@/components/kept-entries";
import { AddFlight } from "@/components/add-flight";
import Link from "next/link";
import { requireUser } from "@/lib/auth/require-user";
import { formatDuration } from "@/lib/data/dashboard";
import { aircraftCategoryCapabilities } from "@/lib/aircraft-category";
import { FlightWorkspaceNav } from "@/components/flight-workspace-nav";
import { getFlightFilterOptionsFast as getFlightFilterOptions,getFlightsPageFast as getFlightsPage,type FlightListRow } from "@/lib/data/flights-fast";
import { formatDateOnly } from "@/lib/display-format";
import { RecencyRefreshNote } from "@/components/recency-refresh-note";
import { getCatalogAirport } from "@/lib/airport-catalog";
import { parseOptionalBilling } from "@/lib/billing";
import { calculateSupportedCurrencyFlightCost,supportedIsoCurrency } from "@/lib/iso4217-currency-registry";
import { formatMoneyAmount } from "@/lib/monetary-amount";
import { presentFlightCostSummary } from "@/lib/flight-cost-summary";

export const metadata={title:"Flights | FlyTally"};

type Params={page?:string;size?:string;q?:string;category?:string;evidence?:string;role?:string;registration?:string;aircraftClass?:string;airport?:string;route?:string;routePair?:string;gps?:string;year?:string;sort?:string;from?:string;to?:string;status?:string;workflow?:string;voided?:string;audit?:string;recency?:string};
type FilterKey=keyof Params;

// Display-only guards; keep the canonical persisted BLOCK/AIR calculations untouched.
const flightClockPattern=/^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const hasCompleteClockPair=(start:string|undefined,end:string|undefined)=>typeof start==="string"&&typeof end==="string"&&flightClockPattern.test(start)&&flightClockPattern.test(end);
// Small self-hosted 2x atlas avoids missing emoji flag glyphs and Windows letter badges.
// Display only source-backed airport ISO countries with a corresponding local atlas tile.
const supportedFlagCountries=new Set("AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CP CR CU CV CW CX CY CZ DE DG DJ DK DM DO DZ EC EE EG EH ER ES ET EU FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU IC ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PC PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM UN US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW".split(" "));
const airportFlag=(ident:string):{country:string;offset:string}|null=>{
  const country=getCatalogAirport(ident)?.country?.trim().toUpperCase()??"";
  if(!/^[A-Z]{2}$/.test(country)||country==="ZZ"||country==="XX"||!supportedFlagCountries.has(country))return null;
  // 26 columns by second letter, 26 rows by first; 18 x 13.5 CSS pixels per tile.
  const x=(country.charCodeAt(1)-65)*18,y=(country.charCodeAt(0)-65)*13.5;
  return{country,offset:"-"+x+"px -"+y+"px"};
};

function href(params:Params,changes:Params){const out=new URLSearchParams();for(const [key,value] of Object.entries({...params,...changes}))if(value)out.set(key,value);const query=out.toString();return `/flights${query?`?${query}`:""}`;}
function detailHref(id:number,params:Params){const out=new URLSearchParams();for(const [key,value] of Object.entries(params))if(value&&key!=="page"&&key!=="size")out.set(key,value);const query=out.toString();return `/flights/${id}${query?`?${query}`:""}`;}
function pageLinks(current:number,pages:number){const visible=new Set([1,pages,current-2,current-1,current,current+1,current+2].filter(value=>value>=1&&value<=pages)),sorted=[...visible].sort((a,b)=>a-b),out:Array<number|string>=[];for(const value of sorted){const previous=out.at(-1);if(typeof previous==="number"&&value-previous>1)out.push(`gap-${previous}-${value}`);out.push(value)}return out}
function Pagination({params,page,pages,total,all,showTotal=false}:{params:Params;page:number;pages:number;total:number;all:boolean;showTotal?:boolean}){return <nav className="pagination" aria-label="Flight pages">{showTotal?<span>{total} records</span>:null}{all?<strong>All records</strong>:<>{page<=1?<span className="pagination-disabled" aria-hidden="true">←</span>:<Link aria-label="Previous page" href={href(params,{page:String(page-1)})}>←</Link>}<div className="page-number-list">{pageLinks(page,pages).map(item=>typeof item==="number"?<Link key={item} aria-current={item===page?"page":undefined} href={href(params,{page:String(item)})}>{item}</Link>:<span key={item}>…</span>)}</div>{page>=pages?<span className="pagination-disabled" aria-hidden="true">→</span>:<Link aria-label="Next page" href={href(params,{page:String(page+1)})}>→</Link>}</>}</nav>}
const recordStatus=(flight:FlightListRow)=>{const revision=Math.max(1,Number(flight.record_revision||1));if(flight.certified_at)return{label:`Certified R${revision}`,tone:"certified",help:"Official locked logbook record"};if(revision>1&&flight.correction_reason)return{label:`Correction R${revision}`,tone:"correction",help:"Correction draft created from a certified record"};if(flight.locked_at)return{label:"Locked",tone:"locked",help:"Locked record"};return{label:"Draft",tone:"draft",help:"Editable record not yet certified"}};
const workflowStatus=(flight:FlightListRow)=>{if(flight.received_shared>0)return{label:"Shared with me",tone:"received",help:"This is your own record created from a shared flight."};if(flight.pending_shared>0)return{label:flight.pending_shared>1?`${flight.pending_shared} waiting`:"Waiting for response",tone:"waiting",help:flight.accepted_shared>0?`${flight.pending_shared} participant request(s) waiting; ${flight.accepted_shared} already accepted.`:"A participant or instructor still needs to respond."};if(flight.accepted_shared>0)return{label:flight.accepted_shared>1?`Shared · ${flight.accepted_shared}`:"Shared",tone:"shared",help:"One or more participants accepted this flight."};return null};
const labels:Partial<Record<FilterKey,string>>={q:"Search",category:"Category",year:"Year",evidence:"Logbook",role:"Role",aircraftClass:"Class",registration:"Aircraft",airport:"Airport",route:"Route",routePair:"Route",gps:"GPS",from:"From",to:"To",sort:"Sort",status:"Record",workflow:"Sharing"};
const sortLabels:Record<string,string>={oldest:"Oldest",longest:"Longest BLOCK",gps:"Longest GPS track"};
const statusLabels:Record<string,string>={draft:"Draft",certified:"Certified",correction:"Correction",locked:"Locked"};
const workflowLabels:Record<string,string>={waiting:"Waiting for response",shared:"Shared / accepted",received:"Shared with me",none:"Not shared"};
const categoryLabels:Record<string,string>={AEROPLANE:"Aeroplane",ULL:"ULL",SAILPLANE:"Sailplane",HELICOPTER:"Helicopter",BALLOON:"Balloon",OTHER:"Other"};
const categoryTabs=["","AEROPLANE","ULL","SAILPLANE","HELICOPTER","BALLOON"] as const;
const filterValue=(key:FilterKey,value:string)=>key==="category"?(categoryLabels[value]||value):key==="gps"?(value==="with"?"With GPS":"Without GPS"):key==="routePair"?value.replace("↔"," ↔ "):key==="route"?value.replace("→"," → "):key==="sort"?(sortLabels[value]||value):key==="status"?(statusLabels[value]||value):key==="workflow"?(workflowLabels[value]||value):value;
function HiddenParams({params,exclude}:{params:Params;exclude:FilterKey[]}){return <>{Object.entries(params).map(([key,value])=>value&&!exclude.includes(key as FilterKey)?<input key={key} type="hidden" name={key} value={value}/>:null)}</>}

const displayedFlightCost=(flight:FlightListRow):{value:string;description:string}=>{const billing=parseOptionalBilling(flight.billing_basis);if(billing.error)return{value:"Unavailable",description:"Billing needs configuration"};if(!billing.settings)return{value:"—",description:"Not tracked"};const code=flight.price_currency_code,units=flight.price_currency_minor_units,decimal=flight.price_per_hour_decimal,hasMetadata=[code,units,decimal].some(value=>value!==null&&value!==undefined&&value!=="");if(hasMetadata){const currency=supportedIsoCurrency(code);if(!currency||units===null||units===undefined||Number(units)!==currency.minorUnits||typeof decimal!=="string")return{value:"Unavailable",description:"Currency metadata needs configuration"};const minutes=billing.settings.basis==="AIR"?flight.air_minutes:flight.block_minutes,result=calculateSupportedCurrencyFlightCost(decimal,minutes,billing.settings.share,currency.code);return result.ok?{value:formatMoneyAmount(result.money)??"Unavailable",description:flight.billing_basis||""}:{value:"Unavailable",description:"Rate calculation needs review"}}return flight.price_per_hour&&flight.price_per_hour>0?{value:Math.round(flight.calculated_price).toLocaleString("en-GB"),description:"Currency unknown"}:{value:"—",description:"Rate unavailable"}};
export default async function FlightsPage({searchParams}:{searchParams:Promise<Params>}){
  const session=await requireUser(),rawParams=await searchParams,{voided,audit,recency,...rawFilters}=rawParams,params=rawFilters.sort==="cost"?{...rawFilters,sort:"newest"}:rawFilters;
  const all=params.size==="all",filters={...params,page:Number(params.page||1),size:all?5000:Number(params.size||50)};
  const [result,options]=await Promise.all([getFlightsPage(session.userId,filters),getFlightFilterOptions(session.userId)]),pages=Math.max(1,Math.ceil(result.total/result.size));
  const activeFilters=(Object.entries(params) as Array<[FilterKey,string|undefined]>).filter(([key,value])=>Boolean(value)&&!(["page","size"] as FilterKey[]).includes(key)&&!(key==="sort"&&value==="newest"));
  const advancedActive=activeFilters.filter(([key])=>key!=="q"&&key!=="category").length;
  const auxiliary=result.summary.auxiliaryFlights;
  const costSummary=presentFlightCostSummary(result.costSummarySource.buckets,result.total,result.costSummarySource.notTracked,result.costSummarySource.unknown,result.costSummarySource.invalid);
  return <div className="ui-page-stack" data-n2-layout="flights">
    <header className="page-header"><div><p className="eyebrow">LOGBOOK</p><h1>Flights</h1></div><AddFlight/></header>
    <KeptEntries/>

    <FlightWorkspaceNav active="flights"/>

    {voided==="1"?<div className="form-success certified-void-success" role="status"><span>Certified flight removed from the active logbook. It no longer contributes to totals, statistics, exports or recency.</span>{Number(audit)>0?<Link href={`/audit/voided-flights/${Number(audit)}`}>View permanent audit record</Link>:null}</div>:null}
    <RecencyRefreshNote recency={recency}/>

    <section className="flight-finder" aria-label="Find a flight">
      <form method="get" className="flight-search-form">
        <HiddenParams params={params} exclude={["q","page"]}/>
        <label htmlFor="flight-search">Find a flight</label>
        <div><input id="flight-search" name="q" defaultValue={params.q} placeholder="Aircraft, airport, pilot…"/><button className="primary-button">Search</button></div>
      </form>
      <details className="advanced-flight-filters" open={advancedActive>0}>
        <summary><span>Advanced filters</span><small>{advancedActive?`${advancedActive} active`:"Record, sharing, aircraft, route and more"}</small></summary>
        <form method="get"><HiddenParams params={params} exclude={["page","year","evidence","role","aircraftClass","registration","airport","route","gps","sort","from","to","status","workflow"]}/><div className="filter-grid">
          <label>Record<select name="status" defaultValue={params.status||""}><option value="">All</option><option value="draft">Draft</option><option value="certified">Certified</option><option value="correction">Correction</option><option value="locked">Locked</option></select></label>
          <label>Sharing<select name="workflow" defaultValue={params.workflow||""}><option value="">All</option><option value="waiting">Waiting for response</option><option value="shared">Shared / accepted</option><option value="received">Shared with me</option><option value="none">Not shared</option></select></label>
          <label>Year<select name="year" defaultValue={params.year||""}><option value="">All</option>{options.years.map(value=><option key={value}>{value}</option>)}</select></label>
          <label>Logbook<select name="evidence" defaultValue={params.evidence||""}><option value="">All</option>{options.evidence.map(value=><option key={value}>{value}</option>)}</select></label>
          <label>Role<select name="role" defaultValue={params.role||""}><option value="">All</option>{options.roles.map(value=><option key={value}>{value}</option>)}</select></label>
          <label>Class<select name="aircraftClass" defaultValue={params.aircraftClass||""}><option value="">All</option>{options.classes.map(value=><option key={value}>{value}</option>)}</select></label>
          <label>Aircraft<select name="registration" defaultValue={params.registration||""}><option value="">All</option>{options.registrations.map(value=><option key={value}>{value}</option>)}</select></label>
          <label>Airport<select name="airport" defaultValue={params.airport||""}><option value="">All</option>{options.airports.map(value=><option key={value}>{value}</option>)}</select></label>
          <label>Route<select name="route" defaultValue={params.route||""}><option value="">All</option>{options.routes.map(value=><option key={value}>{value.replace("→"," → ")}</option>)}</select></label>
          <label>GPS<select name="gps" defaultValue={params.gps||""}><option value="">All</option><option value="with">With GPS</option><option value="without">Without GPS</option></select></label>
          <label>Sort<select name="sort" defaultValue={params.sort||"newest"}><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="longest">Longest BLOCK</option><option value="gps">Longest GPS track</option></select></label>
          <label>From<input type="date" name="from" defaultValue={params.from}/></label><label>To<input type="date" name="to" defaultValue={params.to}/></label>
          <div className="filter-actions"><button className="primary-button">Show results</button><Link className="secondary-link" href={params.q||params.category?href({}, {q:params.q,category:params.category}):"/flights"}>Reset advanced</Link></div>
        </div></form>
      </details>
    </section>

    <nav className="period-control" aria-label="Logbook category">{categoryTabs.map(value=><Link key={value||"ALL"} className={(params.category||"")===value?"active":""} href={href(params,{category:value||undefined,page:"1"})}>{value?categoryLabels[value]:"All"}</Link>)}</nav>

    {activeFilters.length?<nav className="active-filter-bar" aria-label="Active flight filters"><span>Showing:</span>{activeFilters.map(([key,value])=><Link key={key} title={`Remove ${labels[key]||key} filter`} href={href(params,{[key]:undefined,page:"1"})}><small>{labels[key]||key}</small>{filterValue(key,value!)} <b aria-hidden="true">×</b></Link>)}<Link className="clear-all-filters" href="/flights">Clear all</Link></nav>:null}

    <div className="flight-results-heading"><div><h2>{auxiliary?`${result.total} ${result.total===1?"record":"records"}`:result.total===1?"1 flight":`${result.total} flights`}</h2></div></div>
    <details className="ft-flight-totals">
      <summary>{activeFilters.length?"Filtered totals":"Logbook totals"} · {formatDuration(result.summary.loggedMinutes)}</summary>
    <section className="flight-summary"><div><span>Flights</span><strong>{result.summary.flights}</strong><small>{result.summary.tracks} GPS tracks</small></div><div><span>Logged time</span><strong>{formatDuration(result.summary.loggedMinutes)}</strong><small>{["SAILPLANE","BALLOON"].includes(params.category||"")?"AIR where available":"BLOCK for powered categories · AIR for Sailplane/Balloon"}</small></div><div><span>PIC</span><strong>{formatDuration(result.summary.picMinutes)}</strong></div><div><span>Cost</span><strong>{costSummary.headline}</strong><small>{costSummary.detail}</small></div><div><span>Landings</span><strong>{result.summary.landings}</strong><small>{result.summary.gpsKm.toFixed(0)} GPS km</small></div></section>
    {auxiliary?<p className="muted" data-auxiliary-records={auxiliary}>{auxiliary===1?"1 Safety Pilot, passenger or observer record":`${auxiliary} Safety Pilot, passenger or observer records`} ({formatDuration(result.summary.auxiliaryMinutes)}) {auxiliary===1?"is":"are"} listed but not counted in flights, logged time, PIC or landings. Cost and GPS cover every record shown.</p>:null}

    </details>
    <section className="table-panel flights-table">
      {result.rows.length?<><div className="list-toolbar"><div className="page-size-control"><span>Show</span>{[{label:"25",value:"25"},{label:"50",value:"50"},{label:"All",value:"all"}].map(option=><Link key={option.value} className={(all?option.value==="all":String(result.size)===option.value)?"active":""} href={href(params,{size:option.value,page:"1"})}>{option.label}</Link>)}</div><Pagination params={params} page={result.page} pages={pages} total={result.total} all={all}/></div><div className="table-scroll"><table><thead><tr><th>Flight</th><th>Route</th><th>BLOCK</th><th>AIR</th><th>Role / status</th><th>Landings</th><th>GPS</th><th>Cost</th></tr></thead><tbody>{result.rows.map(f=>{const cost=displayedFlightCost(f),status=recordStatus(f),workflow=workflowStatus(f),category=aircraftCategoryCapabilities({regulatoryCategory:f.regulatory_category,aircraftClass:f.aircraft_class,evidence:f.evidence}),flightHref=detailHref(f.id,params),blockKnown=hasCompleteClockPair(f.off_block,f.on_block),airKnown=hasCompleteClockPair(f.takeoff,f.landing),departureFlag=airportFlag(f.departure),arrivalFlag=airportFlag(f.arrival);return <tr key={f.id} className="flight-list-row" data-record-state={status.tone}><td data-label="Flight"><div className="flight-identity"><strong className="flight-date">{formatDateOnly(f.date)}</strong><strong className="flight-registration">{f.registration||"—"}</strong><small>{f.aircraft_type||f.evidence}</small><small>{category.label} · {category.regulatoryLabel}</small></div></td><td data-label="Route"><Link className="flight-route-link" href={flightHref} aria-label={`Open flight ${f.departure||"unknown"} to ${f.arrival||"unknown"}`}><strong className="flight-route-codes"><span>{departureFlag?<span className="flight-airport-flag" aria-hidden="true" title={`Country ${departureFlag.country}`} data-country={departureFlag.country} style={{backgroundPosition:departureFlag.offset}}/>:null}{f.departure||"—"}</span><span className="flight-route-arrow" aria-hidden="true">→</span><span>{f.arrival||"—"}{arrivalFlag?<span className="flight-airport-flag" aria-hidden="true" title={`Country ${arrivalFlag.country}`} data-country={arrivalFlag.country} style={{backgroundPosition:arrivalFlag.offset}}/>:null}</span></strong><span className="flight-open-cta">Open flight <b aria-hidden="true">→</b></span></Link><small>{f.task||""}</small></td><td data-label="BLOCK"><div className="flight-time-ledger" data-available={blockKnown}><strong>{blockKnown?formatDuration(f.block_minutes):"—"}</strong><small>{blockKnown?`${f.off_block}–${f.on_block}`:f.off_block||f.on_block?"Needs review":"Not recorded"}</small></div></td><td data-label="AIR"><div className="flight-time-ledger" data-available={airKnown}><strong>{airKnown?formatDuration(f.air_minutes):"—"}</strong><small>{airKnown?`${f.takeoff}–${f.landing}`:f.takeoff||f.landing?"Needs review":"Not recorded"}</small></div></td><td data-label="Role / status"><div className="flight-role-stack"><strong>{f.role||"—"}</strong><span className={`record-status ${status.tone}`} title={status.help}>{status.label}</span>{workflow?<span className={`workflow-status ${workflow.tone}`} title={workflow.help}>{workflow.label}</span>:null}<small>{f.evidence}</small></div></td><td data-label="Landings">{f.starts}</td><td data-label="GPS">{f.track_count?<Link className="gps-badge" title="GPS track attached" href={`${flightHref}${flightHref.includes("?")?"&":"?"}tab=gps`}>● {f.track_count}<small>{f.gps_km.toFixed(0)} km</small></Link>:<span className="muted">—</span>}</td><td data-label="Cost"><strong>{cost.value}</strong><small>{cost.description}</small></td></tr>})}</tbody></table></div><Pagination params={params} page={result.page} pages={pages} total={result.total} all={all} showTotal/></>:<div className="flight-empty-state"><span aria-hidden="true">⌕</span><h2>No flights found</h2><p>{activeFilters.length?"Remove one or more filters, or clear the search to see your flights.":"Add your first flight manually or import a GPS track."}</p><div>{activeFilters.length?<Link className="secondary-button" href="/flights">Clear filters</Link>:null}<AddFlight/></div></div>}
    </section>
  </div>;
}
