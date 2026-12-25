import "server-only";
import { sql } from "@/lib/db";
import { calculatedFlightPrice } from "@/lib/billing";
import { parseRoutePair } from "@/lib/route-filter";
import { measureServerTask } from "@/lib/performance";
import { getFlightNavigation,type FlightFilters,type FlightRow,type FlightsSummary } from "@/lib/data/flights";

export type FastFlightFilters=FlightFilters&{status?:string;workflow?:string};
export type FlightListRow=FlightRow&{pending_shared:number;accepted_shared:number;received_shared:number;workflow_state:string};

const n=(v:unknown)=>Number(v??0)||0,s=(v:unknown)=>String(v??"");
const arr=(v:unknown):string[]=>{if(Array.isArray(v))return v.map(String);if(typeof v==="string")try{const x=JSON.parse(v);return Array.isArray(x)?x.map(String):[]}catch{}return[]};
const mapRow=(r:Record<string,unknown>):FlightListRow=>{const row={...r,id:n(r.id),date:s(r.date),evidence:s(r.evidence),registration:s(r.registration),aircraft_type:s(r.aircraft_type),departure:s(r.departure),arrival:s(r.arrival),off_block:s(r.off_block),on_block:s(r.on_block),takeoff:s(r.takeoff),landing:s(r.landing),role:s(r.role),starts:n(r.starts),task:s(r.task),billing_basis:s(r.billing_basis),price_per_hour:n(r.price_per_hour),block_minutes:n(r.block_minutes),air_minutes:n(r.air_minutes),track_count:n(r.track_count),gps_km:n(r.gps_km),record_revision:Math.max(1,n(r.record_revision)||1),pending_shared:n(r.pending_shared),accepted_shared:n(r.accepted_shared),received_shared:n(r.received_shared),workflow_state:s(r.workflow_state)} as unknown as FlightListRow;return{...row,calculated_price:calculatedFlightPrice(row.price_per_hour,row.block_minutes,row.air_minutes,row.billing_basis)}};
const f=(filters:FastFlightFilters)=>{const p=parseRoutePair(filters.routePair),status=String(filters.status??"").trim().toLowerCase(),workflow=String(filters.workflow??"").trim().toLowerCase(),category=String(filters.category??"").trim().toUpperCase();return{rf:p?.from??null,rt:p?.to??null,q:filters.q?.trim()||null,e:filters.evidence?.trim()||null,r:filters.role?.trim()||null,reg:filters.registration?.trim()||null,c:filters.aircraftClass?.trim()||null,a:filters.airport?.trim()||null,route:filters.route?.trim()||null,g:filters.gps?.trim()||null,y:filters.year?.trim()||null,sort:filters.sort?.trim()==="cost"?"newest":filters.sort?.trim()||"newest",from:filters.from?.trim()||null,to:filters.to?.trim()||null,status:["draft","certified","correction","locked"].includes(status)?status:null,workflow:["waiting","shared","received","none"].includes(workflow)?workflow:null,category:["AEROPLANE","HELICOPTER","BALLOON","SAILPLANE","ULL","OTHER"].includes(category)?category:null};};

