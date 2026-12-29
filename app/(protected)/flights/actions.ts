"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { consumeSection,getReview } from "@/lib/online/store";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { LAUNCH_METHODS,normalizeFlightDraft,parseFlightInput,reallocateStoredFlight,type FlightInput,type FlightTimeline } from "@/lib/flight-input";
import { gpsFlightCandidate } from "@/lib/flight-draft-candidate";
import { airportCandidateScore,BLOCK_ESTIMATE_TAXI_MINUTES,flightEnvelope,hasAirborneMovement,localParts,overview,parseTrackFile,splitPoints,trackEndpointCandidates,trackImportProblem,trackPointsProblem,trackQuality,trackStats } from "@/lib/kml";
import { trackDateCheck,trackFileSizeError,type TrackDateCheck } from "@/lib/track-upload";
import { airportCatalogSize,canonicalAirportIdent,nearestCatalogAirports } from "@/lib/airport-catalog";
import { selectAutomaticAirport } from "@/lib/airport-selection";
import { airfieldsForFlights,detectTrackFlight } from "@/lib/track-airfields";
import { airfieldLookupPoints,airportUnknown,detectGpsFlight,missingTimeText,type Airfield,type GpsFlight } from "@/lib/gps-flight-detection";
import { detectionProblem } from "@/lib/gps-import-review";
import { splitTrackFileName } from "@/lib/track-file-name";
import { serializeOptionalBilling } from "@/lib/billing";
import { shouldResolveStoredPrice } from "@/lib/rate-history";
import { resolvedPrice } from "@/lib/aircraft-rate";
import { validateCurrencyRateSnapshot } from "@/lib/currency-rate-snapshot";
import { flightFingerprint } from "@/lib/flight-dedup";
import { ALREADY_SAVED_FLIGHT,ALREADY_SAVED_IMPORT,becomesDuplicateFlight,DUPLICATE_FLIGHT,existingFlightId } from "@/lib/flight-duplicate-change";
import { formVersion,staleRecord } from "@/lib/form-result";
import { flightDateKey } from "@/lib/dashboard-math";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { moveFlightToTrash } from "@/lib/flight-trash";
import { createStoredBackup } from "@/lib/backup-center";
import { parseFlightExpenses } from "@/lib/flight-expenses";
import { ensureV159Schema } from "@/lib/v159-schema";
import { ensureV162Schema } from "@/lib/v162-schema";
import { ensureV164Schema } from "@/lib/v164-schema";
import { ensureV166Schema } from "@/lib/v166-schema";
import { PILOT_FLYING_REQUIRED,pilotFlyingAnswer,pilotFlyingCountError,pilotFlyingUnconfirmed,type PilotFlyingAnswer } from "@/lib/pilot-flying";
import { missingEntryCounts,LANDINGS_REQUIRED,MOVEMENTS_REQUIRED } from "@/lib/entry-counts";
import { gpsImportSourceRequirements,resolveGpsImportCommonRoleCrew,resolveGpsImportOperationEngine,resolveGpsImportPartRoleCrew,validateGpsImportPartEnvelopeKeys } from "@/lib/gps-import-integrity";
import { aircraftContextRepairable,authorizeProfileFlightContext,authorizeUnchangedSnapshotFlightContext,classifySnapshotAircraftContextChange,resolveFlightAircraftContextAuthority,type FlightAircraftAuthorityProfileInput,type FlightAircraftContextSnapshot,type FlightAircraftContextSnapshotInput } from "@/lib/flight-aircraft-context-authority";
import { resolveSafetyPilotPic,resolveSafetyPilotPicForSave } from "@/lib/flight-connected-crew";
import { flightPurposeCodesFromTask,normalizeFlightPurposeCodes } from "@/lib/flight-purpose";
import { certifyStoredFlight } from "@/lib/flight-certification";
import { revalidateFlightCertificationViews } from "@/lib/flight-revalidation";

export type FlightActionState = { error?: string; success?: string; saved?: boolean; /** The flight changed after this form was opened; nothing was saved. */ stale?: boolean; /** The versions this save produced, for the next save from the same form. */ rowVersion?: string; expensesVersion?: string; /** The flight a repeated save would have added again. */ existingFlightId?: number; /** The track is from another date; the pilot may still attach it as a track only. */ trackDateMismatch?: boolean };

/** Save & certify is refused before anything is written, so the pilot can answer in the same form. */
function pilotFlyingUnanswered(form:FormData,flight:FlightInput){
  return String(form.get("intent")||"")==="certify"&&pilotFlyingUnconfirmed({evidence:flight.evidence,aircraft_class:flight.aircraftClass,regulatory_category:flight.regulatoryCategory,movement_evidence_recorded:flight.movementEvidenceRecorded},flight.pilotFlying);
}

/** Refused before anything is written, like an unanswered pilot-flying question. A draft keeps a blank count as 0. */
function blankCountError(form:FormData,flight:FlightInput){
  if(String(form.get("intent")||"")!=="certify")return"";
  const missing=missingEntryCounts(flight,flight.pilotFlying,name=>form.get(name));
  return missing.landings.length?LANDINGS_REQUIRED:missing.movements.length?MOVEMENTS_REQUIRED:"";
}

type AircraftAuthorityRow=FlightAircraftAuthorityProfileInput&{
  aircraft_variant:string;
  aircraft_type:string;
  aircraft_make:string;
  aircraft_model:string;
  evidence:string;
  aircraft_class:string;
  regulatory_category:string;
  balloon_class:string;
  balloon_group:string;
  part_fcl_credit_class:string;
  part_fcl_credit_basis:string;
  part_fcl_credit_from:string;
};

type StoredFlightAircraftContextRow={
  registration:string;
  evidence:string;
  aircraft_type:string;
  aircraft_class:string;
  regulatory_category:string;
  balloon_class:string;
  balloon_group:string;
};

const flightAircraftContextFromInput=(f:FlightInput):FlightAircraftContextSnapshot=>({
  evidence:f.evidence,
  aircraftClass:f.aircraftClass,
  regulatoryCategory:f.regulatoryCategory,
  balloonClass:f.balloonClass,
  balloonGroup:f.balloonGroup,
  aircraftType:f.aircraftType,
});

const flightAircraftContextFromForm=(form:FormData):FlightAircraftContextSnapshotInput=>({
  evidence:form.get("evidence"),
  aircraftClass:form.get("aircraftClass"),
  regulatoryCategory:form.get("regulatoryCategory"),
  balloonClass:form.get("balloonClass"),
  balloonGroup:form.get("balloonGroup"),
  aircraftType:form.get("aircraftType"),
});

const storedFlightAircraftContext=(row:StoredFlightAircraftContextRow):FlightAircraftContextSnapshotInput=>({
  evidence:row.evidence,
  aircraftClass:row.aircraft_class,
  regulatoryCategory:row.regulatory_category,
  balloonClass:row.balloon_class,
  balloonGroup:row.balloon_group,
  aircraftType:row.aircraft_type,
});