export async function getFlightsPageFast(userId:number,filters:FastFlightFilters){
 const page=Math.max(1,Math.floor(filters.page||1)),requested=Number(filters.size),size=requested===5000?5000:[25,50,100,200].includes(requested)?requested:50,offset=(page-1)*size,{rf,rt,q,e,r,reg,c,a,route,g,y,sort,from,to,status,workflow,category}=f(filters);
 const rows=await measureServerTask("flights-page",()=>sql`WITH
 track AS MATERIALIZED(SELECT flight_id,COUNT(*)::int track_count,COALESCE(SUM(distance_km),0) gps_km FROM flight_tracks WHERE user_id=${userId} GROUP BY flight_id),
 outbound AS MATERIALIZED(SELECT source_flight_id flight_id,COUNT(*) FILTER(WHERE status='pending')::int pending_shared,COUNT(*) FILTER(WHERE status='accepted')::int accepted_shared FROM flight_participations WHERE source_user_id=${userId} AND status IN ('pending','accepted') GROUP BY source_flight_id),
 received AS MATERIALIZED(SELECT participant_flight_id flight_id,COUNT(*)::int received_shared FROM flight_participations WHERE participant_user_id=${userId} AND participant_flight_id IS NOT NULL GROUP BY participant_flight_id),
 b AS MATERIALIZED(
  SELECT f.id,f.date::text date,f.evidence,f.registration,f.aircraft_type,f.aircraft_class,f.regulatory_category,
   CASE
    WHEN UPPER(TRIM(COALESCE(f.regulatory_category,''))) IN ('AEROPLANE','HELICOPTER','BALLOON','SAILPLANE','ULL','OTHER') THEN UPPER(TRIM(COALESCE(f.regulatory_category,'')))
    WHEN UPPER(COALESCE(f.aircraft_class,''))='ULL' OR UPPER(COALESCE(f.evidence,''))='ULL' THEN 'ULL'
    WHEN UPPER(COALESCE(f.aircraft_class,''))='GLIDER' THEN 'SAILPLANE'
    WHEN UPPER(COALESCE(f.aircraft_class,''))='HELICOPTER' THEN 'HELICOPTER'
    WHEN UPPER(COALESCE(f.aircraft_class,''))='BALLOON' THEN 'BALLOON'
    WHEN UPPER(COALESCE(f.aircraft_class,'')) IN ('SEP','TMG','MEP','SET') THEN 'AEROPLANE'
    ELSE 'OTHER' END resolved_category,f.departure,f.arrival,f.off_block,f.takeoff,f.landing,f.on_block,f.role,f.starts,f.landings_day,f.landings_night,f.task,f.billing_basis,f.price_per_hour,f.price_currency_code,f.price_currency_minor_units,f.price_per_hour_decimal::text price_per_hour_decimal,f.locked_at,f.certified_at,f.record_revision,f.correction_reason,f.pic_minutes,
   CASE WHEN f.off_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' AND f.on_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN MOD((split_part(f.on_block,':',1)::int*60+split_part(f.on_block,':',2)::int)-(split_part(f.off_block,':',1)::int*60+split_part(f.off_block,':',2)::int)+1440,1440) ELSE 0 END::int block_minutes,
   CASE WHEN f.takeoff~'^([01][0-9]|2[0-3]):[0-5][0-9]$' AND f.landing~'^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN MOD((split_part(f.landing,':',1)::int*60+split_part(f.landing,':',2)::int)-(split_part(f.takeoff,':',1)::int*60+split_part(f.takeoff,':',2)::int)+1440,1440) ELSE 0 END::int air_minutes,
   COALESCE(t.track_count,0)::int track_count,COALESCE(t.gps_km,0) gps_km,COALESCE(o.pending_shared,0)::int pending_shared,COALESCE(o.accepted_shared,0)::int accepted_shared,COALESCE(rc.received_shared,0)::int received_shared,
   CASE WHEN COALESCE(rc.received_shared,0)>0 THEN 'received' WHEN COALESCE(o.pending_shared,0)>0 THEN 'waiting' WHEN COALESCE(o.accepted_shared,0)>0 THEN 'shared' ELSE '' END workflow_state
  FROM flights f LEFT JOIN track t ON t.flight_id=f.id LEFT JOIN outbound o ON o.flight_id=f.id LEFT JOIN received rc ON rc.flight_id=f.id WHERE f.user_id=${userId}
   AND (${q}::text IS NULL OR concat_ws(' ',f.registration,f.aircraft_type,f.departure,f.arrival,f.role,f.evidence,f.commander,f.task,f.note) ILIKE '%'||${q}::text||'%')
   AND (${e}::text IS NULL OR UPPER(f.evidence)=UPPER(${e}::text)) AND (${r}::text IS NULL OR UPPER(f.role)=UPPER(${r}::text)) AND (${reg}::text IS NULL OR UPPER(f.registration)=UPPER(${reg}::text))
   AND (${from}::text IS NULL OR f.date::text>=${from}::text) AND (${to}::text IS NULL OR f.date::text<=${to}::text) AND (${c}::text IS NULL OR UPPER(f.aircraft_class)=UPPER(${c}::text))
   AND (${a}::text IS NULL OR UPPER(f.departure)=UPPER(${a}::text) OR UPPER(f.arrival)=UPPER(${a}::text)) AND (${route}::text IS NULL OR UPPER(CONCAT(f.departure,'→',f.arrival))=UPPER(${route}::text))
   AND (${rf}::text IS NULL OR (UPPER(f.departure)=UPPER(${rf}::text) AND UPPER(f.arrival)=UPPER(${rt}::text)) OR (UPPER(f.departure)=UPPER(${rt}::text) AND UPPER(f.arrival)=UPPER(${rf}::text)))
   AND (${y}::text IS NULL OR LEFT(f.date::text,4)=${y}::text) AND (${g}::text IS NULL OR (${g}='with' AND COALESCE(t.track_count,0)>0) OR (${g}='without' AND COALESCE(t.track_count,0)=0))
   AND (${status}::text IS NULL
    OR (${status}='certified' AND f.certified_at IS NOT NULL)
    OR (${status}='correction' AND f.certified_at IS NULL AND COALESCE(f.record_revision,1)>1 AND NULLIF(TRIM(COALESCE(f.correction_reason,'')),'') IS NOT NULL)
    OR (${status}='locked' AND f.certified_at IS NULL AND NOT(COALESCE(f.record_revision,1)>1 AND NULLIF(TRIM(COALESCE(f.correction_reason,'')),'') IS NOT NULL) AND f.locked_at IS NOT NULL)
    OR (${status}='draft' AND f.certified_at IS NULL AND NOT(COALESCE(f.record_revision,1)>1 AND NULLIF(TRIM(COALESCE(f.correction_reason,'')),'') IS NOT NULL) AND f.locked_at IS NULL))
   AND (${workflow}::text IS NULL
    OR (${workflow}='waiting' AND COALESCE(o.pending_shared,0)>0)
    OR (${workflow}='shared' AND COALESCE(o.accepted_shared,0)>0)
    OR (${workflow}='received' AND COALESCE(rc.received_shared,0)>0)
    OR (${workflow}='none' AND COALESCE(o.pending_shared,0)=0 AND COALESCE(o.accepted_shared,0)=0 AND COALESCE(rc.received_shared,0)=0))

 ),
 -- Logged time is defined once for every screen (docs/REGULATORY.md 1.6): AIR for Sailplane/Balloon when recorded,
 -- otherwise BLOCK, and nothing for Safety Pilot, passenger and observer records.
 scoped AS MATERIALIZED (SELECT b.*,UPPER(TRIM(COALESCE(role,''))) IN ('SAFETY PILOT','PAX','OBSERVER') auxiliary,
   CASE WHEN resolved_category IN ('SAILPLANE','BALLOON') AND air_minutes>0 THEN air_minutes ELSE block_minutes END::int logged_minutes,
   CASE WHEN COALESCE(landings_day,0)+COALESCE(landings_night,0)>0 THEN GREATEST(COALESCE(landings_day,0),0)+GREATEST(COALESCE(landings_night,0),0) ELSE GREATEST(COALESCE(starts,0),0) END::int logged_landings
  FROM b WHERE (${category}::text IS NULL OR resolved_category=${category}::text)),
 classified AS MATERIALIZED (
  SELECT scoped.*,CASE
   WHEN COALESCE(TRIM(billing_basis),'')='' THEN 'not_tracked'
   WHEN UPPER(TRIM(billing_basis)) !~ '^(BLOCK|AIR)(/([1-9]|1[0-9]|20))?$' THEN 'invalid'
   WHEN price_currency_code IS NULL AND price_currency_minor_units IS NULL AND price_per_hour_decimal IS NULL THEN 'unknown'
   WHEN price_currency_code IS NULL OR price_currency_minor_units IS NULL OR price_per_hour_decimal IS NULL THEN 'invalid'
   WHEN price_currency_code !~ '^[A-Z]{3}$' OR price_currency_minor_units NOT BETWEEN 0 AND 9 THEN 'invalid'
   WHEN price_per_hour_decimal::numeric<0 OR price_per_hour_decimal::numeric<>ROUND(price_per_hour_decimal::numeric,price_currency_minor_units) THEN 'invalid'
   WHEN UPPER(TRIM(billing_basis)) LIKE 'BLOCK%' AND
    (COALESCE(off_block,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR COALESCE(on_block,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN 'invalid'
   WHEN UPPER(TRIM(billing_basis)) LIKE 'AIR%' AND
    (COALESCE(takeoff,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR COALESCE(landing,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN 'invalid'
   ELSE 'known' END cost_state FROM scoped
 ),
 costed AS MATERIALIZED (
  SELECT classified.*,CASE WHEN cost_state='known' THEN ROUND(
   price_per_hour_decimal::numeric * (CASE WHEN UPPER(TRIM(billing_basis)) LIKE 'AIR%' THEN air_minutes ELSE block_minutes END)::numeric /
   (60::numeric * COALESCE(NULLIF(split_part(UPPER(TRIM(billing_basis)),'/',2),''),'1')::numeric),
   price_currency_minor_units) ELSE NULL END cost_exact FROM classified
 ),
 cost_totals AS (
  SELECT (SELECT COALESCE(jsonb_agg(jsonb_build_object('currency',g.price_currency_code,
   'minorUnits',g.price_currency_minor_units,'minor',g.total_minor,'flights',g.priced_count)
   ORDER BY g.price_currency_code,g.price_currency_minor_units),'[]'::jsonb)
   FROM (SELECT price_currency_code,price_currency_minor_units,COUNT(*)::int priced_count,
    TRUNC(SUM(cost_exact * POWER(10::numeric,price_currency_minor_units)))::text total_minor
    FROM costed WHERE cost_state='known' GROUP BY price_currency_code,price_currency_minor_units) g) summary_cost_groups,
   (SELECT COUNT(*)::int FROM costed WHERE cost_state='not_tracked') summary_cost_not_tracked,
   (SELECT COUNT(*)::int FROM costed WHERE cost_state='unknown') summary_cost_unknown,
   (SELECT COUNT(*)::int FROM costed WHERE cost_state='invalid') summary_cost_invalid
 )
 SELECT costed.*,cost_totals.summary_cost_groups,cost_totals.summary_cost_not_tracked,
 cost_totals.summary_cost_unknown,cost_totals.summary_cost_invalid,COUNT(*) OVER()::int total_count,COALESCE(SUM(CASE WHEN auxiliary THEN 0 ELSE block_minutes END) OVER(),0)::int summary_block,COALESCE(SUM(CASE WHEN auxiliary THEN 0 ELSE logged_minutes END) OVER(),0)::int summary_logged,COALESCE(SUM(CASE WHEN auxiliary THEN 0 WHEN COALESCE(pic_minutes,0)>0 THEN pic_minutes WHEN UPPER(TRIM(COALESCE(role,''))) IN ('PIC','SOLO','SPIC','PICUS','INSTRUKTOR','INSTRUCTOR','EXAMINER') THEN logged_minutes ELSE 0 END) OVER(),0)::int summary_pic,COALESCE(SUM(CASE WHEN auxiliary THEN 0 ELSE logged_landings END) OVER(),0)::int summary_landings,COALESCE(SUM(CASE WHEN auxiliary THEN 1 ELSE 0 END) OVER(),0)::int summary_auxiliary,COALESCE(SUM(CASE WHEN auxiliary THEN logged_minutes ELSE 0 END) OVER(),0)::int summary_auxiliary_minutes,COALESCE(SUM(track_count) OVER(),0)::int summary_tracks,COALESCE(SUM(gps_km) OVER(),0) summary_gps,COALESCE(SUM(GREATEST(COALESCE(price_per_hour,0),0)*(CASE WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'AIR%' THEN air_minutes WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'BLOCK%' THEN block_minutes ELSE 0 END)/60.0/(CASE WHEN split_part(UPPER(COALESCE(billing_basis,'')),'/',2)~'^[1-9][0-9]*$' AND split_part(UPPER(COALESCE(billing_basis,'')),'/',2)::int<=20 THEN split_part(UPPER(billing_basis),'/',2)::numeric ELSE 1 END)) OVER(),0) summary_cost
 FROM costed CROSS JOIN cost_totals ORDER BY CASE WHEN ${sort}='oldest' THEN date END ASC,CASE WHEN ${sort}='longest' THEN block_minutes END DESC,CASE WHEN ${sort}='cost' THEN COALESCE(price_per_hour,0)*(CASE WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'AIR%' THEN air_minutes WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'BLOCK%' THEN block_minutes ELSE 0 END)/(CASE WHEN split_part(UPPER(COALESCE(billing_basis,'')),'/',2)~'^[1-9][0-9]*$' AND split_part(UPPER(COALESCE(billing_basis,'')),'/',2)::int<=20 THEN split_part(UPPER(billing_basis),'/',2)::numeric ELSE 1 END) END DESC,CASE WHEN ${sort}='gps' THEN gps_km END DESC,date DESC,off_block DESC NULLS LAST,id DESC LIMIT ${size} OFFSET ${offset}`,550) as Array<Record<string,unknown>>;
 const x=rows[0]??{};return{rows:rows.map(mapRow),total:n(x.total_count),page,size,summary:{flights:n(x.total_count)-n(x.summary_auxiliary),auxiliaryFlights:n(x.summary_auxiliary),auxiliaryMinutes:n(x.summary_auxiliary_minutes),blockMinutes:n(x.summary_block),loggedMinutes:n(x.summary_logged),picMinutes:n(x.summary_pic),landings:n(x.summary_landings),tracks:n(x.summary_tracks),gpsKm:n(x.summary_gps),cost:n(x.summary_cost)} satisfies FlightsSummary,costSummarySource:{buckets:x.summary_cost_groups??[],notTracked:n(x.summary_cost_not_tracked),unknown:n(x.summary_cost_unknown),invalid:n(x.summary_cost_invalid)}};
}

export async function getFlightFilterOptionsFast(userId:number){const rows=await measureServerTask("flight-filter-options",()=>sql`WITH b AS MATERIALIZED(SELECT UPPER(TRIM(COALESCE(registration,''))) registration,UPPER(TRIM(COALESCE(evidence,''))) evidence,UPPER(TRIM(COALESCE(role,''))) role,UPPER(TRIM(COALESCE(aircraft_class,''))) class,UPPER(TRIM(COALESCE(departure,''))) dep,UPPER(TRIM(COALESCE(arrival,''))) arr,date::text date FROM flights WHERE user_id=${userId}) SELECT COALESCE((SELECT jsonb_agg(v ORDER BY v) FROM(SELECT DISTINCT registration v FROM b WHERE registration<>'')x),'[]'::jsonb) registrations,COALESCE((SELECT jsonb_agg(v ORDER BY v) FROM(SELECT DISTINCT evidence v FROM b WHERE evidence<>'')x),'[]'::jsonb) evidence,COALESCE((SELECT jsonb_agg(v ORDER BY v) FROM(SELECT DISTINCT role v FROM b WHERE role<>'')x),'[]'::jsonb) roles,COALESCE((SELECT jsonb_agg(v ORDER BY v) FROM(SELECT DISTINCT class v FROM b WHERE class<>'')x),'[]'::jsonb) classes,COALESCE((SELECT jsonb_agg(v ORDER BY v) FROM(SELECT dep v FROM b WHERE dep<>'' UNION SELECT arr FROM b WHERE arr<>'')x),'[]'::jsonb) airports,COALESCE((SELECT jsonb_agg(v ORDER BY v) FROM(SELECT DISTINCT dep||'→'||arr v FROM b WHERE dep<>'' AND arr<>'')x),'[]'::jsonb) routes,COALESCE((SELECT jsonb_agg(v ORDER BY v DESC) FROM(SELECT DISTINCT LEFT(date,4) v FROM b WHERE LEFT(date,4)~'^[0-9]{4}$')x),'[]'::jsonb) years`,400) as Array<Record<string,unknown>>;const x=rows[0]??{};return{registrations:arr(x.registrations),evidence:arr(x.evidence),roles:arr(x.roles),classes:arr(x.classes),airports:arr(x.airports),routes:arr(x.routes),years:arr(x.years)}};