async function aircraftAuthorityProfile(userId:number,registration:string,activeOnly:boolean){
  const rows=activeOnly
    ?await sql`SELECT COALESCE(aircraft_type,'') aircraft_type,COALESCE(aircraft_make,'') aircraft_make,COALESCE(aircraft_model,'') aircraft_model,COALESCE(aircraft_variant,'') aircraft_variant,COALESCE(evidence,'') evidence,COALESCE(aircraft_class,'') aircraft_class,COALESCE(regulatory_category,'') regulatory_category,COALESCE(balloon_class,'') balloon_class,COALESCE(balloon_group,'') balloon_group,COALESCE(part_fcl_credit_class,'') part_fcl_credit_class,COALESCE(part_fcl_credit_basis,'') part_fcl_credit_basis,COALESCE(part_fcl_credit_from,'') part_fcl_credit_from FROM aircraft WHERE user_id=${userId} AND UPPER(TRIM(registration))=${registration} AND active=1 LIMIT 1` as AircraftAuthorityRow[]
    :await sql`SELECT COALESCE(aircraft_type,'') aircraft_type,COALESCE(aircraft_make,'') aircraft_make,COALESCE(aircraft_model,'') aircraft_model,COALESCE(aircraft_variant,'') aircraft_variant,COALESCE(evidence,'') evidence,COALESCE(aircraft_class,'') aircraft_class,COALESCE(regulatory_category,'') regulatory_category,COALESCE(balloon_class,'') balloon_class,COALESCE(balloon_group,'') balloon_group,COALESCE(part_fcl_credit_class,'') part_fcl_credit_class,COALESCE(part_fcl_credit_basis,'') part_fcl_credit_basis,COALESCE(part_fcl_credit_from,'') part_fcl_credit_from FROM aircraft WHERE user_id=${userId} AND UPPER(TRIM(registration))=${registration} LIMIT 1` as AircraftAuthorityRow[];
  return rows[0]??null;
}
type RateSnapshot={price_per_hour:number|null;currency_code:string|null;currency_minor_units:number|null;rate_decimal:string|null};
const noRateSnapshot:RateSnapshot={price_per_hour:null,currency_code:null,currency_minor_units:null,rate_decimal:null};
function validateRateSnapshot(row:RateSnapshot|undefined):RateSnapshot|null{return validateCurrencyRateSnapshot(row)}
export type AirportCandidate={ident:string;name:string;distanceKm:number;confidence:"high"|"medium"|"low"|"manual";source:"custom"|"catalogue"};export type AirportDetection=AirportCandidate|null;export type AirportDetectionRequest={departureCandidates:Array<{lat:number;lon:number}>;arrivalCandidates:Array<{lat:number;lon:number}>;/** Places where FlyTally has to know whether there is an airfield. */airfieldPoints:Array<{lat:number;lon:number}>};export type AirportDetectionResult={parts:Array<{/** null when they could not be looked up. */airfields:Airfield[]|null;departure:AirportDetection;arrival:AirportDetection;departureCandidates:AirportCandidate[];arrivalCandidates:AirportCandidate[]}>;airportCount:number};const AUTO_AIRPORT_RADIUS_KM=4,AIRPORT_CANDIDATE_RADIUS_KM=20;
const airportConfidence=(distanceKm:number):AirportCandidate["confidence"]=>distanceKm<=1.5?"high":distanceKm<=4?"medium":distanceKm<=8?"low":"manual";
async function airportSuggestions(userId:number,candidates:Array<{lat:number;lon:number}>):Promise<Array<AirportCandidate&{score:number}>>{const valid=candidates.filter(point=>Number.isFinite(point.lat)&&Number.isFinite(point.lon)&&Math.abs(point.lat)<=90&&Math.abs(point.lon)<=180).slice(0,20);if(!valid.length)return[];const minLat=Math.min(...valid.map(point=>point.lat))-.65,maxLat=Math.max(...valid.map(point=>point.lat))+.65,minLon=Math.min(...valid.map(point=>point.lon))-1,maxLon=Math.max(...valid.map(point=>point.lon))+1;const rows=await sql`SELECT ident,COALESCE(name,'') name,latitude_deg,longitude_deg,user_id,COALESCE(source,'') source FROM airports WHERE active=1 AND COALESCE(closed,0)=0 AND latitude_deg BETWEEN ${minLat} AND ${maxLat} AND longitude_deg BETWEEN ${minLon} AND ${maxLon} AND (user_id=${userId} OR LOWER(COALESCE(source,'')) LIKE 'ourairports%') LIMIT 2500` as Array<{ident:string;name:string;latitude_deg:number;longitude_deg:number;user_id:number;source:string}>;const ranked=new Map<string,AirportCandidate&{score:number}>(),add=(item:AirportCandidate&{score:number})=>{const previous=ranked.get(item.ident);if(!previous||item.source==="custom"&&previous.source!=="custom"||item.source===previous.source&&item.score<previous.score)ranked.set(item.ident,item)};for(const row of rows){const lat=Number(row.latitude_deg),lon=Number(row.longitude_deg);if(!Number.isFinite(lat)||!Number.isFinite(lon))continue;const value=airportCandidateScore(valid,{lat,lon});if(value.distanceKm>AIRPORT_CANDIDATE_RADIUS_KM)continue;const distanceKm=Math.round(value.distanceKm*10)/10;add({ident:canonicalAirportIdent(String(row.ident||"")),name:String(row.name||""),distanceKm,score:value.score,confidence:airportConfidence(distanceKm),source:Number(row.user_id)===userId?"custom":"catalogue"})}for(const airport of nearestCatalogAirports(valid,AIRPORT_CANDIDATE_RADIUS_KM,12))add({ident:airport.ident,name:airport.name,distanceKm:airport.distanceKm,score:airport.score,confidence:airportConfidence(airport.distanceKm),source:"catalogue"});return[...ranked.values()].filter(item=>Boolean(item.ident)).sort((a,b)=>a.score-b.score||a.distanceKm-b.distanceKm||a.ident.localeCompare(b.ident)).slice(0,3)}
const trackDateDifference=(check:Extract<TrackDateCheck,{status:"mismatch"}>)=>`The track takes off on ${check.track} UTC, but this flight is recorded on ${check.flight}${check.flight.includes(" ")?" UTC":""}.${check.localDateHint?` ${check.localDateHint}`:""}`;
function automaticAirport(candidates:Array<AirportCandidate&{score:number}>):AirportDetection{const best=selectAutomaticAirport(candidates);if(!best)return null;const{score:_score,...selected}=best;return selected}async function nearestAirport(userId:number,candidates:Array<{lat:number;lon:number}>):Promise<AirportDetection>{return automaticAirport(await airportSuggestions(userId,candidates))}
export async function detectTrackAirports(requests:AirportDetectionRequest[]):Promise<AirportDetectionResult>{const{userId}=await requireUser();const safe=requests.slice(0,20),countQuery=async()=>await sql`SELECT COUNT(DISTINCT UPPER(ident))::integer count FROM airports WHERE active=1 AND COALESCE(closed,0)=0 AND (user_id=${userId} OR LOWER(COALESCE(source,'')) LIKE 'ourairports%')` as Array<{count:number}>;const[airfields,parts,count]=await Promise.all([airfieldsForFlights(userId,safe.map(request=>request.airfieldPoints)),Promise.all(safe.map(async request=>{const[departureCandidates,arrivalCandidates]=await Promise.all([airportSuggestions(userId,request.departureCandidates),airportSuggestions(userId,request.arrivalCandidates)]);return{departure:automaticAirport(departureCandidates),arrival:automaticAirport(arrivalCandidates),departureCandidates:departureCandidates.map(({score:_score,...item})=>item),arrivalCandidates:arrivalCandidates.map(({score:_score,...item})=>item)}})),countQuery()]);return{parts:parts.map((part,index)=>({...part,airfields:airfields[index]})),airportCount:Math.max(Number(count[0]?.count||0),airportCatalogSize())}}
export async function redetectFlightAirports(flightId:number,_:FlightActionState,_form:FormData):Promise<FlightActionState>{const{userId}=await requireUser();await ensureDatabaseOptimizations();if(!Number.isSafeInteger(flightId)||flightId<=0)return{error:"Invalid flight."};const lock=await sql`SELECT locked_at,COALESCE(date::text,'') date,COALESCE(off_block,'') off_block,COALESCE(takeoff,'') takeoff FROM flights WHERE id=${flightId} AND user_id=${userId} LIMIT 1` as Array<{locked_at:string|null;date:string;off_block:string;takeoff:string}>;if(!lock[0])return{error:"Flight not found."};if(lock[0].locked_at)return{error:"Unlock the flight before changing detected airports."};const rows=await sql`SELECT coordinates_json FROM flight_tracks WHERE user_id=${userId} AND flight_id=${flightId} ORDER BY start_utc NULLS LAST,id` as Array<{coordinates_json:unknown}>;const parts:Array<Array<{lat:number;lon:number}>>=[];let refused:TrackDateCheck|null=null;for(const row of rows){try{const parsed=typeof row.coordinates_json==="string"?JSON.parse(row.coordinates_json):row.coordinates_json;if(!Array.isArray(parsed))continue;const valid=parsed.map(point=>({lat:Number(point?.lat),lon:Number(point?.lon)})).filter(point=>Number.isFinite(point.lat)&&Number.isFinite(point.lon)&&Math.abs(point.lat)<=90&&Math.abs(point.lon)<=180);if(valid.length<2)continue;const check=trackDateCheck(lock[0].date,lock[0].off_block||lock[0].takeoff,flightEnvelope(parsed));if(check.status==="match"||check.status==="off-block-day-before")parts.push(valid);else if(refused?.status!=="mismatch")refused=check}catch{}}if(!parts.length)return{error:refused?.status==="mismatch"?`Airports were not detected. ${trackDateDifference(refused)} Correct the flight date in Logbook data (it is the UTC date) or attach the right track.`:refused?"Airports were not detected. The track has no usable UTC times, so it cannot be compared with this flight. Enter the airports in Logbook data.":"Flight has no usable GPS track."};const departureCandidates=trackEndpointCandidates(parts[0],false),arrivalCandidates=trackEndpointCandidates(parts.at(-1)!,true),[departure,arrival]=await Promise.all([nearestAirport(userId,departureCandidates),nearestAirport(userId,arrivalCandidates)]);if(!departure&&!arrival)return{error:`No airport could be selected automatically within ${AUTO_AIRPORT_RADIUS_KM} km of the track endpoints.`};if(await becomesDuplicateFlight(userId,flightId,{departure:departure?.ident||undefined,arrival:arrival?.ident||undefined}))return{error:DUPLICATE_FLIGHT};await sql`UPDATE flights SET departure=CASE WHEN ${departure?.ident||""}<>'' THEN ${departure?.ident||""} ELSE departure END,arrival=CASE WHEN ${arrival?.ident||""}<>'' THEN ${arrival?.ident||""} ELSE arrival END WHERE id=${flightId} AND user_id=${userId}`;revalidatePath(`/flights/${flightId}`);revalidatePath("/flights");revalidatePath("/database");revalidatePath("/map");const found=[departure?`departure ${departure.ident} (${departure.distanceKm} km)`:"",arrival?`arrival ${arrival.ident} (${arrival.distanceKm} km)`:""].filter(Boolean).join(" · ");return{success:`Saved: ${found}.`}}