export async function getFlightDetailFast(userId:number,id:number){const rows=await measureServerTask("flight-detail-core",()=>sql`WITH t AS(SELECT flight_id,COUNT(*)::int track_count,COALESCE(SUM(distance_km),0) gps_km FROM flight_tracks WHERE user_id=${userId} AND flight_id=${id} GROUP BY flight_id) SELECT f.*,f.xmin::text row_xmin,u.display_name pilot_name,(SELECT NULLIF(TRIM(a.icao_type),'') FROM aircraft a WHERE a.user_id=f.user_id AND UPPER(TRIM(a.registration))=UPPER(TRIM(f.registration)) ORDER BY a.id DESC LIMIT 1) icao_type,(SELECT iu.display_name FROM instructor_flight_approvals ia JOIN users iu ON iu.id=ia.instructor_user_id WHERE ia.flight_id=f.id AND ia.record_revision=COALESCE(f.record_revision,1) AND ia.flight_hash=f.certification_hash AND ia.status='approved' LIMIT 1) instructor_approval_name,(SELECT ia.decided_at FROM instructor_flight_approvals ia WHERE ia.flight_id=f.id AND ia.record_revision=COALESCE(f.record_revision,1) AND ia.flight_hash=f.certification_hash AND ia.status='approved' LIMIT 1) instructor_approved_at,CASE WHEN f.off_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' AND f.on_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN MOD((split_part(f.on_block,':',1)::int*60+split_part(f.on_block,':',2)::int)-(split_part(f.off_block,':',1)::int*60+split_part(f.off_block,':',2)::int)+1440,1440) ELSE 0 END::int block_minutes,CASE WHEN f.takeoff~'^([01][0-9]|2[0-3]):[0-5][0-9]$' AND f.landing~'^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN MOD((split_part(f.landing,':',1)::int*60+split_part(f.landing,':',2)::int)-(split_part(f.takeoff,':',1)::int*60+split_part(f.takeoff,':',2)::int)+1440,1440) ELSE 0 END::int air_minutes,COALESCE(t.track_count,0)::int track_count,COALESCE(t.gps_km,0) gps_km FROM flights f JOIN users u ON u.id=f.user_id LEFT JOIN t ON t.flight_id=f.id WHERE f.user_id=${userId} AND f.id=${id} LIMIT 1`,400) as Array<Record<string,unknown>>;return rows[0]?mapRow(rows[0]):null}

export async function getFlightNavigationFast(userId:number,id:number,filters:FastFlightFilters={}){
 const v=f(filters),simple=!v.q&&!v.e&&!v.r&&!v.reg&&!v.c&&!v.a&&!v.route&&!v.rf&&!v.g&&!v.y&&!v.from&&!v.to&&!v.status&&!v.workflow&&!v.category&&v.sort==='newest';
 if(simple){const rows=await measureServerTask("flight-navigation",()=>sql`WITH o AS(SELECT id,LAG(id) OVER(ORDER BY date DESC,off_block DESC NULLS LAST,id DESC) previous_id,LEAD(id) OVER(ORDER BY date DESC,off_block DESC NULLS LAST,id DESC) next_id,ROW_NUMBER() OVER(ORDER BY date DESC,off_block DESC NULLS LAST,id DESC)::int position,COUNT(*) OVER()::int total FROM flights WHERE user_id=${userId}) SELECT * FROM o WHERE id=${id}`,350) as Array<Record<string,unknown>>;const x=rows[0]??{};return{previousId:x.previous_id?Number(x.previous_id):null,nextId:x.next_id?Number(x.next_id):null,position:n(x.position),total:n(x.total)}}
 if(!v.status&&!v.workflow&&!v.category)return getFlightNavigation(userId,id,filters);
 const {rf,rt,q,e,r,reg,c,a,route,g,y,sort,from,to,status,workflow,category}=v;
 const rows=await measureServerTask("flight-navigation-filtered",()=>sql`WITH
  track AS MATERIALIZED(SELECT flight_id,COUNT(*)::int track_count,COALESCE(SUM(distance_km),0) gps_km FROM flight_tracks WHERE user_id=${userId} GROUP BY flight_id),
  outbound AS MATERIALIZED(SELECT source_flight_id flight_id,COUNT(*) FILTER(WHERE status='pending')::int pending_shared,COUNT(*) FILTER(WHERE status='accepted')::int accepted_shared FROM flight_participations WHERE source_user_id=${userId} AND status IN ('pending','accepted') GROUP BY source_flight_id),
  received AS MATERIALIZED(SELECT participant_flight_id flight_id,COUNT(*)::int received_shared FROM flight_participations WHERE participant_user_id=${userId} AND participant_flight_id IS NOT NULL GROUP BY participant_flight_id),
  filtered AS(SELECT f.id,f.date::text date,f.off_block,f.price_per_hour,f.billing_basis,
   CASE
    WHEN UPPER(TRIM(COALESCE(f.regulatory_category,''))) IN ('AEROPLANE','HELICOPTER','BALLOON','SAILPLANE','ULL','OTHER') THEN UPPER(TRIM(COALESCE(f.regulatory_category,'')))
    WHEN UPPER(COALESCE(f.aircraft_class,''))='ULL' OR UPPER(COALESCE(f.evidence,''))='ULL' THEN 'ULL'
    WHEN UPPER(COALESCE(f.aircraft_class,''))='GLIDER' THEN 'SAILPLANE'
    WHEN UPPER(COALESCE(f.aircraft_class,''))='HELICOPTER' THEN 'HELICOPTER'
    WHEN UPPER(COALESCE(f.aircraft_class,''))='BALLOON' THEN 'BALLOON'
    WHEN UPPER(COALESCE(f.aircraft_class,'')) IN ('SEP','TMG','MEP','SET') THEN 'AEROPLANE'
    ELSE 'OTHER' END resolved_category,
   CASE WHEN f.off_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' AND f.on_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN MOD((split_part(f.on_block,':',1)::int*60+split_part(f.on_block,':',2)::int)-(split_part(f.off_block,':',1)::int*60+split_part(f.off_block,':',2)::int)+1440,1440) ELSE 0 END::int block_minutes,
   CASE WHEN f.takeoff~'^([01][0-9]|2[0-3]):[0-5][0-9]$' AND f.landing~'^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN MOD((split_part(f.landing,':',1)::int*60+split_part(f.landing,':',2)::int)-(split_part(f.takeoff,':',1)::int*60+split_part(f.takeoff,':',2)::int)+1440,1440) ELSE 0 END::int air_minutes,COALESCE(t.gps_km,0) gps_km
   FROM flights f LEFT JOIN track t ON t.flight_id=f.id LEFT JOIN outbound o ON o.flight_id=f.id LEFT JOIN received rc ON rc.flight_id=f.id WHERE f.user_id=${userId}
   AND (${q}::text IS NULL OR concat_ws(' ',f.registration,f.aircraft_type,f.departure,f.arrival,f.role,f.evidence,f.commander,f.task,f.note) ILIKE '%'||${q}::text||'%')
   AND (${e}::text IS NULL OR UPPER(f.evidence)=UPPER(${e}::text)) AND (${r}::text IS NULL OR UPPER(f.role)=UPPER(${r}::text)) AND (${reg}::text IS NULL OR UPPER(f.registration)=UPPER(${reg}::text))
   AND (${from}::text IS NULL OR f.date::text>=${from}::text) AND (${to}::text IS NULL OR f.date::text<=${to}::text) AND (${c}::text IS NULL OR UPPER(f.aircraft_class)=UPPER(${c}::text))
   AND (${a}::text IS NULL OR UPPER(f.departure)=UPPER(${a}::text) OR UPPER(f.arrival)=UPPER(${a}::text)) AND (${route}::text IS NULL OR UPPER(CONCAT(f.departure,'→',f.arrival))=UPPER(${route}::text))
   AND (${rf}::text IS NULL OR (UPPER(f.departure)=UPPER(${rf}::text) AND UPPER(f.arrival)=UPPER(${rt}::text)) OR (UPPER(f.departure)=UPPER(${rt}::text) AND UPPER(f.arrival)=UPPER(${rf}::text)))
   AND (${y}::text IS NULL OR LEFT(f.date::text,4)=${y}::text) AND (${g}::text IS NULL OR (${g}='with' AND COALESCE(t.track_count,0)>0) OR (${g}='without' AND COALESCE(t.track_count,0)=0))
   AND (${status}::text IS NULL OR (${status}='certified' AND f.certified_at IS NOT NULL) OR (${status}='correction' AND f.certified_at IS NULL AND COALESCE(f.record_revision,1)>1 AND NULLIF(TRIM(COALESCE(f.correction_reason,'')),'') IS NOT NULL) OR (${status}='locked' AND f.certified_at IS NULL AND NOT(COALESCE(f.record_revision,1)>1 AND NULLIF(TRIM(COALESCE(f.correction_reason,'')),'') IS NOT NULL) AND f.locked_at IS NOT NULL) OR (${status}='draft' AND f.certified_at IS NULL AND NOT(COALESCE(f.record_revision,1)>1 AND NULLIF(TRIM(COALESCE(f.correction_reason,'')),'') IS NOT NULL) AND f.locked_at IS NULL))
   AND (${workflow}::text IS NULL OR (${workflow}='waiting' AND COALESCE(o.pending_shared,0)>0) OR (${workflow}='shared' AND COALESCE(o.accepted_shared,0)>0) OR (${workflow}='received' AND COALESCE(rc.received_shared,0)>0) OR (${workflow}='none' AND COALESCE(o.pending_shared,0)=0 AND COALESCE(o.accepted_shared,0)=0 AND COALESCE(rc.received_shared,0)=0))),
  ordered AS(SELECT id,LAG(id) OVER(ORDER BY CASE WHEN ${sort}='oldest' THEN date END ASC,CASE WHEN ${sort}='longest' THEN block_minutes END DESC,CASE WHEN ${sort}='cost' THEN COALESCE(price_per_hour,0)*(CASE WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'AIR%' THEN air_minutes WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'BLOCK%' THEN block_minutes ELSE 0 END)/(CASE WHEN split_part(UPPER(COALESCE(billing_basis,'')),'/',2)~'^[1-9][0-9]*$' AND split_part(UPPER(COALESCE(billing_basis,'')),'/',2)::int<=20 THEN split_part(UPPER(billing_basis),'/',2)::numeric ELSE 1 END) END DESC,CASE WHEN ${sort}='gps' THEN gps_km END DESC,date DESC,off_block DESC NULLS LAST,id DESC) previous_id,LEAD(id) OVER(ORDER BY CASE WHEN ${sort}='oldest' THEN date END ASC,CASE WHEN ${sort}='longest' THEN block_minutes END DESC,CASE WHEN ${sort}='cost' THEN COALESCE(price_per_hour,0)*(CASE WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'AIR%' THEN air_minutes WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'BLOCK%' THEN block_minutes ELSE 0 END)/(CASE WHEN split_part(UPPER(COALESCE(billing_basis,'')),'/',2)~'^[1-9][0-9]*$' AND split_part(UPPER(COALESCE(billing_basis,'')),'/',2)::int<=20 THEN split_part(UPPER(billing_basis),'/',2)::numeric ELSE 1 END) END DESC,CASE WHEN ${sort}='gps' THEN gps_km END DESC,date DESC,off_block DESC NULLS LAST,id DESC) next_id,ROW_NUMBER() OVER(ORDER BY CASE WHEN ${sort}='oldest' THEN date END ASC,CASE WHEN ${sort}='longest' THEN block_minutes END DESC,CASE WHEN ${sort}='cost' THEN COALESCE(price_per_hour,0)*(CASE WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'AIR%' THEN air_minutes WHEN UPPER(COALESCE(billing_basis,'')) LIKE 'BLOCK%' THEN block_minutes ELSE 0 END)/(CASE WHEN split_part(UPPER(COALESCE(billing_basis,'')),'/',2)~'^[1-9][0-9]*$' AND split_part(UPPER(COALESCE(billing_basis,'')),'/',2)::int<=20 THEN split_part(UPPER(billing_basis),'/',2)::numeric ELSE 1 END) END DESC,CASE WHEN ${sort}='gps' THEN gps_km END DESC,date DESC,off_block DESC NULLS LAST,id DESC)::int position,COUNT(*) OVER()::int total FROM filtered WHERE (${category}::text IS NULL OR resolved_category=${category}::text))
  SELECT * FROM ordered WHERE id=${id}`,450) as Array<Record<string,unknown>>;
 const x=rows[0]??{};return{previousId:x.previous_id?Number(x.previous_id):null,nextId:x.next_id?Number(x.next_id):null,position:n(x.position),total:n(x.total)};
}