export async function createFlight(_:FlightActionState,form:FormData):Promise<FlightActionState>{
  const{userId}=await requireUser();await ensureDatabaseOptimizations();await Promise.all([ensureV159Schema(),ensureV162Schema(),ensureV164Schema(),ensureV166Schema()]);
  const parsed=parseFlightInput(form),expenseResult=parseFlightExpenses(form);if(!parsed.data)return{error:parsed.error};if(!expenseResult.data)return{error:expenseResult.error};
  const f=parsed.data,countError=blankCountError(form,f);if(countError)return{error:countError};if(pilotFlyingUnanswered(form,f))return{error:PILOT_FLYING_REQUIRED};
  const profile=await aircraftAuthorityProfile(userId,f.registration,false);if(!profile)return{error:"Selected aircraft profile is unavailable. Choose an aircraft from your Aircraft workspace before saving this flight."};
  const authority=authorizeProfileFlightContext(profile,flightAircraftContextFromForm(form));if(!authority.context)return{error:authority.error||"Selected aircraft profile needs configuration before saving this flight."};
  const authorityContext=authority.context;
  const picResolution=await resolveSafetyPilotPicForSave({sourceUserId:userId,role:f.role,evidence:f.evidence,commander:f.commander,form});if(!picResolution.ok)return{error:picResolution.error};const connectedPicUserId=picResolution.connectedUserId,commander=picResolution.commander;
  const departure=canonicalAirportIdent(f.departure),arrival=canonicalAirportIdent(f.arrival),expenseJson=JSON.stringify(expenseResult.data.map(item=>({category:item.category,label:item.label,amount_minor:item.amountMinor,currency:item.currency,amount_encoding:item.amountEncoding,amount_minor_units:item.amountMinorUnits}))),rate=f.billingBasis?await resolvedPrice(userId,f.registration,f.date):noRateSnapshot,fingerprint=flightFingerprint(userId,{date:f.date,registration:f.registration,offBlock:f.offBlock,takeoff:f.takeoff,departure,arrival});
  if(rate===null)return{error:"This aircraft has invalid saved currency metadata. Correct its hourly rate before saving."};
  const results=await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${fingerprint},0))`,
    sql`WITH inserted AS (
      INSERT INTO flights (user_id,date,evidence,registration,aircraft_type,aircraft_class,regulatory_category,balloon_class,balloon_group,balloon_operation,launch_method,launches,departure,arrival,off_block,takeoff,landing,on_block,starts,commander,instructor,role,task,purpose_code,price_per_hour,price_currency_code,price_currency_minor_units,price_per_hour_decimal,billing_basis,note,operation_type,engine_type,operator_name,flight_number,operation_context,landings_day,landings_night,movement_evidence_recorded,takeoffs_day,takeoffs_night,approaches_day,approaches_night,night_minutes,ifr_minutes,pic_minutes,copilot_minutes,dual_minutes,instructor_minutes,verification_name,verification_reference)
      SELECT ${userId},${f.date},${authorityContext.evidence},${f.registration},${authorityContext.aircraftType},${authorityContext.aircraftClass},${authorityContext.regulatoryCategory},${authorityContext.balloonClass},${authorityContext.balloonGroup},${f.balloonOperation},${f.launchMethod},${f.launches},${departure},${arrival},${f.offBlock},${f.takeoff},${f.landing},${f.onBlock},${f.starts},${commander},${f.instructor},${f.role},${f.task},${f.purposeCode},${rate.price_per_hour},${rate.currency_code},${rate.currency_minor_units},${rate.rate_decimal},${f.billingBasis},${f.note},${f.operationType},${f.engineType},${f.operatorName},${f.flightNumber},${f.operationContext},${f.landingsDay},${f.landingsNight},${f.movementEvidenceRecorded},${f.takeoffsDay},${f.takeoffsNight},${f.approachesDay},${f.approachesNight},${f.nightMinutes},${f.ifrMinutes},${f.picMinutes},${f.copilotMinutes},${f.dualMinutes},${f.instructorMinutes},${f.verificationName},${f.verificationReference}
      WHERE (${connectedPicUserId}=0 OR EXISTS(
        SELECT 1 FROM users u
        WHERE u.id=${connectedPicUserId}
          AND u.id<>${userId}
          AND NULLIF(TRIM(u.display_name),'') IS NOT NULL
          AND EXISTS(
            SELECT 1 FROM pilot_connections pc
            WHERE pc.status='accepted'
              AND ((pc.requester_user_id=${userId} AND pc.recipient_user_id=u.id)
                OR (pc.recipient_user_id=${userId} AND pc.requester_user_id=u.id))
          )
      ))
        AND NOT EXISTS(SELECT 1 FROM flights WHERE user_id=${userId} AND date::text=${f.date} AND UPPER(TRIM(registration))=${f.registration} AND COALESCE(off_block,'')=${f.offBlock} AND (COALESCE(off_block,'')<>'' OR COALESCE(takeoff,'')=${f.takeoff}) AND UPPER(TRIM(COALESCE(departure,'')))=${departure} AND UPPER(TRIM(COALESCE(arrival,'')))=${arrival})
      RETURNING id
    ),expense_rows AS (
      INSERT INTO flight_expenses(user_id,flight_id,category,label,amount_minor,currency,amount_encoding,amount_minor_units)
      SELECT ${userId},inserted.id,e.category,e.label,e.amount_minor,e.currency,e.amount_encoding,e.amount_minor_units
      FROM inserted CROSS JOIN LATERAL jsonb_to_recordset(${expenseJson}::jsonb) AS e(category text,label text,amount_minor bigint,currency text,amount_encoding text,amount_minor_units smallint)
      RETURNING id
    ),connected_link AS (
      INSERT INTO flight_connected_crew(source_flight_id,source_user_id,connected_user_id,intended_role,updated_at)
      SELECT inserted.id,${userId},${connectedPicUserId},'PIC',NOW()
      FROM inserted
      WHERE ${connectedPicUserId}>0
      ON CONFLICT(source_flight_id,intended_role) DO UPDATE
        SET source_user_id=EXCLUDED.source_user_id,connected_user_id=EXCLUDED.connected_user_id,updated_at=NOW()
      RETURNING id
    )
    SELECT id FROM inserted`
  ]);
  const rows=results[1] as Array<{id:number|string}>;if(!rows[0]){
    if(connectedPicUserId>0){const recheck=await resolveSafetyPilotPicForSave({sourceUserId:userId,role:f.role,evidence:f.evidence,commander:f.commander,form});if(!recheck.ok)return{error:recheck.error}}
    return{error:ALREADY_SAVED_FLIGHT,existingFlightId:await existingFlightId(userId,{date:f.date,registration:f.registration,offBlock:f.offBlock,takeoff:f.takeoff,departure,arrival})};
  }
  const id=Number(rows[0].id),intent=String(form.get("intent")||"draft");revalidatePath("/dashboard");revalidatePath("/flights");
  if(intent==="certify"){
    const certification=await certifyStoredFlight(userId,id,undefined,f.pilotFlying,true);
    if(certification.status==="certified"||certification.status==="already-certified"){
      revalidateFlightCertificationViews(id);
      redirect(`/flights/${id}?certified=1${certification.status==="certified"&&certification.recencyPending?"&recency=later":""}`);
    }
    const outcome=certification.status==="blocked"?"blocked":"deferred";
    redirect(`/flights/${id}?tab=overview&saved=1&certify=${outcome}`);
  }
  redirect(intent==="another"?"/flights/new?added=1":`/flights/${id}?tab=logbook&saved=1`);
}

export async function importKmlFlight(_:FlightActionState,form:FormData):Promise<FlightActionState>{
 const{userId}=await requireUser();await ensureDatabaseOptimizations();await Promise.all([ensureV162Schema(),ensureV164Schema()]);
 const onlineId=String(form.get("onlineId")??"");
 const online=onlineId?await getReview(userId,onlineId,Number(form.get("onlineRevision")),Number(form.get("onlineIndex"))):null;
 if(onlineId&&!online)return{error:"This suggestion changed or expired. Reopen it from the flight inbox."};
 if(online&&(form.get("onlineParticipation")!=="yes"||form.get("registration")!==online.track.registration))return{error:"Confirm that you flew in the selected aircraft."};
 const file=online?new File([online.track.text],online.track.name,{type:"text/csv"}):form.get("kml");
 if(!(file instanceof File)||!file.size)return{error:"Select a KML, GPX or CSV file."};const sizeError=trackFileSizeError(file.size);if(sizeError)return{error:sizeError};let points,sourceProblem;try{const source=await file.text();points=parseTrackFile(source,file.name);sourceProblem=trackImportProblem(source,file.name,points)}catch{return{error:"File could not be read."}}if(sourceProblem)return{error:sourceProblem};
 const registration=String(form.get("registration")??"").trim().toUpperCase();if(!registration)return{error:"Select an aircraft registration."};const task=String(form.get("task")??""),billingResult=serializeOptionalBilling(form.get("billingBasis"),form.get("billingShare"));if(billingResult.error)return{error:billingResult.error};const billing=billingResult.value;
 const selectedAircraft=await aircraftAuthorityProfile(userId,registration,true);if(!selectedAircraft)return{error:"Selected aircraft profile is unavailable. Choose an active aircraft before importing this track."};
 const authority=authorizeProfileFlightContext(selectedAircraft,flightAircraftContextFromForm(form));if(!authority.profile||!authority.context)return{error:authority.error||"Selected aircraft profile needs configuration before GPS import."};
 const authorityProfile=authority.profile,authorityContext=authority.context,profileForFlight={...authorityProfile,regulatoryCategory:authorityContext.regulatoryCategory};
 const operationEngine=resolveGpsImportOperationEngine({operationType:form.get("operationType"),engineType:form.get("engineType")},profileForFlight);if(operationEngine.error)return{error:operationEngine.error};
 const operationType=operationEngine.operationType,engineType=operationEngine.engineType,evidence=authorityContext.evidence,aircraftClass=authorityContext.aircraftClass,regulatoryCategory=authorityContext.regulatoryCategory,aircraftType=authorityContext.aircraftType,sourceRequirements=gpsImportSourceRequirements(profileForFlight),balloonClass=regulatoryCategory==="BALLOON"?authorityContext.balloonClass:"",balloonGroup=balloonClass==="HOT_AIR_BALLOON"?authorityContext.balloonGroup:"",balloonOperationRaw=String(form.get("balloonOperation")||"").trim().toUpperCase(),balloonOperation=regulatoryCategory==="BALLOON"&&["FREE","TETHERED"].includes(balloonOperationRaw)?balloonOperationRaw:"";
 const commonRoleCrewResult=resolveGpsImportCommonRoleCrew({role:form.get("role"),commander:form.get("commander"),instructor:form.get("instructor"),verificationName:form.get("verificationName"),verificationReference:form.get("verificationReference"),actualPicMode:form.get("actualPicMode"),connectedPicUserId:form.get("connectedPicUserId")},evidence);if(!commonRoleCrewResult.context)return{error:commonRoleCrewResult.error};const commonRoleCrew=commonRoleCrewResult.context;
 if(regulatoryCategory==="BALLOON"&&!balloonClass)return{error:"The selected balloon aircraft profile is missing its Part-BFCL balloon class. Update the aircraft profile before importing this track."};if(balloonClass==="HOT_AIR_BALLOON"&&!balloonGroup)return{error:"The selected hot-air balloon profile is missing group A, B, C or D. Update the aircraft profile before importing this track."};if(regulatoryCategory==="BALLOON"&&!balloonOperation)return{error:"Select whether the reviewed balloon flight was free or tethered. GPS cannot infer this BFCL.050 condition."};
 const rawIndices=String(form.get("splitIndices")||"").split(",").filter(Boolean).map(Number),indices=[...new Set(rawIndices)].filter(value=>Number.isSafeInteger(value)&&value>0&&value<points.length-1).sort((a,b)=>a-b);if(indices.length!==rawIndices.length)return{error:"Invalid split. Upload the file again."};const parts=splitPoints(points,indices),partCount=Number(form.get("partCount"));if(!Number.isSafeInteger(partCount)||partCount!==parts.length||partCount<1||partCount>20)return{error:"Reviewed flight count does not match the track split."};const completionIntent=String(form.get("intent")||"draft");if(completionIntent==="certify"&&partCount!==1)return{error:"Multi-flight GPS imports are saved as drafts. Certify each saved flight separately."};const envelopeKeys=validateGpsImportPartEnvelopeKeys(form.keys(),partCount);if(envelopeKeys.error)return{error:envelopeKeys.error};const gpsQualityNeedsReview=trackQuality(points).status!=="good"||parts.some(part=>trackQuality(part).status!=="good");if(gpsQualityNeedsReview&&String(form.get("gpsWarningReviewed")||"")!=="yes")return{error:"Review the GPS quality warning before saving this import."};const partRoleCrew:typeof commonRoleCrew[]=[];for(let index=0;index<partCount;index++){const prefix=`part_${index}_roleCrew_`,resolved=resolveGpsImportPartRoleCrew({mode:form.get(`${prefix}mode`),role:form.get(`${prefix}role`),commander:form.get(`${prefix}commander`),instructor:form.get(`${prefix}instructor`),verificationName:form.get(`${prefix}verificationName`),verificationReference:form.get(`${prefix}verificationReference`),actualPicMode:form.get(`${prefix}actualPicMode`),connectedPicUserId:form.get(`${prefix}connectedPicUserId`),rolePresent:form.has(`${prefix}role`),commanderPresent:form.has(`${prefix}commander`),instructorPresent:form.has(`${prefix}instructor`),verificationNamePresent:form.has(`${prefix}verificationName`),verificationReferencePresent:form.has(`${prefix}verificationReference`),actualPicModePresent:form.has(`${prefix}actualPicMode`),connectedPicUserIdPresent:form.has(`${prefix}connectedPicUserId`)},evidence,commonRoleCrew);if(!resolved.context)return{error:`Flight ${index+1}: ${resolved.error}`};const picResolution=await resolveSafetyPilotPic({sourceUserId:userId,role:resolved.context.role,evidence,commander:resolved.context.commander,mode:resolved.context.actualPicMode,connectedPicUserId:resolved.context.connectedPicUserId});if(!picResolution.ok)return{error:`Flight ${index+1}: ${picResolution.error}`};partRoleCrew.push({...resolved.context,commander:picResolution.commander,connectedPicUserId:picResolution.connectedUserId})}const groundOnly=parts.findIndex(part=>!hasAirborneMovement(part));if(groundOnly>=0)return{error:`Section ${groundOnly+1} contains no credible flight movement. Adjust or remove the split.`};
 const reviewed:Array<{date:string;offBlock:string;takeoff:string;landing:string;onBlock:string;departure:string;arrival:string;starts:number;takeoffs:number;landingsDay:number;landingsNight:number;pilotFlying:PilotFlyingAnswer;takeoffsDay:number;takeoffsNight:number;approachesDay:number;approachesNight:number;launchMethod:string;launches:number;nightTime:string;ifrTime:string;note:string}>=[];const validTime=(value:string)=>!value||/^([01]\d|2[0-3]):[0-5]\d$/.test(value),explicitCount=(raw:unknown)=>{const value=String(raw??"").trim();return /^\d{1,2}$/.test(value)&&Number(value)>=0&&Number(value)<=99?Number(value):null},reviewedTotal=(raw:unknown,blank:number)=>String(raw??"").trim()===""?blank:explicitCount(raw);const airfields=await airfieldsForFlights(userId,parts.map(part=>airfieldLookupPoints(part))),detections=parts.map((part,index)=>detectGpsFlight(part,airfields[index]));for(let index=0;index<parts.length;index++){const date=String(form.get(`part_${index}_date`)||""),offBlock=String(form.get(`part_${index}_offBlock`)||""),takeoff=String(form.get(`part_${index}_takeoff`)||""),landing=String(form.get(`part_${index}_landing`)||""),onBlock=String(form.get(`part_${index}_onBlock`)||"");if(flightDateKey(date)!==date||[offBlock,takeoff,landing,onBlock].some(value=>!validTime(value)))return{error:`Flight ${index+1} has an invalid date or time.`};const problem=detectionProblem(parts[index],detections[index],{entered:String(form.get(`part_${index}_entered`)??""),value:field=>({offBlock,takeoff,landing,onBlock})[field],answer:event=>String(form.get(`part_${index}_possibleLanding_${event}`)??"")});if(problem)return{error:`Flight ${index+1}: ${problem}`};const estimate=detections[index].envelope,estimated=(value:string,iso:string|null)=>Boolean(value)&&value===localParts(iso)?.time;if((estimated(offBlock,estimate.offBlockUtc)||estimated(onBlock,estimate.onBlockUtc))&&form.get(`part_${index}_blockTimesConfirmed`)!=="yes")return{error:`Flight ${index+1}: Off-block and On-block are estimates (${BLOCK_ESTIMATE_TAXI_MINUTES} minutes before Takeoff and after Landing). Confirm or correct them before saving.`};const reviewedStarts=reviewedTotal(form.get(`part_${index}_starts`),1),landingsDay=explicitCount(form.get(`part_${index}_landingsDay`)),landingsNight=sourceRequirements.landingMode==="TOTAL"?0:explicitCount(form.get(`part_${index}_landingsNight`));if(landingsDay===null||landingsNight===null||landingsDay+landingsNight!==reviewedStarts)return{error:`Flight ${index+1} needs explicit landing evidence matching the reviewed total.`};const takeoffs=reviewedTotal(form.get(`part_${index}_takeoffs`),0);if(takeoffs===null)return{error:`Flight ${index+1} take-off total must be a whole number from 0 to 99.`};let pilotFlying:PilotFlyingAnswer="",takeoffsDay=0,takeoffsNight=0,approachesDay=0,approachesNight=0,launchMethod="",launches=0;if(sourceRequirements.movementMode==="SAILPLANE_LAUNCH"){launchMethod=String(form.get(`part_${index}_launchMethod`)||"").trim().toUpperCase();const launchCount=explicitCount(form.get(`part_${index}_launches`));if(!LAUNCH_METHODS.includes(launchMethod as (typeof LAUNCH_METHODS)[number])||launchCount===null||launchCount<1)return{error:`Flight ${index+1} requires explicit sailplane launch method and count.`};launches=launchCount}else if(sourceRequirements.movementMode==="EXPLICIT_TAKEOFFS"){const day=explicitCount(form.get(`part_${index}_takeoffsDay`)),night=explicitCount(form.get(`part_${index}_takeoffsNight`));if(day===null||night===null||day+night!==takeoffs)return{error:`Flight ${index+1} needs explicit take-off evidence matching the reviewed total.`};takeoffsDay=day;takeoffsNight=night}else if(sourceRequirements.movementMode==="FCL060_PF"){const pf=pilotFlyingAnswer(form.get(`part_${index}_movementEvidenceRecorded`));if(pf.error!==undefined)return{error:`Flight ${index+1}: ${pf.error}`};pilotFlying=pf.answer;if(completionIntent==="certify"&&!pilotFlying)return{error:PILOT_FLYING_REQUIRED};if(pilotFlying==="yes"){const td=explicitCount(form.get(`part_${index}_takeoffsDay`)),tn=explicitCount(form.get(`part_${index}_takeoffsNight`)),ad=explicitCount(form.get(`part_${index}_approachesDay`)),an=explicitCount(form.get(`part_${index}_approachesNight`));if([td,tn,ad,an].some(value=>value===null))return{error:`Flight ${index+1} needs explicit PF take-off and approach counts when PF evidence is enabled.`};takeoffsDay=td!;takeoffsNight=tn!;approachesDay=ad!;approachesNight=an!;const countError=pilotFlyingCountError({takeoffsDay,takeoffsNight},landingsDay+landingsNight);if(countError)return{error:`Flight ${index+1}: ${countError}`}}}const nightTime=sourceRequirements.reviewNightIfr?String(form.get(`part_${index}_nightTime`)??""):"",ifrTime=sourceRequirements.reviewNightIfr?String(form.get(`part_${index}_ifrTime`)??""):"";const starts=sourceRequirements.movementMode==="SAILPLANE_LAUNCH"?launches:landingsDay+landingsNight;if(regulatoryCategory==="BALLOON"&&(takeoffsDay+takeoffsNight<1||starts<1))return{error:`Flight ${index+1} requires explicit balloon take-off and landing counts.`};reviewed.push({date,offBlock,takeoff,landing,onBlock,departure:canonicalAirportIdent(String(form.get(`part_${index}_departure`)||"").slice(0,16)),arrival:canonicalAirportIdent(String(form.get(`part_${index}_arrival`)||"").slice(0,16)),starts,takeoffs,landingsDay,landingsNight,pilotFlying,takeoffsDay,takeoffsNight,approachesDay,approachesNight,launchMethod,launches,nightTime,ifrTime,note:String(form.get(`part_${index}_note`)||"").trim()})}
 const priceCache=new Map<string,RateSnapshot>();const prepared=[];for(let index=0;index<parts.length;index++){const part=parts[index],stats=trackStats(part),envelope=flightEnvelope(part),values=reviewed[index],roleCrew=partRoleCrew[index];const[detectedDeparture,detectedArrival]=await Promise.all([values.departure||airportUnknown(detections[index].takeoffMissing)?Promise.resolve(null):nearestAirport(userId,envelope.departureCandidates),values.arrival||airportUnknown(detections[index].landingMissing)?Promise.resolve(null):nearestAirport(userId,envelope.arrivalCandidates)]),departure=values.departure||detectedDeparture?.ident||"",arrival=values.arrival||detectedArrival?.ident||"",partNote=parts.length>1?`${values.note}${values.note?' · ':''}Reviewed import ${index+1}/${parts.length}`:values.note,suffix=splitTrackFileName(file.name,index,parts.length),candidate=gpsFlightCandidate({registration,aircraftType,profile:profileForFlight,role:roleCrew.role,commander:roleCrew.commander,instructor:roleCrew.instructor,verificationName:roleCrew.verificationName,verificationReference:roleCrew.verificationReference,billingBasis:form.get("billingBasis"),billingShare:form.get("billingShare"),task,balloonOperation,operationType,engineType,reviewedPart:{date:values.date,departure,arrival,offBlock:values.offBlock,takeoff:values.takeoff,landing:values.landing,onBlock:values.onBlock,starts:values.starts,takeoffs:values.takeoffs,landingsDay:values.landingsDay,landingsNight:values.landingsNight,movementEvidenceRecorded:sourceRequirements.movementMode==="FCL060_PF"?values.pilotFlying:undefined,takeoffsDay:values.takeoffsDay,takeoffsNight:values.takeoffsNight,approachesDay:values.approachesDay,approachesNight:values.approachesNight,launchMethod:values.launchMethod,launches:values.launches,nightTime:values.nightTime,ifrTime:values.ifrTime,note:partNote}}),normalized=normalizeFlightDraft(candidate);if(!normalized.data)return{error:`Flight ${index+1}: ${normalized.error||"Reviewed flight data is incomplete."}`};const input=normalized.data;let rate:RateSnapshot|null=noRateSnapshot;if(input.billingBasis){rate=priceCache.get(input.date)??noRateSnapshot;if(!priceCache.has(input.date)){rate=await resolvedPrice(userId,input.registration,input.date);if(rate===null)return{error:"This aircraft has invalid saved currency metadata. Correct its hourly rate before importing."};priceCache.set(input.date,rate)}}if(rate===null)return{error:"Invalid flight rate currency metadata."};prepared.push({part,stats,input,rate,suffix,connectedPicUserId:roleCrew.connectedPicUserId,fingerprint:flightFingerprint(userId,{date:input.date,registration:input.registration,offBlock:input.offBlock,takeoff:input.takeoff,departure:input.departure,arrival:input.arrival})})}
 if(new Set(prepared.map(item=>item.fingerprint)).size!==prepared.length)return{error:"Two imported sections have the same date, time and route. Adjust the split or times."};const existing=await Promise.all(prepared.map(item=>sql`SELECT id FROM flights WHERE user_id=${userId} AND date::text=${item.input.date} AND UPPER(TRIM(registration))=${item.input.registration} AND COALESCE(off_block,'')=${item.input.offBlock} AND (COALESCE(off_block,'')<>'' OR COALESCE(takeoff,'')=${item.input.takeoff}) AND UPPER(TRIM(COALESCE(departure,'')))=${item.input.departure} AND UPPER(TRIM(COALESCE(arrival,'')))=${item.input.arrival} LIMIT 1`));const repeated=existing.flat()[0] as {id:number|string}|undefined;if(repeated)return{error:ALREADY_SAVED_IMPORT,existingFlightId:Number(repeated.id)};
 const observations=online?new Map(online.points.map(p=>[new Date(p.ms).toISOString(),p])):null;
 let lastId=0;try{const fingerprints=[...new Set(prepared.map(item=>item.fingerprint))].sort(),locks=fingerprints.map(value=>sql`SELECT pg_advisory_xact_lock(hashtextextended(${value},0))`),inserts=prepared.map(item=>sql`WITH inserted AS (
  INSERT INTO flights(user_id,date,evidence,registration,aircraft_type,aircraft_class,regulatory_category,balloon_class,balloon_group,balloon_operation,launch_method,launches,departure,arrival,off_block,takeoff,landing,on_block,starts,commander,instructor,role,task,purpose_code,verification_name,verification_reference,price_per_hour,price_currency_code,price_currency_minor_units,price_per_hour_decimal,billing_basis,note,operation_type,engine_type,operator_name,flight_number,operation_context,landings_day,landings_night,movement_evidence_recorded,takeoffs_day,takeoffs_night,approaches_day,approaches_night,night_minutes,ifr_minutes,pic_minutes,copilot_minutes,dual_minutes,instructor_minutes)
  SELECT ${userId},${item.input.date},${item.input.evidence},${item.input.registration},${item.input.aircraftType},${item.input.aircraftClass},${item.input.regulatoryCategory},${item.input.balloonClass},${item.input.balloonGroup},${item.input.balloonOperation},${item.input.launchMethod},${item.input.launches},${item.input.departure},${item.input.arrival},${item.input.offBlock},${item.input.takeoff},${item.input.landing},${item.input.onBlock},${item.input.starts},${item.input.commander},${item.input.instructor},${item.input.role},${item.input.task},${item.input.purposeCode},${item.input.verificationName},${item.input.verificationReference},${item.rate.price_per_hour},${item.rate.currency_code},${item.rate.currency_minor_units},${item.rate.rate_decimal},${item.input.billingBasis},${item.input.note},${item.input.operationType},${item.input.engineType},${item.input.operatorName},${item.input.flightNumber},${item.input.operationContext},${item.input.landingsDay},${item.input.landingsNight},${item.input.movementEvidenceRecorded},${item.input.takeoffsDay},${item.input.takeoffsNight},${item.input.approachesDay},${item.input.approachesNight},${item.input.nightMinutes},${item.input.ifrMinutes},${item.input.picMinutes},${item.input.copilotMinutes},${item.input.dualMinutes},${item.input.instructorMinutes}
  WHERE (${item.connectedPicUserId}=0 OR EXISTS(
    SELECT 1 FROM users u
    WHERE u.id=${item.connectedPicUserId}
      AND u.id<>${userId}
      AND NULLIF(TRIM(u.display_name),'') IS NOT NULL
      AND EXISTS(
        SELECT 1 FROM pilot_connections pc
        WHERE pc.status='accepted'
          AND ((pc.requester_user_id=${userId} AND pc.recipient_user_id=u.id)
            OR (pc.recipient_user_id=${userId} AND pc.requester_user_id=u.id))
      )
  ))
    AND NOT EXISTS(SELECT 1 FROM flights WHERE user_id=${userId} AND date::text=${item.input.date} AND UPPER(TRIM(registration))=${item.input.registration} AND COALESCE(off_block,'')=${item.input.offBlock} AND (COALESCE(off_block,'')<>'' OR COALESCE(takeoff,'')=${item.input.takeoff}) AND UPPER(TRIM(COALESCE(departure,'')))=${item.input.departure} AND UPPER(TRIM(COALESCE(arrival,'')))=${item.input.arrival})
  RETURNING id
),connected_crew AS (
  INSERT INTO flight_connected_crew(source_flight_id,source_user_id,connected_user_id,intended_role,updated_at)
  SELECT inserted.id,${userId},${item.connectedPicUserId},'PIC',NOW()
  FROM inserted
  WHERE ${item.connectedPicUserId}>0
  RETURNING id
),track_insert AS (
  INSERT INTO flight_tracks(user_id,flight_id,file_name,imported_at,point_count,distance_km,start_utc,end_utc,min_alt_m,max_alt_m,coordinates_json,overview_coordinates_json,overview_version)
  SELECT ${userId},inserted.id,${item.suffix},NOW(),${item.stats.pointCount},${item.stats.distanceKm},${item.stats.startUtc},${item.stats.endUtc},${item.stats.minAlt},${item.stats.maxAlt},${observations?JSON.stringify(item.part.map(p=>{const fix=observations.get(p.time??"");return {...p,source:fix?.source,positionType:fix?.kind,ground:fix?.ground,geometric:fix?.geometric,stale:fix?.stale}})):JSON.stringify(item.part)},${JSON.stringify(overview(item.part))},1
  FROM inserted
  RETURNING flight_id
),validated AS (
  SELECT
    (SELECT id FROM inserted) flight_id,
    1/(SELECT COUNT(*)::integer FROM inserted) inserted_ok,
    1/(SELECT COUNT(*)::integer FROM track_insert) track_ok,
    CASE WHEN ${item.connectedPicUserId}>0 THEN 1/(SELECT COUNT(*)::integer FROM connected_crew) ELSE 1 END crew_ok
)
SELECT flight_id FROM validated WHERE inserted_ok=1 AND track_ok=1 AND crew_ok=1`);
 if(online)locks.push(consumeSection(userId,online.track,online.part,"added"));
 const results=await sql.transaction([...locks,...inserts]);const insertResults=results.slice(locks.length) as Array<Array<{flight_id:number|string}>>;if(insertResults.length!==prepared.length||insertResults.some(rows=>!Number(rows?.[0]?.flight_id)))throw new Error("Import did not return every flight id");lastId=Number(insertResults.at(-1)?.[0]?.flight_id);if(!lastId)throw new Error("Import did not return a flight id")}catch(error){for(const item of prepared){const id=await existingFlightId(userId,item.input);if(id)return{error:ALREADY_SAVED_IMPORT,existingFlightId:id}}console.error("reviewed-import-transaction-failed",online?"inbox transaction rolled back":error);return{error:"Import failed and the transaction was rolled back. No partial flights were created."}}
 if(online)revalidatePath("/flights/inbox");
 revalidatePath("/dashboard");revalidatePath("/flights");revalidatePath("/map");
 if(completionIntent==="certify"&&prepared.length===1){
   const certification=await certifyStoredFlight(userId,lastId,undefined,sourceRequirements.movementMode==="FCL060_PF"?prepared[0].input.pilotFlying:"not-asked",true);
   if(certification.status==="certified"||certification.status==="already-certified"){
     revalidateFlightCertificationViews(lastId);
     redirect(`/flights/${lastId}?certified=1${certification.status==="certified"&&certification.recencyPending?"&recency=later":""}`);
   }
   const outcome=certification.status==="blocked"?"blocked":"deferred";
   redirect(`/flights/${lastId}?tab=overview&saved=1&certify=${outcome}`);
 }
 redirect(`/flights/${lastId}?tab=logbook&saved=1`)
}

export async function updateFlight(id:number,_:FlightActionState,form:FormData):Promise<FlightActionState>{
  const{userId}=await requireUser();await ensureDatabaseOptimizations();await Promise.all([ensureV159Schema(),ensureV162Schema(),ensureV164Schema(),ensureV166Schema()]);if(!Number.isSafeInteger(id)||id<=0)return{error:"Invalid record."};
  const existingRows=await sql`SELECT registration,date::text date,price_per_hour,price_currency_code AS currency_code,price_currency_minor_units AS currency_minor_units,price_per_hour_decimal::text AS rate_decimal,locked_at,certified_at,record_revision,COALESCE(evidence,'') evidence,COALESCE(aircraft_type,'') aircraft_type,COALESCE(aircraft_class,'') aircraft_class,COALESCE(regulatory_category,'') regulatory_category,COALESCE(balloon_class,'') balloon_class,COALESCE(balloon_group,'') balloon_group,COALESCE(purpose_code,'') purpose_code,COALESCE(task,'') task,xmin::text row_xmin FROM flights WHERE id=${id} AND user_id=${userId} LIMIT 1` as Array<StoredFlightAircraftContextRow&{row_xmin:string;date:string;record_revision:number|string|null;price_per_hour:number|null;currency_code:string|null;currency_minor_units:number|null;rate_decimal:string|null;locked_at:string|null;certified_at:string|null;purpose_code:string;task:string}>;
  const existing=existingRows[0];if(!existing)return{error:"Flight not found or access denied."};if(existing.locked_at)return{error:"This flight is locked. Unlock it before editing."};if(existing.certified_at)return{error:"This flight is certified. Open a correction revision before editing."};
  // The form replaces the whole flight and its expenses, so it must be based on the copy that is stored now.
  const rowVersion=formVersion(form),expensesVersion=form.get("expensesVersion");if(rowVersion===null||typeof expensesVersion!=="string"||rowVersion!==existing.row_xmin)return staleRecord("flight");
  const existingPurposeCodes=normalizeFlightPurposeCodes([existing.purpose_code,...flightPurposeCodesFromTask(existing.task)]),parsed=parseFlightInput(form,{existingPurposeCodes}),expenseResult=parseFlightExpenses(form);if(!parsed.data)return{error:parsed.error};if(!expenseResult.data)return{error:expenseResult.error};
  const f=parsed.data,countError=blankCountError(form,f);if(countError)return{error:countError};if(pilotFlyingUnanswered(form,f))return{error:PILOT_FLYING_REQUIRED};
  const picResolution=await resolveSafetyPilotPicForSave({sourceUserId:userId,role:f.role,evidence:f.evidence,commander:f.commander,form});if(!picResolution.ok)return{error:picResolution.error};const connectedPicUserId=picResolution.connectedUserId,commander=picResolution.commander;
  if(connectedPicUserId>0&&existing.certified_at)return{error:"Connected Actual PIC can only be changed on an editable draft or correction."};
  const departure=canonicalAirportIdent(f.departure),arrival=canonicalAirportIdent(f.arrival),expenseJson=JSON.stringify(expenseResult.data.map(item=>({category:item.category,label:item.label,amount_minor:item.amountMinor,currency:item.currency,amount_encoding:item.amountEncoding,amount_minor_units:item.amountMinorUnits})));
  const authorityKind=resolveFlightAircraftContextAuthority({mode:"UPDATE",storedRegistration:existing.registration,submittedRegistration:f.registration});
  let persistedAircraftContext=flightAircraftContextFromInput(f);
  // A never certified draft with class OTHER takes the corrected aircraft profile, including make, model and variant.
  const repairsClass=authorityKind.authority==="SNAPSHOT"&&aircraftContextRepairable({aircraftClass:existing.aircraft_class,certifiedAt:existing.certified_at,recordRevision:existing.record_revision})&&classifySnapshotAircraftContextChange(storedFlightAircraftContext(existing),flightAircraftContextFromForm(form))==="CHANGED";
  let repairedIdentity:{make:string;model:string;variant:string}|null=null;
  if(authorityKind.authority==="PROFILE"||repairsClass){
    const profile=await aircraftAuthorityProfile(userId,authorityKind.submittedRegistration,false);if(!profile)return{error:"Selected aircraft profile is unavailable. Choose an aircraft from your Aircraft workspace before saving this flight."};
    const authority=authorizeProfileFlightContext(profile,flightAircraftContextFromForm(form));if(!authority.context)return{error:authority.error||"Selected aircraft profile needs configuration before saving this flight."};
    persistedAircraftContext=authority.context;
    if(repairsClass)repairedIdentity={make:String(profile.aircraft_make??"").trim(),model:String(profile.aircraft_model??"").trim()||authority.context.aircraftType,variant:String(profile.aircraft_variant??"").trim()};
  }else{
    const storedContext=storedFlightAircraftContext(existing),rawSubmitted=flightAircraftContextFromForm(form);
    const storedCategory=String(existing.regulatory_category??"").trim(),submittedCategory=String(rawSubmitted.regulatoryCategory??"").trim().toUpperCase();
    const legacyCategoryPresentationOnly=!storedCategory&&submittedCategory===f.regulatoryCategory
      &&String(rawSubmitted.evidence??"").trim().toUpperCase()===String(existing.evidence??"").trim().toUpperCase()
      &&String(rawSubmitted.aircraftClass??"").trim().toUpperCase()===String(existing.aircraft_class??"").trim().toUpperCase()
      &&String(rawSubmitted.balloonClass??"").trim().toUpperCase()===String(existing.balloon_class??"").trim().toUpperCase()
      &&String(rawSubmitted.balloonGroup??"").trim().toUpperCase()===String(existing.balloon_group??"").trim().toUpperCase()
      &&String(rawSubmitted.aircraftType??"").trim()===String(existing.aircraft_type??"").trim();
    const submittedForSnapshot=legacyCategoryPresentationOnly?{...rawSubmitted,regulatoryCategory:""}:rawSubmitted;
    const authority=authorizeUnchangedSnapshotFlightContext(storedContext,submittedForSnapshot);if(!authority.context)return{error:authority.error||"Stored aircraft context could not be preserved safely."};
    persistedAircraftContext=authority.context;
  }
  const storedRate=validateRateSnapshot(existing);if(storedRate===null)return{error:"This flight has invalid saved currency metadata. Resolve it before editing."};
  const rate=!f.billingBasis?noRateSnapshot:shouldResolveStoredPrice(existing,f.registration,f.date)?await resolvedPrice(userId,f.registration,f.date):storedRate;
  if(rate===null)return{error:"The selected aircraft rate has invalid currency metadata. Correct the rate before saving."};
  // The check runs before the lock for its message and inside the update for certainty: an unchanged identity stays editable.
  const identity={date:f.date,registration:f.registration,offBlock:f.offBlock,takeoff:f.takeoff,departure,arrival};
  if(await becomesDuplicateFlight(userId,id,identity))return{error:DUPLICATE_FLIGHT};
  const results=await sql.transaction([
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${flightFingerprint(userId,identity)},0))`,
  // Waits for a save that is running, so that the update sees its flight and its expenses.
  sql`SELECT id FROM flights WHERE id=${id} AND user_id=${userId} FOR UPDATE`,
  sql`WITH updated AS (
    UPDATE flights flight SET date=${f.date},evidence=${persistedAircraftContext.evidence},registration=${f.registration},aircraft_type=${persistedAircraftContext.aircraftType},aircraft_make=COALESCE(${repairedIdentity?.make??null}::text,aircraft_make),aircraft_model=COALESCE(${repairedIdentity?.model??null}::text,aircraft_model),aircraft_variant=COALESCE(${repairedIdentity?.variant??null}::text,aircraft_variant),aircraft_class=${persistedAircraftContext.aircraftClass},regulatory_category=${persistedAircraftContext.regulatoryCategory},balloon_class=${persistedAircraftContext.balloonClass},balloon_group=${persistedAircraftContext.balloonGroup},balloon_operation=${f.balloonOperation},launch_method=${f.launchMethod},launches=${f.launches},departure=${departure},arrival=${arrival},off_block=${f.offBlock},takeoff=${f.takeoff},landing=${f.landing},on_block=${f.onBlock},starts=${f.starts},commander=${commander},instructor=${f.instructor},role=${f.role},task=${f.task},purpose_code=${f.purposeCode},price_per_hour=${rate.price_per_hour},price_currency_code=${rate.currency_code},price_currency_minor_units=${rate.currency_minor_units},price_per_hour_decimal=${rate.rate_decimal},billing_basis=${f.billingBasis},note=${f.note},operation_type=${f.operationType},engine_type=${f.engineType},operator_name=${f.operatorName},flight_number=${f.flightNumber},operation_context=${f.operationContext},landings_day=${f.landingsDay},landings_night=${f.landingsNight},movement_evidence_recorded=${f.movementEvidenceRecorded},takeoffs_day=${f.takeoffsDay},takeoffs_night=${f.takeoffsNight},approaches_day=${f.approachesDay},approaches_night=${f.approachesNight},night_minutes=${f.nightMinutes},ifr_minutes=${f.ifrMinutes},pic_minutes=${f.picMinutes},copilot_minutes=${f.copilotMinutes},dual_minutes=${f.dualMinutes},instructor_minutes=${f.instructorMinutes},verification_name=${f.verificationName},verification_reference=${f.verificationReference}
    WHERE flight.id=${id} AND flight.user_id=${userId} AND flight.locked_at IS NULL AND flight.certified_at IS NULL
      AND flight.xmin::text=${rowVersion}
      AND COALESCE((SELECT string_agg(e.id::text,',' ORDER BY e.id) FROM flight_expenses e WHERE e.flight_id=flight.id AND e.user_id=${userId}),'')=${expensesVersion}
      AND (${connectedPicUserId}=0 OR flight.certified_at IS NULL)
      AND (${connectedPicUserId}=0 OR EXISTS(
        SELECT 1 FROM users u
        WHERE u.id=${connectedPicUserId}
          AND u.id<>${userId}
          AND NULLIF(TRIM(u.display_name),'') IS NOT NULL
          AND EXISTS(
            SELECT 1 FROM pilot_connections pc
            WHERE pc.status='accepted'
              AND ((pc.requester_user_id=${userId} AND pc.recipient_user_id=u.id)
                OR (pc.recipient_user_id=${userId} AND pc.requester_user_id=u.id))
          )
      ))
      AND (EXISTS(SELECT 1 FROM flights WHERE id=flight.id AND user_id=${userId} AND date::text=${f.date} AND UPPER(TRIM(registration))=${f.registration} AND COALESCE(off_block,'')=${f.offBlock} AND (COALESCE(off_block,'')<>'' OR COALESCE(takeoff,'')=${f.takeoff}) AND UPPER(TRIM(COALESCE(departure,'')))=${departure} AND UPPER(TRIM(COALESCE(arrival,'')))=${arrival})
        OR NOT EXISTS(SELECT 1 FROM flights WHERE id<>flight.id AND user_id=${userId} AND date::text=${f.date} AND UPPER(TRIM(registration))=${f.registration} AND COALESCE(off_block,'')=${f.offBlock} AND (COALESCE(off_block,'')<>'' OR COALESCE(takeoff,'')=${f.takeoff}) AND UPPER(TRIM(COALESCE(departure,'')))=${departure} AND UPPER(TRIM(COALESCE(arrival,'')))=${arrival}))
    RETURNING flight.id,flight.xmin::text row_xmin,COALESCE(flight.record_revision,1)::int record_revision
  ),deleted_expenses AS (
    DELETE FROM flight_expenses WHERE flight_id=${id} AND user_id=${userId} AND EXISTS(SELECT 1 FROM updated) RETURNING id
  ),expense_rows AS (
    INSERT INTO flight_expenses(user_id,flight_id,category,label,amount_minor,currency,amount_encoding,amount_minor_units)
    SELECT ${userId},${id},e.category,e.label,e.amount_minor,e.currency,e.amount_encoding,e.amount_minor_units
    FROM jsonb_to_recordset(${expenseJson}::jsonb) AS e(category text,label text,amount_minor bigint,currency text,amount_encoding text,amount_minor_units smallint)
    WHERE EXISTS(SELECT 1 FROM updated)
    RETURNING id
  ),deleted_link AS (
    DELETE FROM flight_connected_crew
    WHERE source_flight_id=${id} AND source_user_id=${userId} AND intended_role='PIC'
      AND ${connectedPicUserId}=0 AND EXISTS(SELECT 1 FROM updated)
    RETURNING id
  ),connected_link AS (
    INSERT INTO flight_connected_crew(source_flight_id,source_user_id,connected_user_id,intended_role,updated_at)
    SELECT updated.id,${userId},${connectedPicUserId},'PIC',NOW()
    FROM updated
    WHERE ${connectedPicUserId}>0
    ON CONFLICT(source_flight_id,intended_role) DO UPDATE
      SET source_user_id=EXCLUDED.source_user_id,connected_user_id=EXCLUDED.connected_user_id,updated_at=NOW()
    RETURNING id
  )
  SELECT id,row_xmin,record_revision,COALESCE((SELECT string_agg(id::text,',' ORDER BY id) FROM expense_rows),'') expenses_version FROM updated`]);
  const rows=results[2] as Array<{id:number|string;row_xmin:string;record_revision:number|string;expenses_version:string}>;
  if(!rows[0]){
    if(connectedPicUserId>0){const recheck=await resolveSafetyPilotPicForSave({sourceUserId:userId,role:f.role,evidence:f.evidence,commander:f.commander,form});if(!recheck.ok)return{error:recheck.error}}
    if(await becomesDuplicateFlight(userId,id,identity))return{error:DUPLICATE_FLIGHT};
    return staleRecord("flight");
  }
  const saved={rowVersion:rows[0].row_xmin,expensesVersion:rows[0].expenses_version};
  revalidatePath("/dashboard");revalidatePath("/flights");revalidatePath(`/flights/${id}`);
  if(String(form.get("intent")||"draft")==="certify"){
    let certification;
    try{
      certification=await certifyStoredFlight(userId,id,String(rows[0].row_xmin??""),f.pilotFlying,true);
    }catch(error){
      console.error("flight-correction-certification-failed",{userId,flightId:id,error});
      return{error:"Flight changes were saved, but certification status could not be confirmed. Reload the record before proceeding.",saved:true,...saved};
    }
    if(certification.status==="certified"){
      revalidateFlightCertificationViews(id);
      redirect(`/flights/${id}?certified=1${certification.status==="certified"&&certification.recencyPending?"&recency=later":""}`);
    }
    if(certification.status==="blocked")return{error:`Changes saved as a draft, but certification was blocked: ${certification.issues.map(issue=>issue.message).join(" · ")}`,saved:true,...saved};
    return{error:"Flight changes were saved, but certification did not complete or the record changed concurrently. Reload and verify the record before proceeding.",saved:true,...saved};
  }
  return{success:"Flight changes saved.",...saved};
}
export async function saveFlightExpenses(id:number,_:FlightActionState,form:FormData):Promise<FlightActionState>{const{userId}=await requireUser();await ensureDatabaseOptimizations();await ensureV159Schema();if(!Number.isSafeInteger(id)||id<=0)return{error:"Invalid flight."};const owned=await sql`SELECT id FROM flights WHERE id=${id} AND user_id=${userId} LIMIT 1`;if(!owned[0])return{error:"Flight not found or access denied."};const expensesVersion=form.get("expensesVersion");if(typeof expensesVersion!=="string")return staleRecord("expense list");const parsed=parseFlightExpenses(form);if(!parsed.data)return{error:parsed.error};const expenseJson=JSON.stringify(parsed.data.map(item=>({category:item.category,label:item.label,amount_minor:item.amountMinor,currency:item.currency,amount_encoding:item.amountEncoding,amount_minor_units:item.amountMinorUnits})));let result:Array<Array<{id:number|string}>>;try{result=await sql.transaction([sql`SELECT f.id FROM flights f WHERE f.id=${id} AND f.user_id=${userId} FOR UPDATE`,sql`SELECT 1/(CASE WHEN COALESCE(string_agg(e.id::text,',' ORDER BY e.id),'')=${expensesVersion} THEN 1 ELSE 0 END) current FROM flight_expenses e WHERE e.flight_id=${id} AND e.user_id=${userId}`,sql`DELETE FROM flight_expenses WHERE flight_id=${id} AND user_id=${userId} AND EXISTS(SELECT 1 FROM flights f WHERE f.id=${id} AND f.user_id=${userId})`,sql`INSERT INTO flight_expenses(user_id,flight_id,category,label,amount_minor,currency,amount_encoding,amount_minor_units) SELECT ${userId},f.id,e.category,e.label,e.amount_minor,e.currency,e.amount_encoding,e.amount_minor_units FROM flights f CROSS JOIN jsonb_to_recordset(${expenseJson}::jsonb) AS e(category text,label text,amount_minor bigint,currency text,amount_encoding text,amount_minor_units smallint) WHERE f.id=${id} AND f.user_id=${userId} RETURNING id`]) as Array<Array<{id:number|string}>>}catch(error){if(isDivisionByZero(error))return staleRecord("expense list");console.error("save-flight-expenses-transaction-failed",error);return{error:"Expenses could not be saved safely. Existing data is unchanged."}}if(!result[0]?.[0])return{error:"Flight changed while saving expenses. Please reopen the flight and try again."};revalidatePath(`/flights/${id}`);revalidatePath("/flights");revalidatePath("/dashboard");return{success:"Expenses saved.",expensesVersion:result[3].map(row=>Number(row.id)).sort((a,b)=>a-b).join(",")}}
export async function deleteFlight(id:number){const{userId}=await requireUser();await ensureDatabaseOptimizations();if(!Number.isSafeInteger(id)||id<=0)return;let deleted=false;try{deleted=await moveFlightToTrash(userId,id)}catch(error){console.error("flight-trash-transaction-failed",error);redirect(`/flights/${id}?trash=error`)}if(!deleted)redirect(`/flights/${id}?trash=blocked`);revalidatePath("/dashboard");revalidatePath("/flights");revalidatePath("/map");revalidatePath("/data");revalidatePath("/export");redirect("/flights")}
/** The record starts at Off-block, so an estimate that falls before midnight cannot be combined with this date. */
const offBlockDayBefore=(check:{track:string;offBlock:string;dayBefore:string})=>`The track takes off at ${check.track} UTC, so the estimated Off-block ${check.offBlock} falls on the previous UTC day. Enter Off-block yourself in Logbook data. If the aircraft really left before midnight, the flight date is ${check.dayBefore}.`;
/** Which times a track cannot give, for a sentence shown to the pilot. Empty when it has both. */
const missingTrackTimes=(flight:GpsFlight)=>[flight.takeoffMissing&&missingTimeText("take-off",flight.takeoffMissing),flight.landingMissing&&missingTimeText("landing",flight.landingMissing)].filter(Boolean).join(" ");
const TRACK_FLIGHT_CHANGED="The flight changed while the track was being saved. Reopen the flight and try again.";
/** SQLSTATE 22012. The local psql adapter reports only the message. */
const isDivisionByZero=(error:unknown)=>(error as {code?:unknown}|null)?.code==="22012"||error instanceof Error&&/ERROR:\s+division by zero/.test(error.message);
type StoredTimesRow={id:number|string;date:string;departure:string;arrival:string;row_xmin:string;locked_at:string|null;off_block:string;takeoff:string;landing:string;on_block:string;role:string;evidence:string;aircraft_class:string;regulatory_category:string;night_minutes:number;ifr_minutes:number;pic_minutes:number;copilot_minutes:number;dual_minutes:number;instructor_minutes:number};
async function storedTimesRow(userId:number,flightId:number){await ensureV162Schema();const rows=await sql`SELECT id,COALESCE(date::text,'') date,xmin::text row_xmin,locked_at,COALESCE(off_block,'') off_block,COALESCE(takeoff,'') takeoff,COALESCE(landing,'') landing,COALESCE(on_block,'') on_block,COALESCE(role,'') role,COALESCE(evidence,'') evidence,COALESCE(aircraft_class,'') aircraft_class,COALESCE(regulatory_category,'') regulatory_category,COALESCE(night_minutes,0) night_minutes,COALESCE(ifr_minutes,0) ifr_minutes,COALESCE(pic_minutes,0) pic_minutes,COALESCE(copilot_minutes,0) copilot_minutes,COALESCE(dual_minutes,0) dual_minutes,COALESCE(instructor_minutes,0) instructor_minutes,COALESCE(departure,'') departure,COALESCE(arrival,'') arrival FROM flights WHERE id=${flightId} AND user_id=${userId}` as StoredTimesRow[];return rows[0]??null}
/**
 * Attaches a track. The flight's own values stay as they are unless the pilot ticked `fillBlank`, and
 * even then only for a track of the same UTC date. A track of another date needs `attachOtherDate`.
 */
export async function attachKmlTrack(flightId:number,_:FlightActionState,form:FormData):Promise<FlightActionState>{
  const{userId}=await requireUser();await ensureDatabaseOptimizations();if(!Number.isSafeInteger(flightId)||flightId<=0)return{error:"Invalid flight."};
  const stored=await storedTimesRow(userId,flightId);if(!stored)return{error:"Flight not found."};if(stored.locked_at)return{error:"Unlock the flight before changing its GPS track."};
  const file=form.get("kml");if(!(file instanceof File)||!file.size)return{error:"Select a KML, GPX or CSV file."};
  const sizeError=trackFileSizeError(file.size);if(sizeError)return{error:sizeError};
  let points,sourceProblem;try{const source=await file.text();points=parseTrackFile(source,file.name);sourceProblem=trackPointsProblem(source,file.name,points)}catch{return{error:"File could not be read."}}if(sourceProblem)return{error:sourceProblem};
  const stats=trackStats(points),envelope=flightEnvelope(points),replace=Boolean(form.get("replace")),fillBlank=form.get("fillBlank")==="yes",sameDate=trackDateCheck(stored.date,stored.off_block||(fillBlank?"":stored.takeoff),envelope);
  if(sameDate.status==="off-block-day-before"&&fillBlank)return{error:`Nothing was saved. ${offBlockDayBefore(sameDate)}`};
  if(sameDate.status==="unknown"&&fillBlank)return{error:"This track has no usable UTC times, so it cannot fill blank fields. Untick that option to add it as a route only."};
  if(sameDate.status==="mismatch"&&(fillBlank||form.get("attachOtherDate")!=="yes"))return{trackDateMismatch:true,error:`Nothing was saved. ${trackDateDifference(sameDate)} ${sameDate.localDateHint?`Correct the flight date in Logbook data to the UTC date, or attach the file as a track only.`:"Choose the right file, or correct the flight date in Logbook data (it is the UTC date)."}${fillBlank?" A track of another date cannot fill blank fields.":""}`};
  // A log that starts or ends in flight shows neither the airport nor the time.
  const flight=fillBlank?await detectTrackFlight(userId,points):null,[departure,arrival]=await Promise.all([flight&&!airportUnknown(flight.takeoffMissing)?nearestAirport(userId,envelope.departureCandidates):null,flight&&!airportUnknown(flight.landingMissing)?nearestAirport(userId,envelope.arrivalCandidates):null]),found=flight?.envelope??envelope,off=localParts(found.offBlockUtc),takeoff=localParts(found.takeoffUtc),landing=localParts(found.landingUtc),on=localParts(found.onBlockUtc),fill=(value:string,gps:{time:string}|null)=>value.trim()||!fillBlank?value:gps?.time||"",times:FlightTimeline={offBlock:fill(stored.off_block,off),takeoff:fill(stored.takeoff,takeoff),landing:fill(stored.landing,landing),onBlock:fill(stored.on_block,on)},timesChanged=times.offBlock!==stored.off_block||times.takeoff!==stored.takeoff||times.landing!==stored.landing||times.onBlock!==stored.on_block;
  // Filling blank times changes the flight time, so function time must follow. A track that leaves the times alone leaves the minutes alone.
  let minutes={picMinutes:stored.pic_minutes,copilotMinutes:stored.copilot_minutes,dualMinutes:stored.dual_minutes,instructorMinutes:stored.instructor_minutes};if(timesChanged){const credit=reallocateStoredFlight(stored,times);if(credit.error!==undefined)return{error:`The track was not saved. ${credit.error} Review the flight in Logbook data, save it, then add the track again.`};minutes=credit.allocation}
  if(await becomesDuplicateFlight(userId,flightId,{offBlock:times.offBlock,takeoff:times.takeoff,departure:stored.departure.trim()?undefined:departure?.ident,arrival:stored.arrival.trim()?undefined:arrival?.ident}))return{error:DUPLICATE_FLIGHT};
  const queries=[sql`SELECT f.id FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.locked_at IS NULL FOR UPDATE`];if(replace){queries.push(sql`DELETE FROM track_points WHERE user_id=${userId} AND track_id IN(SELECT id FROM flight_tracks WHERE user_id=${userId} AND flight_id=${flightId}) AND EXISTS(SELECT 1 FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.locked_at IS NULL)`);queries.push(sql`DELETE FROM flight_tracks WHERE user_id=${userId} AND flight_id=${flightId} AND EXISTS(SELECT 1 FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.locked_at IS NULL)`)}queries.push(sql`INSERT INTO flight_tracks(user_id,flight_id,file_name,imported_at,point_count,distance_km,start_utc,end_utc,min_alt_m,max_alt_m,coordinates_json,overview_coordinates_json,overview_version) SELECT ${userId},f.id,${file.name.slice(0,240)},NOW(),${stats.pointCount},${stats.distanceKm},${stats.startUtc},${stats.endUtc},${stats.minAlt},${stats.maxAlt},${JSON.stringify(points)},${JSON.stringify(overview(points))},1 FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.locked_at IS NULL RETURNING id`);// The times above were computed from the row read earlier. If that row changed, this guard fails on
  // purpose with division by zero and rolls everything back. It is the only division in the transaction.
  queries.push(sql`SELECT 1/COUNT(*)::integer unchanged FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.xmin::text=${stored.row_xmin}`);queries.push(sql`UPDATE flights SET departure=CASE WHEN NULLIF(TRIM(COALESCE(departure,'')),'') IS NULL THEN ${departure?.ident||""} ELSE departure END,arrival=CASE WHEN NULLIF(TRIM(COALESCE(arrival,'')),'') IS NULL THEN ${arrival?.ident||""} ELSE arrival END,off_block=${times.offBlock},takeoff=${times.takeoff},landing=${times.landing},on_block=${times.onBlock},pic_minutes=${minutes.picMinutes},copilot_minutes=${minutes.copilotMinutes},dual_minutes=${minutes.dualMinutes},instructor_minutes=${minutes.instructorMinutes} WHERE id=${flightId} AND user_id=${userId} AND locked_at IS NULL RETURNING id`);let saved:Array<Array<{id:number|string}>>;try{saved=await sql.transaction(queries) as Array<Array<{id:number|string}>>}catch(error){if(isDivisionByZero(error))return{error:TRACK_FLIGHT_CHANGED};console.error("attach-track-transaction-failed",error);return{error:"GPS track could not be saved safely. Existing data is unchanged."}}const uploaded=(saved[replace?3:1]??[])[0],updated=(saved[saved.length-1]??[])[0],locked=(saved[0]??[])[0];if(!locked||!uploaded||!updated)return{error:TRACK_FLIGHT_CHANGED};revalidatePath(`/flights/${flightId}`);revalidatePath("/map");revalidatePath("/dashboard");
  if(sameDate.status==="unknown")return{success:"Saved as a route only. The file has no usable times, so it cannot be compared with this flight."};
  if(sameDate.status==="mismatch")return{success:"Saved as a track only. Its date does not match this flight, so no times or airports were taken from it."};
  if(!fillBlank)return{success:"GPS track saved. The flight's own times and airports were not changed."};
  const estimates=[!stored.off_block&&times.offBlock&&`Off-block ${times.offBlock}`,!stored.on_block&&times.onBlock&&`On-block ${times.onBlock}`].filter(Boolean).join(" and ");
  const missing=flight?missingTrackTimes(flight):"",left=[flight?.takeoffMissing&&(!times.offBlock||!times.takeoff||!stored.departure.trim()&&!departure),flight?.landingMissing&&(!times.landing||!times.onBlock||!stored.arrival.trim()&&!arrival)].some(Boolean);
  return{success:`GPS track saved and blank fields filled from it. ${left?`${missing} The times and airports it cannot give were left blank. `:""}${estimates?`${estimates} UTC ${estimates.includes(" and ")?"are estimates":"is an estimate"} (${BLOCK_ESTIMATE_TAXI_MINUTES} minutes of taxi assumed). `:""}Check the values in Logbook data before certifying.`};
}
export async function deleteTrack(flightId:number,form:FormData){const{userId}=await requireUser();await ensureDatabaseOptimizations();const trackId=Number(form.get("trackId"));if(!Number.isSafeInteger(flightId)||flightId<=0||!Number.isSafeInteger(trackId)||trackId<=0)return;const owned=await sql`SELECT t.id,f.locked_at FROM flight_tracks t JOIN flights f ON f.id=t.flight_id AND f.user_id=t.user_id WHERE t.id=${trackId} AND t.flight_id=${flightId} AND t.user_id=${userId} LIMIT 1` as Array<{id:number;locked_at:string|null}>;if(!owned[0]||owned[0].locked_at)return;try{await createStoredBackup(userId,"pre_restore")}catch(error){console.error("pre-track-delete-backup-failed",error);return}let deleted:Array<Array<{id:number|string}>>;try{deleted=await sql.transaction([sql`SELECT f.id FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.locked_at IS NULL FOR UPDATE`,sql`DELETE FROM track_points WHERE user_id=${userId} AND track_id=${trackId} AND EXISTS(SELECT 1 FROM flight_tracks t WHERE t.id=${trackId} AND t.flight_id=${flightId} AND t.user_id=${userId}) AND EXISTS(SELECT 1 FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.locked_at IS NULL)`,sql`DELETE FROM flight_tracks WHERE id=${trackId} AND flight_id=${flightId} AND user_id=${userId} AND EXISTS(SELECT 1 FROM flights f WHERE f.id=${flightId} AND f.user_id=${userId} AND f.locked_at IS NULL) RETURNING id`]) as Array<Array<{id:number|string}>>}catch(error){console.error("delete-track-transaction-failed",error);return}if(!deleted[0]?.[0]||!deleted[2]?.[0])return;revalidatePath(`/flights/${flightId}`);revalidatePath("/map");revalidatePath("/dashboard");revalidatePath("/data");revalidatePath("/export")}
export async function applyGpsTimes(flightId:number,_:FlightActionState,_form:FormData):Promise<FlightActionState>{
  const{userId}=await requireUser();await ensureDatabaseOptimizations();if(!Number.isSafeInteger(flightId)||flightId<=0)return{error:"Invalid flight."};
  const stored=await storedTimesRow(userId,flightId);if(!stored)return{error:"Flight not found."};if(stored.locked_at)return{error:"Unlock the flight before applying GPS times."};
  const tracks=await sql`SELECT coordinates_json FROM flight_tracks WHERE user_id=${userId} AND flight_id=${flightId} ORDER BY start_utc NULLS LAST,id LIMIT 1` as Array<{coordinates_json:string}>;if(!tracks[0])return{error:"Flight has no usable GPS track."};
  let points;try{points=JSON.parse(tracks[0].coordinates_json)}catch{return{error:"Flight has no usable GPS track."}}if(!Array.isArray(points)||points.length<2)return{error:"Flight has no usable GPS track."};
  const noTimes={error:"The GPS track has no usable UTC times. Nothing was changed."},whole=flightEnvelope(points);if(!localParts(whole.takeoffUtc)||!localParts(whole.landingUtc))return noTimes;
  // The stored times are those of the checked detection, the same ones the review shows.
  const flight=await detectTrackFlight(userId,points),missing=missingTrackTimes(flight);if(missing)return{error:`GPS times were not applied. ${missing} Enter the times in Logbook data.`};
  const{envelope}=flight,off=localParts(envelope.offBlockUtc),takeoff=localParts(envelope.takeoffUtc),landing=localParts(envelope.landingUtc),on=localParts(envelope.onBlockUtc);if(!off||!takeoff||!landing||!on)return noTimes;
  // The date is judged with the times that would be stored. The track replaces all four, unless only the estimated
  // Off-block does not fit the date: then the block times that the pilot recorded are kept.
  const estimated=trackDateCheck(stored.date,"",envelope),keepBlock=estimated.status!=="match"&&Boolean(stored.off_block)&&trackDateCheck(stored.date,stored.off_block,envelope).status==="match",sameDate:TrackDateCheck=keepBlock?{status:"match"}:estimated,offBlock=keepBlock?stored.off_block:off.time,onBlock=keepBlock&&stored.on_block||on.time;
  if(sameDate.status==="off-block-day-before")return{error:`GPS times were not applied. ${offBlockDayBefore(sameDate)}`};
  if(sameDate.status==="unknown")return{error:"The GPS track has no usable UTC times. Nothing was changed."};
  if(sameDate.status==="mismatch")return{error:`GPS times were not applied. ${trackDateDifference(sameDate)} Correct the flight date in Logbook data (it is the UTC date) or attach the right track.`};
  const credit=reallocateStoredFlight(stored,{offBlock,takeoff:takeoff.time,landing:landing.time,onBlock});if(credit.error!==undefined)return{error:`GPS times were not applied. ${credit.error} Review the flight in Logbook data and correct it there.`};
  if(await becomesDuplicateFlight(userId,flightId,{offBlock,takeoff:takeoff.time}))return{error:DUPLICATE_FLIGHT};
  const minutes=credit.allocation,updated=await sql`UPDATE flights SET off_block=${offBlock},takeoff=${takeoff.time},landing=${landing.time},on_block=${onBlock},pic_minutes=${minutes.picMinutes},copilot_minutes=${minutes.copilotMinutes},dual_minutes=${minutes.dualMinutes},instructor_minutes=${minutes.instructorMinutes} WHERE id=${flightId} AND user_id=${userId} AND locked_at IS NULL AND xmin::text=${stored.row_xmin} RETURNING id` as Array<{id:number|string}>;
  if(!updated[0])return{error:"The flight changed while GPS times were being applied. Reopen the flight and try again."};
  revalidatePath(`/flights/${flightId}`);revalidatePath("/flights");revalidatePath("/dashboard");return{success:keepBlock?`GPS Takeoff and Landing applied. The recorded Off-block ${offBlock}${stored.on_block?` and On-block ${onBlock}`:""} UTC ${stored.on_block?"were":"was"} kept, because the estimated Off-block ${off.time} is on another UTC day.${stored.on_block?"":` On-block ${onBlock} UTC is an estimate.`}`:"GPS times applied."};
}
export async function setFlightLock(flightId:number,form:FormData){const{userId}=await requireUser();await ensureDatabaseOptimizations();if(!Number.isSafeInteger(flightId)||flightId<=0)return;const lock=String(form.get("lock")||"")==="yes";if(lock)await sql`UPDATE flights SET locked_at=NOW(),locked_by_user_id=${userId} WHERE id=${flightId} AND user_id=${userId} AND locked_at IS NULL`;else await sql`UPDATE flights SET locked_at=NULL,locked_by_user_id=NULL WHERE id=${flightId} AND user_id=${userId} AND locked_at IS NOT NULL`;revalidatePath(`/flights/${flightId}`);revalidatePath("/flights");revalidatePath("/database")}
