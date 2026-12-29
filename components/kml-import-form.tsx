"use client";
import { EntryReviewSummary, type EntryReviewItem } from "@/components/entry-review-summary";

import { useActionState,useEffect,useMemo,useRef,useState } from "react";
import dynamic from "next/dynamic";
import { FlightOverlapCheck } from "@/components/flight-overlap-check";
import Link from "next/link";
import type { AircraftOption } from "@/lib/data/aircraft";
import type { AirportCandidate,AirportDetectionResult,AirportDetectionRequest,FlightActionState } from "@/app/(protected)/flights/actions";
import type { MapTrack,TrackPoint } from "@/lib/data/tracks";
import type { ImportReviewEvent } from "@/components/gps-import-review-player";
import { BLOCK_ESTIMATE_TAXI_MINUTES,inspectTrackFile,overview,splitPoints,suggestedSplitDetails,suggestedSplits,trackImportProblem,trackStats,type KmlPoint,type SplitSuggestion,type TrackFileFormat,type TrackQuality,type TrackSource } from "@/lib/track-processing";
import { airfieldLookupPoints,airportUnknown,detectGpsFlight,missingTimeText,type Airfield } from "@/lib/gps-flight-detection";
import { trackTimeBasis,utcParts,type TrackTimeBasis } from "@/lib/track-time";
import { BILLING_SHARES,parseOptionalBilling } from "@/lib/billing";
import { useUnsavedFormGuard } from "@/components/use-unsaved-form-guard";
import { isRestoring,useFormDraft } from "@/components/form-draft";
import type { FormDraft } from "@/lib/form-draft";
import { trackDigest } from "@/lib/track-digest";
import { describeFlight } from "@/lib/flight-draft-summary";
import { PendingActionButton } from "@/components/pending-action-button";
import { GPS_IMPORT_ROLES,gpsImportRequiresOperationEngine,gpsImportSourceRequirements,resolveGpsImportAircraftContext } from "@/lib/gps-import-integrity";
import { FLIGHT_NOTE_MAX,LAUNCH_METHODS } from "@/lib/flight-input";
import { useSelectAddedAircraft } from "@/components/added-aircraft";
import { pilotFlyingCountError,reviewWithLandingTotal,suggestedPilotFlyingCounts } from "@/lib/pilot-flying";
import { trackFileSizeError,TRACK_FILE_MAX_BYTES } from "@/lib/track-upload";
import { enteredField,suggestedLandings,blockEstimateUsed,blockTimesReady,gpsSourceReviewReady,landingTotalEntered,partFacts,possibleLandingsOpen,readTrackSource,reviewFor,nightSuggestions,withDetection,withLandingSuggestion,withPilotEdit,withPossibleLanding,withNightSuggestion,type GpsFlightReview as Review } from "@/lib/gps-import-review";
import { PossibleLandings } from "@/components/possible-landings";
import { PilotFlyingQuestion } from "@/components/pilot-flying-question";
import { DurationField } from "@/components/duration-field";
import { UtcTimeInput } from "@/components/utc-time-input";
import { ENGINE_TYPES,formatEasaDuration,OPERATION_TYPES } from "@/lib/easa-logbook";
import { roleCrewSpec } from "@/lib/role-crew";
import type { ConnectedPicOption } from "@/lib/flight-connected-crew";
import { type CivilTwilightNightTimeSuggestion } from "@/lib/civil-twilight";

const GpsImportReviewPlayer=dynamic(()=>import("@/components/gps-import-review-player").then(module=>module.GpsImportReviewPlayer),{ssr:false,loading:()=> <div className="track-map-loading">Loading visual GPS review…</div>});

/** What a kept review needs besides its fields: its file, the splits and the crew overrides. */
type KeptReview={file:string;/** The recording itself, because another one can have the same name and length. */digest:string;cuts:number[];overrides:PartRoleCrewOverride[];/** The fields of each flight that the pilot changed. */edited?:string[][]};
type Action=(state:FlightActionState,data:FormData)=>Promise<FlightActionState>;
type AirportAction=(requests:AirportDetectionRequest[])=>Promise<AirportDetectionResult>;
type Analysis={name:string;/** Why no flight can be made from this file; "" when it can. */problem:string;points:KmlPoint[];digest:string;suggested:number[];details:SplitSuggestion[];registration:string;timeBasis:TrackTimeBasis;format:TrackFileFormat;source:TrackSource;quality:TrackQuality};
/** The added aircraft is selected once a track is loaded, because loading a track clears the selection. */
const NO_REGISTRATIONS:string[]=[];
/** Room for the " · Reviewed import 20/20" text the server appends to split imports. */
const SPLIT_NOTE_SUFFIX=26;
type AirportOptions={departureCandidates:AirportCandidate[];arrivalCandidates:AirportCandidate[]};
type ImportBillingChoice=""|"BLOCK"|"AIR"|"INVALID";
type SafetyPilotMode="manual"|"connected";
type RoleCrewBuffer={role:(typeof GPS_IMPORT_ROLES)[number];instructor:string;commander:string;actualPicMode:SafetyPilotMode;connectedPicUserId:string};
type PartRoleCrewOverride={mode:"INHERIT"}|({mode:"OVERRIDE"}&RoleCrewBuffer);

const sourceLabel=(source:TrackSource)=>source==="adsbexchange"?"ADSBExchange":source==="flightradar24"?"Flightradar24":source==="skydemon"?"SkyDemon":"Generic GPS";
const regulatoryContextLabel=(value:string)=>({AEROPLANE:"Aeroplane · Part-FCL",SAILPLANE:"Sailplane · Part-SFCL",HELICOPTER:"Helicopter · Part-FCL",BALLOON:"Balloon · Part-BFCL",ULL:"ULL",OTHER:"Other"} as Record<string,string>)[value]||value;
const balloonClassLabel=(value:string)=>({HOT_AIR_BALLOON:"Hot-air balloon",GAS_BALLOON:"Gas balloon",HOT_AIR_AIRSHIP:"Hot-air airship",MIXED_BALLOON:"Mixed balloon"} as Record<string,string>)[value]||value;
const compactContextSummary=(parts:Array<string|undefined>)=>[...new Set(parts.filter((value):value is string=>Boolean(value)))].join(" · ");
function roleCrewBufferReady(buffer:RoleCrewBuffer,evidence:string,picConnections:ConnectedPicOption[]){
  const spec=roleCrewSpec(buffer.role,evidence);
  if(!spec)return false;
  if(spec.instructor==="required_save"&&!buffer.instructor.trim())return false;
  if(buffer.role!=="SAFETY PILOT")return true;
  if(buffer.actualPicMode==="manual")return spec.commander!=="external_resolver"||Boolean(buffer.commander.trim());
  const id=Number(buffer.connectedPicUserId);
  return Number.isSafeInteger(id)&&id>0&&picConnections.some(option=>option.id===id);
}
function roleCrewSummary(buffer:RoleCrewBuffer,picConnections:ConnectedPicOption[]){
  if(buffer.role==="DUAL")return `DUAL · ${buffer.instructor||"Instructor / PIC required"}`;
  if(buffer.role==="SAFETY PILOT"){
    const connected=picConnections.find(option=>String(option.id)===buffer.connectedPicUserId)?.name;
    return `SAFETY PILOT · ${buffer.actualPicMode==="connected"?(connected||"Accepted Connection required"):(buffer.commander||"Actual PIC required")}`;
  }
  return"PIC";
}

function inspect(source:string,name:string):Analysis{
  const inspection=inspectTrackFile(source,name),points=inspection.points;
  const registration=name.toUpperCase().replaceAll("_","-").match(/\bOK-?[A-Z]{3}\d{0,2}\b/)?.[0]?.replace(/^OK(?!-)/,"OK-")||"";
  const problem=trackImportProblem(source,name,points);
  return{name,problem,points,digest:trackDigest(points),suggested:suggestedSplits(points),details:suggestedSplitDetails(points),registration,timeBasis:trackTimeBasis(points),format:inspection.format,source:inspection.source,quality:inspection.quality};
}

function nightTimeUnavailableText(suggestion:CivilTwilightNightTimeSuggestion|null){
  if(!suggestion||suggestion.status==="AVAILABLE")return"H:MM · manual when GPS/SERA evidence is unavailable.";
  const reason=suggestion.reasons[0];
  if(reason==="SEGMENT_GAP_TOO_LARGE"){
    const gap=suggestion.affectedSegmentSeconds?Math.ceil(suggestion.affectedSegmentSeconds/60):null;
    return`GPS Night-time unavailable — ${gap?`${gap} minute `:""}track gap is too large for an exact civil-twilight result. Enter manually.`;
  }
  if(reason==="FLIGHT_TIMES_MISSING")return"GPS Night-time unavailable — enter Off-block and On-block, or Takeoff and Landing, first. Or enter Night time manually.";
  if(reason==="FLIGHT_TIMES_OUTSIDE_TRACK")return"GPS Night-time unavailable — the date and times of this flight do not match the track. Check them or enter Night time manually.";
  if(reason==="TRACK_DISCONTINUITY")return"GPS Night-time unavailable — track continuity is insufficient for an exact result. Enter manually.";
  if(reason==="TWILIGHT_CONFIDENCE_GUARD")return"GPS Night-time unavailable — the track is too close to the civil-twilight boundary for a confident automatic result. Enter manually.";
  if(reason==="MISSING_OR_AMBIGUOUS_TIMESTAMP")return"GPS Night-time unavailable — some track times are not explicit UTC/offset timestamps. Enter manually.";
  if(reason==="NON_MONOTONIC_TIMESTAMP")return"GPS Night-time unavailable — track timestamps are not monotonic. Enter manually.";
  if(reason==="INVALID_OR_UNSUPPORTED_POSITION")return"GPS Night-time unavailable — the track contains an invalid position. Enter manually.";
  if(reason==="UNSUPPORTED_SOLAR_ENVELOPE")return"GPS Night-time unavailable — part of the track is outside the supported solar-calculation envelope. Enter manually.";
  if(reason==="ZERO_DURATION_CONFLICT")return"GPS Night-time unavailable — two different GPS positions share the same timestamp. Enter manually.";
  if(reason==="CROSSING_UNRESOLVED")return"GPS Night-time unavailable — the civil-twilight crossing cannot be resolved exactly from this track. Enter manually.";
  return"GPS Night-time unavailable — there are too few usable GPS points for an exact result. Enter manually.";
}

function mapTrack(part:KmlPoint[],index:number,registration:string,review?:Review,maxPoints=900):MapTrack{
  return{id:index,flightId:index,date:review?.date||"",registration,departure:review?.departure||"",arrival:review?.arrival||"",evidence:"",distanceKm:trackStats(part).distanceKm,points:overview(part,maxPoints).map(point=>({...point,alt:point.alt??undefined,time:point.time??undefined})) as TrackPoint[]};
}

function eventTime(point:KmlPoint|undefined){const stamp=utcParts(point?.time||null);return stamp?`${stamp.time} UTC`:"Detected on profile"}
function importReviewEvents(analysis:Analysis,cuts:number[],facts:Array<ReturnType<typeof partFacts>>):ImportReviewEvent[]{
  const denominator=Math.max(1,analysis.points.length-1),boundaries=[0,...cuts.map(value=>value+1),analysis.points.length],events:ImportReviewEvent[]=[];
  cuts.forEach((cut,index)=>{const detail=analysis.details.find(item=>item.index===cut);events.push({position:Math.max(0,Math.min(1,(cut+.5)/denominator)),label:cuts.length>1?`Split ${index+1}`:"Split",kind:"split",detail:detail?.reason||eventTime(analysis.points[cut])})});
  for(let partIndex=0;partIndex<boundaries.length-1;partIndex++){
    const start=boundaries[partIndex],end=boundaries[partIndex+1],part=analysis.points.slice(start,end);if(part.length<2)continue;
    const flight=facts[partIndex]?.flight,prefix=boundaries.length>2?`F${partIndex+1} `:"";if(!flight)continue;
    const{envelope,touches,possible}=flight;
    if(!flight.takeoffMissing)events.push({position:(start+envelope.takeoffIndex)/denominator,label:`${prefix}Takeoff`,kind:"takeoff",detail:eventTime(part[envelope.takeoffIndex])});
    touches.forEach((touch,index)=>events.push({position:(start+touch.index)/denominator,label:`${prefix}T&G${touches.length>1?` ${index+1}`:""}`,kind:"touch-and-go",detail:`${eventTime(part[touch.index])} · ${touch.signal}`}));
    possible.forEach((event,index)=>events.push({position:(start+event.index)/denominator,label:`${prefix}Possible${possible.length>1?` ${index+1}`:""}`,kind:"possible-landing",detail:`${eventTime(part[event.index])} · landing?`}));
    if(!flight.landingMissing)events.push({position:(start+envelope.landingIndex)/denominator,label:`${prefix}Landing`,kind:"landing",detail:eventTime(part[envelope.landingIndex])});
  }
  return events.sort((a,b)=>a.position-b.position);
}

function Submit({ready,certifyReady,hasTrack,partCount,onReview}:{ready:boolean;certifyReady:boolean;hasTrack:boolean;partCount:number;onReview:()=>void}){
  if(!ready)return <button type="button" className="primary-button" disabled={!hasTrack} onClick={onReview}>{hasTrack?"Complete flight details":"Upload track first"}</button>;
  if(partCount===1)return <>
    <PendingActionButton className="secondary-button" name="intent" value="draft" pendingLabel="Saving draft…">Save draft</PendingActionButton>
    <PendingActionButton className="primary-button" name="intent" value="certify" pendingLabel="Saving & certifying…" disabled={!certifyReady}>Save &amp; certify flight</PendingActionButton>
  </>;
  return <PendingActionButton className="primary-button" name="intent" value="draft" pendingLabel={`Saving ${partCount} drafts…`}>{`Save ${partCount} flight drafts`}</PendingActionButton>;
}

function AirportReviewField({label,name,value,candidates,note,onChange}:{label:string;name:string;value:string;candidates:AirportCandidate[];/** Why nothing was filled in. */note:string;onChange:(value:string)=>void}){
  return <div className="airport-review-field">
    <label>{label}<input name={name} value={value} placeholder="LKPR" onChange={event=>onChange(event.target.value.toUpperCase())}/>{note?<small data-airport-unknown={label.toLowerCase()}>{note} {value?"Entered by you.":"Enter the airport."}</small>:null}</label>
    {candidates.length?<div className="airport-candidate-list" aria-label={`${label} airport candidates`}>{candidates.map(candidate=><button type="button" key={`${name}-${candidate.ident}`} className={value===candidate.ident?"selected":""} onClick={()=>onChange(candidate.ident)} title={`${candidate.name||candidate.ident} · ${candidate.source}`}><b>{candidate.ident}</b><span>{candidate.distanceKm.toFixed(1)} km</span><small>{candidate.confidence}</small></button>)}</div>:null}
  </div>;
}

const PF_COUNT_FIELDS=[["takeoffsDay","Day take-offs"],["approachesDay","Day approaches"],["takeoffsNight","Night take-offs"],["approachesNight","Night approaches"]] as const;
/** The pilot's own movements. GPS only suggests them, so every count stays editable. */
function PilotFlyingCounts({index,review,offered,error,helpId,onChange}:{index:number;review:Review;offered:ReturnType<typeof suggestedPilotFlyingCounts>;error:string;helpId:string;onChange:(patch:Partial<Review>)=>void}){
  const suggested=offered.takeoffsDay!=="",unchanged=suggested&&PF_COUNT_FIELDS.every(([field])=>review[field]===offered[field]);
  return <>
    <p id={helpId} className="value-origin-note"><span>{unchanged?"Suggested":suggested?"Manual":"Manual required"}</span>{unchanged?"GPS suggestion. Correct it if you did not fly every take-off and approach yourself, and add approaches that ended in a go-around.":suggested?`Entered by you. GPS suggested ${offered.takeoffsDay} day / ${offered.takeoffsNight} night take-offs and ${offered.approachesDay} day / ${offered.approachesNight} night approaches.`:"GPS cannot suggest these counts for the reviewed landing total. Enter all four; use 0 for none."}</p>
    <div className="movement-adjust-grid">{PF_COUNT_FIELDS.map(([field,label])=><label key={field}>{label}<input name={`part_${index}_${field}`} type="number" min="0" max="99" required value={review[field]} aria-describedby={helpId} aria-invalid={Boolean(error)&&field.startsWith("takeoffs")||undefined} onChange={event=>onChange({[field]:event.target.value})}/></label>)}</div>
    {error?<small className="field-message-error" role="alert">{error}</small>:null}
  </>;
}

function SafetyPilotFields({namePrefix="",mode,commander,connectedPicUserId,picConnections,commanderRequired,onMode,onCommander,onConnected}:{namePrefix?:string;mode:SafetyPilotMode;commander:string;connectedPicUserId:string;picConnections:ConnectedPicOption[];commanderRequired:boolean;onMode:(mode:SafetyPilotMode)=>void;onCommander:(value:string)=>void;onConnected:(value:string)=>void}){
  return <>
    <label><span>Actual PIC source <span className="field-hint" aria-hidden="true">Required</span></span><select name={`${namePrefix}actualPicMode`} value={mode} onChange={event=>onMode(event.target.value as SafetyPilotMode)} required><option value="manual">Manual</option><option value="connected" disabled={!picConnections.length}>Accepted Connection</option></select><small>Choose explicit text or a currently accepted FlyTally Connection.</small></label>
    {mode==="manual"?<label><span>Actual PIC {commanderRequired?<span className="field-hint" aria-hidden="true">Required</span>:null}</span><input name={`${namePrefix}commander`} value={commander} onChange={event=>onCommander(event.target.value)} required={commanderRequired}/><small>No invitation is sent when this import is saved.</small></label>:<label><span>Connected Actual PIC <span className="field-hint" aria-hidden="true">Required</span></span><select name={`${namePrefix}connectedPicUserId`} value={connectedPicUserId} onChange={event=>onConnected(event.target.value)} required><option value="">Select accepted Connection</option>{picConnections.map(option=><option key={option.id} value={option.id}>{option.name}</option>)}</select><small>The server rechecks the account ID and current Connection before saving.</small></label>}
  </>;
}

export function KmlImportForm({action,airportAction,aircraft,picConnections,online}:{online?:import("@/lib/online/store").InboxTrack;action:Action;airportAction:AirportAction;aircraft:AircraftOption[];picConnections:ConnectedPicOption[]}){
  // The track file itself is never kept. The review fits only the same file, so that has to be chosen again first.
  const keptReview=useRef<KeptReview|null>(null),restoreReview=useRef<(kept:KeptReview,own:string[])=>void>(()=>{});
  const missingTrack=(draft:FormDraft)=>{
    const kept=draft.extra as KeptReview|undefined,open=keptReview.current;
    if(open&&kept?.digest===open.digest)return"";
    return open&&kept?.file===open.file?`This ${kept.file} is a different recording than the one you reviewed, so your review cannot be restored onto it. Choose the original file, or discard the review.`:`Choose the track file ${kept?.file??""} again first. FlyTally does not keep GPS files on this device. Then restore your review.`;
  };
  const{formRef,notice,send}=useFormDraft({form:"gps-import",hint:`GPS files can be up to ${TRACK_FILE_MAX_BYTES/1024/1024} MB.`,describe:describeFlight,extra:()=>keptReview.current,restoreExtra:(extra,own)=>restoreReview.current(extra as KeptReview,own),blocked:missingTrack});
  const [state,formAction]=useActionState((previous:FlightActionState,data:FormData)=>send(()=>action(previous,data)) as Promise<FlightActionState>,{}),[analysis,setAnalysis]=useState<Analysis|null>(null),[sourceError,setSourceError]=useState(""),[readingSource,setReadingSource]=useState(false),[cuts,setCuts]=useState<number[]>([]),[reviews,setReviews]=useState<Review[]>([]),[roleCrewOverrides,setRoleCrewOverrides]=useState<PartRoleCrewOverride[]>([]),[overrideResetNotice,setOverrideResetNotice]=useState(""),[registration,setRegistration]=useState(""),[regulatoryCategory,setRegulatoryCategory]=useState(""),[role,setRole]=useState<(typeof GPS_IMPORT_ROLES)[number]>("PIC"),[commonInstructor,setCommonInstructor]=useState(""),[commonCommander,setCommonCommander]=useState(""),[commonActualPicMode,setCommonActualPicMode]=useState<SafetyPilotMode>("manual"),[commonConnectedPicUserId,setCommonConnectedPicUserId]=useState(""),[billing,setBilling]=useState<ImportBillingChoice>(""),[billingShare,setBillingShare]=useState(1),[balloonOperation,setBalloonOperation]=useState(""),[operationType,setOperationType]=useState(""),[engineType,setEngineType]=useState(""),[airportCount,setAirportCount]=useState<number|null>(null),[airportOptions,setAirportOptions]=useState<AirportOptions[]>([]),[detecting,setDetecting]=useState(false),[airfields,setAirfields]=useState<Array<Airfield[]|null>|null>(null),[gpsWarningAcknowledged,setGpsWarningAcknowledged]=useState(false);
  const{dirty,markDirty,beginSubmit}=useUnsavedFormGuard(),errorRef=useRef<HTMLParagraphElement>(null),fileEpoch=useRef(0),acceptedFile=useRef<File|null>(null),sourceInputRef=useRef<HTMLInputElement>(null);
  const parts=useMemo(()=>analysis&&!analysis.problem?splitPoints(analysis.points,cuts):[],[analysis,cuts]),/** null for one flight: its airfields could not be looked up. */facts=useMemo(()=>parts.map((part,index)=>partFacts(part,airfields?.[index]??null)),[parts,airfields]),airfieldsPending=airfields===null;
  keptReview.current=analysis&&!analysis.problem?{file:analysis.name,digest:analysis.digest,cuts,overrides:roleCrewOverrides,edited:reviews.map(review=>review.edited)}:null;
  const visualTrack=useMemo(()=>analysis?mapTrack(analysis.points,-1,registration,undefined,1800):null,[analysis,registration]);
  const visualEvents=useMemo(()=>analysis?importReviewEvents(analysis,cuts,facts):[],[analysis,cuts,facts]);

  const selectAircraft=(next:string)=>{setRegistration(next);setRegulatoryCategory("");setBalloonOperation("");setOperationType("");setEngineType("")};
  const registrations=useMemo(()=>aircraft.map(item=>item.registration),[aircraft]);
  useSelectAddedAircraft("gps",analysis?registrations:NO_REGISTRATIONS,next=>{markDirty();selectAircraft(next)},Boolean(analysis));

  const resetParts=(next:number[],source=analysis)=>{
    if(!source)return;
    if(!online||source===analysis)markDirty();
    const clean=[...new Set(next)].filter(value=>Number.isSafeInteger(value)&&value>0&&value<source.points.length-1).sort((a,b)=>a-b).slice(0,19),sameSource=source===analysis,splitChanged=!sameSource||clean.join(",")!==cuts.join(",");
    if(splitChanged){
      if(sameSource&&roleCrewOverrides.some(item=>item.mode==="OVERRIDE"))setOverrideResetNotice("Role/Crew overrides were reset because the flight split changed. Review the affected flights again.");
      else if(!sameSource)setOverrideResetNotice("");
      setRoleCrewOverrides(splitPoints(source.points,clean).map(()=>({mode:"INHERIT"})));
    }
    setCuts(clean);setReviews(splitPoints(source.points,clean).map(part=>reviewFor(part)));if(splitChanged)setAirfields(null);setAirportOptions([]);setAirportCount(null);setGpsWarningAcknowledged(false);
  };
  const loadedOnline=useRef("");
  useEffect(()=>{
    if(!online)return;
    const key=[online.id,online.revision,online.index].join("/");
    if(loadedOnline.current===key)return;
    loadedOnline.current=key;
    const next={...inspect(online.text,online.name),registration:online.registration};
    setAnalysis(next);setRegistration(next.registration);resetParts([],next);
  },[online]);
  const chooseTrack=async(input:HTMLInputElement)=>{
    const file=input.files?.[0],sizeError=file?trackFileSizeError(file.size):"";
    if(!file||sizeError){
      // A cancelled or refused choice must not cost the pilot the review that is already open.
      const kept=new DataTransfer();if(acceptedFile.current)kept.items.add(acceptedFile.current);
      input.files=kept.files;setSourceError(sizeError);
      return;
    }
    const epoch=++fileEpoch.current;
    acceptedFile.current=file;setSourceError("");setAnalysis(null);setReviews([]);setReadingSource(true);setRoleCrewOverrides([]);setOverrideResetNotice("");setGpsWarningAcknowledged(false);
    const read=await readTrackSource(file,()=>epoch===fileEpoch.current,source=>inspect(source,file.name));
    if(!read)return;
    if(read.error!==undefined){setReadingSource(false);setSourceError(read.error);return}
    const next=read.track;
    setAnalysis(next);setReadingSource(false);
    const suggestedRegistration=next.registration&&aircraft.some(item=>item.registration===next.registration)?next.registration:"";
    setRegistration(suggestedRegistration);setRegulatoryCategory("");setBalloonOperation("");setOperationType("");setEngineType("");resetParts(next.suggested,next);
  };
  // Restoring a kept entry fills the fields again. Only what the pilot had changed before counts as the pilot's own value.
  const restoredEdits=useRef<string[][]>([]);
  const changeReview=(index:number,patch:Partial<Review>,change:(review:Review)=>Review)=>{
    const restoring=isRestoring(),known=restoredEdits.current[index]??[];
    markDirty();setReviews(current=>current.map((review,i)=>{
      if(i!==index)return review;
      const next=withPilotEdit(change(review),patch);
      return restoring?{...next,edited:[...new Set([...review.edited,...Object.keys(patch).filter(field=>known.includes(field))])]}:next;
    }));
  };
  const updateReview=(index:number,patch:Partial<Review>)=>changeReview(index,patch,review=>review);
  const answerPossibleLanding=(index:number,event:number,answer:"yes"|"no")=>{markDirty();setReviews(current=>current.map((review,i)=>i===index?withLandingSuggestion(withPossibleLanding(review,facts[index].flight,event,answer),seraLandingSuggestionEnabled?facts[index].landing:undefined):review))};
  const updateLandingTotal=(index:number,value:string)=>changeReview(index,{starts:value},review=>reviewWithLandingTotal(review,value));
  const updateLandingSplit=(index:number,field:"landingsDay"|"landingsNight",value:string)=>{markDirty();setReviews(current=>current.map((review,i)=>i===index?{...review,[field]:value,landingSplitSource:"MANUAL"}:review))};
  const updateRoleCrewOverride=(index:number,next:PartRoleCrewOverride)=>{markDirty();setOverrideResetNotice("");setRoleCrewOverrides(current=>current.map((item,i)=>i===index?next:item))};

  useEffect(()=>{
    if(!analysis||!parts.length)return;
    let cancelled=false;
    const timer=setTimeout(async()=>{
      setDetecting(true);
      try{
        const requests=parts.map((_,index)=>{const envelope=facts[index].detected;return{departureCandidates:envelope.departureCandidates.map(({lat,lon})=>({lat,lon})),arrivalCandidates:envelope.arrivalCandidates.map(({lat,lon})=>({lat,lon})),airfieldPoints:airfieldLookupPoints(parts[index])}});
        const result=await airportAction(requests);
        if(cancelled)return;
        setAirportCount(result.airportCount);setAirfields(result.parts.map(item=>item.airfields));
        setAirportOptions(result.parts.map(item=>({departureCandidates:item.departureCandidates,arrivalCandidates:item.arrivalCandidates})));
        // Where a log starts or ends in flight, the nearest airport is not where the aircraft took off or landed.
        const flights=parts.map((part,index)=>detectGpsFlight(part,result.parts[index]?.airfields??null));
        setReviews(current=>current.map((review,index)=>({...review,departure:review.departure||!airportUnknown(flights[index]?.takeoffMissing??null)&&result.parts[index]?.departure?.ident||"",arrival:review.arrival||!airportUnknown(flights[index]?.landingMissing??null)&&result.parts[index]?.arrival?.ident||""})));
      }catch{
        if(!cancelled){setAirportCount(-1);setAirportOptions([]);setAirfields(parts.map(()=>null))}
      }finally{
        if(!cancelled)setDetecting(false);
      }
    },450);
    return()=>{cancelled=true;clearTimeout(timer)};
  },[analysis,cuts,airportAction]);

  const selectedAircraft=aircraft.find(item=>item.registration===registration),profileResolution=selectedAircraft?resolveGpsImportAircraftContext({aircraft_type:selectedAircraft.aircraft_type,aircraft_make:selectedAircraft.aircraft_make,aircraft_model:selectedAircraft.aircraft_model,evidence:selectedAircraft.evidence,aircraft_class:selectedAircraft.aircraft_class,regulatory_category:selectedAircraft.regulatory_category,balloon_class:selectedAircraft.balloon_class,balloon_group:selectedAircraft.balloon_group,part_fcl_credit_class:selectedAircraft.part_fcl_credit_class,part_fcl_credit_basis:selectedAircraft.part_fcl_credit_basis,part_fcl_credit_from:selectedAircraft.part_fcl_credit_from}):null,allowedContexts=profileResolution?.contexts??[],selectedContext=allowedContexts.find(context=>context.regulatoryCategory===(regulatoryCategory||profileResolution?.profile?.regulatoryCategory))??allowedContexts[0],selectedProfile=profileResolution?.profile&&selectedContext?{...profileResolution.profile,regulatoryCategory:selectedContext.regulatoryCategory}:undefined,profileError=selectedAircraft&&!selectedProfile?(profileResolution?.error||"Aircraft profile needs configuration before GPS import."):"",balloonContextDetail=selectedContext?.aircraftClass==="BALLOON"?[selectedContext.balloonClass?balloonClassLabel(selectedContext.balloonClass):"",selectedContext.balloonGroup?`Group ${selectedContext.balloonGroup}`:""].filter(Boolean).join(" · "):"",aircraftContextSummary=selectedProfile&&selectedContext?compactContextSummary([selectedProfile.evidence,regulatoryContextLabel(selectedContext.regulatoryCategory),selectedProfile.aircraftClass,balloonContextDetail,selectedContext.aircraftType]):profileError?"Needs configuration":"Select aircraft",selectedBalloon=selectedProfile?.regulatoryCategory==="BALLOON",requiresOperationEngine=selectedProfile?gpsImportRequiresOperationEngine(selectedProfile):false,sourceRequirements=selectedProfile?gpsImportSourceRequirements(selectedProfile):null;
  const commonCrewSpec=selectedProfile?roleCrewSpec(role,selectedProfile.evidence):null,commonInstructorRequired=commonCrewSpec?.instructor==="required_save",commonRoleCrewBuffer:RoleCrewBuffer={role,instructor:commonInstructor,commander:commonCommander,actualPicMode:commonActualPicMode,connectedPicUserId:commonConnectedPicUserId},commonRoleCrewReady=Boolean(selectedProfile)&&roleCrewBufferReady(commonRoleCrewBuffer,selectedProfile!.evidence,picConnections),overridesReady=Boolean(selectedProfile)&&roleCrewOverrides.length===parts.length&&roleCrewOverrides.every(item=>item.mode==="INHERIT"||roleCrewBufferReady(item,selectedProfile!.evidence,picConnections));
  useEffect(()=>{const parsed=parseOptionalBilling(selectedAircraft?.billing_basis),rawOperation=String(selectedAircraft?.default_operation_type??"").trim().toUpperCase(),defaultOperation=OPERATION_TYPES.includes(rawOperation as (typeof OPERATION_TYPES)[number])?rawOperation:"",rawEngine=String(selectedAircraft?.default_engine_type??"").trim().toUpperCase(),defaultEngine=ENGINE_TYPES.includes(rawEngine as (typeof ENGINE_TYPES)[number])?rawEngine:"";setBilling(parsed.error?"INVALID":parsed.settings?.basis||"");setBillingShare(parsed.settings?.share||1);setRegulatoryCategory(selectedAircraft?.regulatory_category||"");setOperationType(defaultOperation);setEngineType(defaultEngine);setReviews(current=>current.map(review=>({...review,landingsDay:"",landingsNight:"",landingSplitSource:"UNSET",pfMovement:"",takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:"",launchMethod:"",launches:"",nightTime:"",nightTimeSource:"UNSET",ifrTime:""})))},[registration,selectedAircraft?.billing_basis,selectedAircraft?.regulatory_category,selectedAircraft?.default_operation_type,selectedAircraft?.default_engine_type]);
  // Runs before the landing split is offered, because the split depends on the detected landings.
  useEffect(()=>{setReviews(current=>current.map((review,index)=>facts[index]?withDetection(review,parts[index],facts[index].flight):review))},[facts]);
  const seraLandingSuggestionEnabled=sourceRequirements?.landingMode==="DAY_NIGHT",seraNightTimeSuggestionEnabled=sourceRequirements?.reviewNightIfr===true;
  useEffect(()=>{
    setReviews(current=>current.map((review,index)=>withLandingSuggestion(review,seraLandingSuggestionEnabled?facts[index]?.landing:undefined)));
  },[analysis,cuts,registration,selectedProfile?.evidence,sourceRequirements?.landingMode,seraLandingSuggestionEnabled,facts]);
  // Night time belongs to the reviewed flight, so the suggestion follows the date and times in the form.
  const nightKey=seraNightTimeSuggestionEnabled?JSON.stringify(reviews.map(({date,offBlock,takeoff,landing,onBlock})=>({date,offBlock,takeoff,landing,onBlock}))):"";
  const offeredNight=useMemo(()=>nightKey?nightSuggestions(parts,JSON.parse(nightKey) as Review[]):[],[nightKey,parts]);
  useEffect(()=>{
    setReviews(current=>current.map((review,index)=>withNightSuggestion(review,offeredNight[index])));
  },[analysis,cuts,registration,sourceRequirements?.reviewNightIfr,seraNightTimeSuggestionEnabled,offeredNight]);
  const gpsQualityNeedsAcknowledgement=Boolean(analysis&&(analysis.quality.status!=="good"||facts.some(fact=>fact.quality.status!=="good"))),reviewReadyCount=sourceRequirements?reviews.filter(review=>review.date&&gpsSourceReviewReady(review,sourceRequirements)&&blockTimesReady(review)).length:0,possibleOpen=reviews.map((review,index)=>Boolean(facts[index])&&possibleLandingsOpen(review,facts[index].flight));
  const ready=Boolean(selectedProfile&&sourceRequirements)&&parts.length>0&&billing!=="INVALID"&&commonRoleCrewReady&&overridesReady&&(!requiresOperationEngine||(operationType!==""&&engineType!==""))&&facts.every(fact=>fact.credible)&&reviews.length===parts.length&&reviews.every(review=>review.date&&gpsSourceReviewReady(review,sourceRequirements!)&&blockTimesReady(review))&&!airfieldsPending&&!possibleOpen.includes(true)&&(!selectedBalloon||["FREE","TETHERED"].includes(balloonOperation))&&(!gpsQualityNeedsAcknowledgement||gpsWarningAcknowledged);
  const pilotFlyingUnanswered=sourceRequirements?.movementMode==="FCL060_PF"&&reviews.some(review=>!review.pfMovement);
  const gpsReviewNeedsAttention=Boolean(analysis&&(gpsQualityNeedsAcknowledgement||analysis.timeBasis==="ambiguous"||parts.length>1)),flightContextNeedsAttention=Boolean(!selectedProfile||profileError||(requiresOperationEngine&&(!operationType||!engineType))||!commonRoleCrewReady||(selectedBalloon&&!balloonOperation)),flightContextSummary=selectedProfile?compactContextSummary([registration,aircraftContextSummary,role,requiresOperationEngine?operationType:"",requiresOperationEngine?engineType:""]):"Select aircraft and flight context",billingSummary=billing==="INVALID"?"Needs configuration":billing?`${billing} · 1/${billingShare}`:"Not tracked";
  const singleReview=parts.length===1?(reviews[0]||reviewFor(parts[0],facts[0].flight)):null,singleRoleCrew=parts.length===1&&roleCrewOverrides[0]?.mode==="OVERRIDE"?roleCrewOverrides[0]:commonRoleCrewBuffer;
  const singleAircraftSummary=selectedProfile?compactContextSummary([registration,aircraftContextSummary]):registration||"No aircraft",singleOperationSummary=requiresOperationEngine?compactContextSummary([operationType||"Operation missing",engineType||"Engine missing"]):"Not applicable";
  const singleLandingSummary=singleReview?(sourceRequirements?.landingMode==="DAY_NIGHT"?`${singleReview.landingsDay||"—"} day · ${singleReview.landingsNight||"—"} night`:singleReview.landingsDay||singleReview.starts||"—"):"—";
  const addCut=()=>{if(!analysis||parts.length>=20)return;const boundaries=[0,...cuts.map(value=>value+1),analysis.points.length],segments=boundaries.slice(0,-1).map((start,index)=>({start,end:boundaries[index+1]-1})),largest=segments.sort((a,b)=>(b.end-b.start)-(a.end-a.start))[0];if(largest.end-largest.start<6)return;resetParts([...cuts,Math.floor((largest.start+largest.end)/2)])};

  useEffect(()=>{if(state.error){markDirty();errorRef.current?.focus()}},[state,markDirty]);
  const focusEntryIssue=(selector:string,detailsSelector?:string,partIndex?:number)=>{
    if(detailsSelector){
      const details=document.querySelector<HTMLDetailsElement>(detailsSelector);
      if(details&&!details.open)details.open=true;
    }
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const target=partIndex===undefined
        ?document.querySelector<HTMLElement>(selector)
        :document.querySelectorAll<HTMLElement>(".kml-wizard .flight-review-card")[partIndex];
      target?.scrollIntoView({block:"center",behavior:"auto"});
      target?.focus({preventScroll:true});
    }));
  };
  const gpsReviewItems:EntryReviewItem[]=[];
  const addGpsIssue=(id:string,label:string,selector:string,detailsSelector?:string,partIndex?:number)=>{
    gpsReviewItems.push({id,label,onSelect:()=>focusEntryIssue(selector,detailsSelector,partIndex)});
  };
  if(!analysis){
    // The single GPS source action opens the native file picker directly.
  }else if(parts.length===0){
    // An unusable source stays actionable through that same picker, not a duplicate issue button.
  }else{
    if(!registration)addGpsIssue("aircraft","Select aircraft",'select[name="registration"]',"details.gps-flight-context");
    else if(profileError||!selectedProfile)addGpsIssue("aircraft-profile","Resolve aircraft profile",'[data-aircraft-context-card]',"details.gps-flight-context");
    if(selectedProfile&&!commonRoleCrewReady){
      if(role==="SAFETY PILOT"){
        addGpsIssue("crew","Actual PIC",commonActualPicMode==="connected"
          ?'select[name="connectedPicUserId"]':'input[name="commander"]',"details.gps-flight-context");
      }else if(commonInstructorRequired&&!commonInstructor.trim()){
        addGpsIssue("crew","Instructor / PIC",'input[name="instructor"]',"details.gps-flight-context");
      }else{
        addGpsIssue("crew","Pilot role or crew",'select[name="role"]',"details.gps-flight-context");
      }
    }
    if(requiresOperationEngine&&!operationType)addGpsIssue("operation","Operation (SP / MP)",'select[name="operationType"]',"details.gps-flight-context");
    if(requiresOperationEngine&&!engineType)addGpsIssue("engine","Engine (SE / ME)",'select[name="engineType"]',"details.gps-flight-context");
    if(selectedBalloon&&!balloonOperation)addGpsIssue("balloon-operation","Balloon operation",'select[name="balloonOperation"]',"details.gps-flight-context");
    if(billing==="INVALID")addGpsIssue("billing","Aircraft billing setting",'select[name="billingBasis"]',"details.gps-cost-details");
    if(gpsQualityNeedsAcknowledgement&&!gpsWarningAcknowledged)addGpsIssue("gps-warning","Review GPS quality warning",'input[name="gpsWarningReviewed"]');
    if(airfieldsPending)addGpsIssue("airfields","Wait: checking the airfields near the track",".flight-review-card",undefined,0);
    // Without an answer the landing total is incomplete, whatever the aircraft.
    parts.forEach((_,index)=>{
      if(possibleOpen[index]&&!airfieldsPending)addGpsIssue(`part-${index}-possible`,`Flight ${index+1}: possible landing (Yes / No)`,`[data-possible-landing="unanswered"] input[name^="part_${index}_"]`);
    });
    if(sourceRequirements){
      parts.forEach((_,index)=>{
        const review=reviews[index];
        if(!facts[index].credible){
          addGpsIssue(`part-${index}-movement`,`Flight ${index+1}: check GPS movement`,".flight-review-card",undefined,index);
        }else if(!review?.date){
          addGpsIssue(`part-${index}-date`,`Flight ${index+1}: date`,".flight-review-card",undefined,index);
        }else if(!gpsSourceReviewReady(review,sourceRequirements)){
          addGpsIssue(`part-${index}-evidence`,`Flight ${index+1}: landing / movement evidence`,".flight-review-card",undefined,index);
        }
        if(review?.date&&!blockTimesReady(review))addGpsIssue(`part-${index}-block`,`Flight ${index+1}: confirm Off-block and On-block`,`input[name="part_${index}_blockTimesConfirmed"]`);
        const override=roleCrewOverrides[index];
        if(override?.mode==="OVERRIDE"&&selectedProfile&&
          !roleCrewBufferReady(override,selectedProfile.evidence,picConnections)){
          addGpsIssue(`part-${index}-crew`,`Flight ${index+1}: crew override`,".flight-review-card",undefined,index);
        }
      });
    }
    if(!airfieldsPending)parts.forEach((_,index)=>{
      const{takeoffMissing,landingMissing}=facts[index].flight,review=reviews[index];
      if(takeoffMissing&&!review?.takeoff)addGpsIssue(`part-${index}-takeoff`,`Flight ${index+1}: Takeoff time is not in the track`,`input[name="part_${index}_takeoff"]`);
      if(landingMissing&&!review?.landing)addGpsIssue(`part-${index}-landing`,`Flight ${index+1}: Landing time is not in the track`,`input[name="part_${index}_landing"]`);
    });
    if(!ready&&!gpsReviewItems.length){
      addGpsIssue("completion","Review remaining flight details",".flight-review-card",undefined,0);
    }
    // Several flights can only be saved as drafts, so the answer is not needed yet.
    if(pilotFlyingUnanswered&&parts.length===1)addGpsIssue("pilot-flying","Pilot flying (Yes / No)",'input[name="part_0_movementEvidenceRecorded"]');
  }
  // The bottom completion action follows the same authoritative, user-facing
  // missing-item list as Entry Review. Do not jump past missing aircraft/crew
  // controls to a flight card when the required value lives above it.
  const reviewImported=()=>{
    const firstIssue=gpsReviewItems[0];
    if(firstIssue){firstIssue.onSelect();return}
    const target=document.querySelector<HTMLElement>('.flight-review-card[data-ready="false"]')??document.querySelector<HTMLElement>(".flight-review-card");
    target?.scrollIntoView({behavior:"smooth",block:"start"});
    target?.focus({preventScroll:true});
  };
  restoreReview.current=(kept,own)=>{
    // Entries kept before `edited` existed still name the fields the pilot typed: "part_0_starts|0|".
    restoredEdits.current=kept.edited??[...kept.cuts,0].map((_,index)=>own.flatMap(id=>id.startsWith(`part_${index}_`)?[id.split("|")[0].slice(`part_${index}_`.length)]:[]));
    resetParts(kept.cuts);setRoleCrewOverrides(kept.overrides);setOverrideResetNotice("")};
  return <form ref={formRef} action={formAction} className="flight-form kml-wizard" onChangeCapture={markDirty} onReset={event=>event.preventDefault()} onSubmitCapture={()=>{setSourceError("");beginSubmit()}}>
    {notice}
    <EntryReviewSummary
      mode="gps"
      title={readingSource?"Reading GPS track…":!analysis?"Upload a GPS track":parts.length===0?"Choose a GPS source with usable flight data":gpsReviewItems.length?`${gpsReviewItems.length} ${gpsReviewItems.length===1?"item needs":"items need"} review`:"No outstanding form checks"}
      description={readingSource?"Reading the selected GPS file. You can choose another track.":!analysis?"No flight will be saved until you review its evidence.":parts.length===0?"The selected track cannot be imported. Choose a usable KML, GPX or CSV file.":gpsReviewItems.length?"Select an item to jump to the details that need review.":"Review the detected flights before saving. The server validates the final import."}
      items={gpsReviewItems}
      primaryAction={online?undefined:{label:analysis?"Change GPS track":"Upload a KML, GPX or CSV track",required:!analysis,onSelect:()=>sourceInputRef.current?.click()}}
    />
    {online?<fieldset className="panel">
      <input type="hidden" name="onlineId" value={online.id}/>
      <input type="hidden" name="onlineRevision" value={online.revision}/>
      <input type="hidden" name="onlineIndex" value={online.index}/>
      <label><input type="checkbox" required name="onlineParticipation" value="yes"/> I flew in this aircraft on this flight.</label>
      <small>Online tracking can miss take-off, landing and taxi. Check the times and landings before saving.</small>
    </fieldset>:<input ref={sourceInputRef} className="gps-track-file-native" name="kml" type="file" aria-label="GPS track file" tabIndex={-1} accept=".kml,.gpx,.csv,application/vnd.google-earth.kml+xml,application/xml,text/xml,text/csv" required onChange={event=>{void chooseTrack(event.target)}}/>}
    {readingSource?<p className="gps-track-source-status" role="status">Reading GPS track… You can choose another file.</p>:null}
    {sourceError||analysis?.problem||state.error?<p ref={errorRef} className="form-error" role="alert" tabIndex={-1}>{sourceError||analysis?.problem||state.error}{!sourceError&&!analysis?.problem&&state.existingFlightId?<> <Link href={`/flights/${state.existingFlightId}`}>Open the saved flight</Link></>:null}</p>:null}
    {analysis?<p className="gps-track-source-status" role="status">{analysis.problem?"⚠":"✓"} {analysis.name} · {analysis.points.length} recorded points · {online?.source??(analysis.format.toUpperCase()+" · "+sourceLabel(analysis.source))}{analysis.problem?null:` · ${analysis.suggested.length+1} suggested ${analysis.suggested.length?"flights":"flight"}`} · {analysis.timeBasis==="none"?"no times":analysis.timeBasis==="utc"?"UTC timestamps":analysis.timeBasis==="offset"?"offset timestamps → UTC":"timezone not explicit"}</p>:null}
    {analysis&&!analysis.problem&&analysis.quality.status!=="good"?<p className="track-time-warning"><b>GPS track needs review.</b> {analysis.quality.warnings.join(" ")}</p>:null}
    {analysis&&!analysis.problem&&analysis.timeBasis==="ambiguous"?<p className="track-time-warning"><b>Time zone is missing in this track.</b> FlyTally will not guess from the iPad or computer clock. Review and enter UTC times manually before saving.</p>:null}
    {analysis&&!analysis.problem&&gpsQualityNeedsAcknowledgement?<label className="review-confirm gps-warning-confirm"><input name="gpsWarningReviewed" type="checkbox" value="yes" checked={gpsWarningAcknowledged} onChange={event=>setGpsWarningAcknowledged(event.target.checked)}/> I reviewed the GPS quality warning.</label>:null}

    {analysis&&!analysis.problem?<>
      <details className="entry-section gps-track-review" open={gpsReviewNeedsAttention}>
        <summary><span>Review GPS track</span><small>{gpsReviewNeedsAttention?parts.length>1?`${parts.length} flights detected`:"Needs review":"Optional visual review"}</small></summary>
        <div className="entry-section-body">
          {parts.length===1&&!cuts.length?<div className="field-actions"><button type="button" className="secondary-button" onClick={addCut}>Split into multiple flights</button></div>:<section className="split-editor">
            <div className="split-toolbar"><button type="button" className="secondary-button" onClick={()=>resetParts(analysis.suggested)}>Reset suggestion</button><button type="button" className="secondary-button" onClick={()=>resetParts([])}>Single flight</button><button type="button" className="secondary-button" onClick={addCut} disabled={parts.length>=20}>＋ Add split</button></div>
            {cuts.length?cuts.map((cut,index)=>{const stamp=utcParts(analysis.points[cut]?.time||null),detail=analysis.details.find(item=>item.index===cut);return <div className="split-row" key={`${index}-${cut}`}><label>Split {index+1}<input type="range" min="2" max={Math.max(2,analysis.points.length-3)} value={cut} onChange={event=>resetParts(cuts.map((value,i)=>i===index?Number(event.target.value):value))}/></label><div className="split-explanation"><strong>{stamp?`${stamp.date} ${stamp.time} UTC`:"Position on track"}</strong><small>{detail?.reason||"Manual split point — verify both resulting flights."}</small></div><button type="button" className="icon-danger" onClick={()=>resetParts(cuts.filter((_,i)=>i!==index))}>Delete</button></div>}):null}
          </section>}
          {overrideResetNotice?<p className="track-time-warning" role="status">{overrideResetNotice}</p>:null}
          {visualTrack?<section className="import-player-review"><div className="section-heading"><div><p className="eyebrow">GPS REVIEW</p><h2>Detected flight</h2><p className="muted">Takeoff, landing, touch-and-go and split detections are marked on the altitude/speed profile.</p></div></div><GpsImportReviewPlayer track={visualTrack} events={visualEvents}/><p className="import-player-note">Use this view when the automatic interpretation needs checking. Edit the final flight fields below whenever the track evidence is not sufficient.</p></section>:null}
        </div>
      </details>
      <input type="hidden" name="splitIndices" value={cuts.join(",")}/><input type="hidden" name="partCount" value={parts.length}/>

      <details className="entry-section gps-flight-context" open={flightContextNeedsAttention}>
        <summary><span>Flight context</span><small className={flightContextNeedsAttention?"field-message-error":"profile-summary"}>{flightContextNeedsAttention?"Needs attention":flightContextSummary}</small></summary>
        <div className="entry-section-body">
      <div className="form-grid secondary-entry-grid">
        <label><span>Registration <span className="field-hint" aria-hidden="true">Required</span></span><select name="registration" required value={registration} onChange={event=>selectAircraft(event.target.value)}><option value="">Select</option>{aircraft.map(item=><option key={item.registration}>{item.registration}</option>)}</select>{analysis.registration?<small>Suggested: {analysis.registration}</small>:null}</label>
        <input type="hidden" name="aircraftType" value={selectedContext?.aircraftType||selectedAircraft?.aircraft_type||""}/>
        <input type="hidden" name="aircraftClass" value={selectedProfile?.aircraftClass||""}/>
        <input type="hidden" name="evidence" value={selectedProfile?.evidence||""}/>
        {allowedContexts.length>1?<label><span>Regulatory context <span className="field-hint" aria-hidden="true">Required</span></span><select name="regulatoryCategory" value={selectedContext?.regulatoryCategory||""} onChange={event=>{setRegulatoryCategory(event.target.value);setBalloonOperation("");setOperationType("");setEngineType("");setReviews(current=>current.map(review=>({...review})))}} required>{allowedContexts.map(context=><option key={context.regulatoryCategory} value={context.regulatoryCategory}>{regulatoryContextLabel(context.regulatoryCategory)}</option>)}</select><small>This is the only aircraft-context choice and applies to every flight in this import session.</small></label>:<input type="hidden" name="regulatoryCategory" value={selectedContext?.regulatoryCategory||""}/>}
        <input type="hidden" name="balloonClass" value={selectedContext?.balloonClass||""}/><input type="hidden" name="balloonGroup" value={selectedContext?.balloonGroup||""}/>
        <div className={`aircraft-context-card wide ${profileError?"needs-configuration":""}`} data-aircraft-context-card tabIndex={-1}><div><strong>{profileError?"Needs configuration":"Profile context"}</strong><span>{aircraftContextSummary}</span></div>{profileError?<small>{profileError} <Link href="/database" target="_blank" rel="noreferrer" data-aircraft-config-link>Open Aircraft without losing this import</Link>.</small>:<small>Logbook, class and aircraft type come from the selected profile and are validated again by the server.</small>}</div>
        <label><span>Role <span className="field-hint" aria-hidden="true">Required</span></span><select name="role" value={role} onChange={event=>setRole(event.target.value as (typeof GPS_IMPORT_ROLES)[number])} required>{GPS_IMPORT_ROLES.map(value=><option key={value} value={value}>{value}</option>)}</select><small>This common role applies to every flight unless that flight uses a complete Role/Crew override.</small></label>
        {role==="DUAL"?<label><span>Instructor / PIC {commonInstructorRequired?<span className="field-hint" aria-hidden="true">Required</span>:null}</span><input name="instructor" value={commonInstructor} onChange={event=>setCommonInstructor(event.target.value)} required={commonInstructorRequired}/><small>{commonInstructorRequired?"Required for EASA DUAL save.":"Instructor / PIC for this common DUAL context."}</small></label>:<input type="hidden" name="instructor" value=""/>}
        {role==="SAFETY PILOT"?<SafetyPilotFields mode={commonActualPicMode} commander={commonCommander} connectedPicUserId={commonConnectedPicUserId} picConnections={picConnections} commanderRequired={commonCrewSpec?.commander==="external_resolver"} onMode={mode=>setCommonActualPicMode(mode)} onCommander={setCommonCommander} onConnected={setCommonConnectedPicUserId}/>:<input type="hidden" name="commander" value=""/>}
        <input type="hidden" name="verificationName" value=""/><input type="hidden" name="verificationReference" value=""/>
        {requiresOperationEngine?<>
          <label><span>Operation <span className="field-hint" aria-hidden="true">Required</span></span><select name="operationType" value={operationType} onChange={event=>setOperationType(event.target.value)} required><option value="">Select SP / MP</option><option value="SP">SP · single-pilot</option><option value="MP">MP · multi-pilot</option></select><small>{selectedAircraft?.default_operation_type&&operationType===selectedAircraft.default_operation_type?"Aircraft default · confirm or change for this flight.":"GPS cannot determine crew operation."}</small></label>
          <label><span>Engine <span className="field-hint" aria-hidden="true">Required</span></span><select name="engineType" value={engineType} onChange={event=>setEngineType(event.target.value)} required><option value="">Select SE / ME</option><option value="SE">SE · single-engine</option><option value="ME">ME · multi-engine</option></select><small>Choose the configuration actually used for this flight.</small></label>
        </>:<><input type="hidden" name="operationType" value=""/><input type="hidden" name="engineType" value=""/></>}
        {selectedBalloon?<label><span>Balloon operation <span className="field-hint" aria-hidden="true">Required</span></span><select name="balloonOperation" value={balloonOperation} onChange={event=>setBalloonOperation(event.target.value)} required><option value="">Select free / tethered</option><option value="FREE">Free flight</option><option value="TETHERED">Tethered flight</option></select><small>Required BFCL evidence. GPS cannot determine whether the operation was free or tethered.</small></label>:<input type="hidden" name="balloonOperation" value=""/>}
        <input type="hidden" name="task" value=""/>
      </div>

          <p className="value-origin-note"><span>Source</span> GPS supplies advisory times and movement suggestions. Aircraft context comes from the selected profile and remains server-validated.</p>
        </div>
      </details>
      <details className="entry-section entry-section-optional gps-cost-details" open={billing==="INVALID"}>
        <summary><span>Costs</span><small className={billing==="INVALID"?"field-message-error":"profile-summary"}>{billingSummary}</small></summary>
        <div className="entry-section-body">
          <div className="form-grid secondary-entry-grid">
            <label>Billing time<select name="billingBasis" value={billing} onChange={event=>setBilling(event.target.value as ImportBillingChoice)}>{billing==="INVALID"?<option value="INVALID" disabled>Needs configuration</option>:null}<option value="">Not tracked</option><option>BLOCK</option><option>AIR</option></select><small className={billing==="INVALID"?"field-message-error":undefined}>{billing==="INVALID"?"Stored aircraft billing is invalid. Choose Not tracked, BLOCK or AIR.":"Optional aircraft-cost tracking."}</small></label>
            <label>Cost share<select name="billingShare" value={billingShare} onChange={event=>setBillingShare(Number(event.target.value))} disabled={billing===""||billing==="INVALID"}>{BILLING_SHARES.map(value=><option key={value} value={value}>{value===1?"1/1 · full price":`1/${value}`}</option>)}</select></label>
          </div>
        </div>
      </details>
      <div className="section-heading"><div><p className="eyebrow">FLIGHT DETAILS</p><h2>{parts.length===1?"Review flight":`Review ${parts.length} flights`}</h2><p className="muted">{detecting?"Detecting airports…":airportCount===0?"Airport catalogue is empty.":airportCount===-1?"Airport detection unavailable. Landings could not be checked against airfields, so answer the questions below and check every total.":"Check the final logbook values below."}</p></div></div>
      <div className="flight-review-list">{parts.map((part,index)=>{
        const review=reviews[index]||reviewFor(part,facts[index].flight),roleCrewOverride=roleCrewOverrides[index]??({mode:"INHERIT"} as PartRoleCrewOverride),resolvedBuffer:RoleCrewBuffer=roleCrewOverride.mode==="OVERRIDE"?roleCrewOverride:commonRoleCrewBuffer,resolvedRole=resolvedBuffer.role,overrideSpec=selectedProfile?roleCrewSpec(resolvedRole,selectedProfile.evidence):null,overrideInstructorRequired=overrideSpec?.instructor==="required_save",{stats,flight,credible,quality}=facts[index],{touches,possible,ignored}=flight,detectedLandings=Number(suggestedLandings(flight,review.possible)),shownLandings=/^\d+$/.test(review.starts)?Number(review.starts):detectedLandings,airfieldsFailed=airfields?.[index]===null,takeoffNote=!airfieldsPending&&flight.takeoffMissing?missingTimeText("take-off",flight.takeoffMissing):"",landingNote=!airfieldsPending&&flight.landingMissing?missingTimeText("landing",flight.landingMissing):"",options=airportOptions[index]||{departureCandidates:[],arrivalCandidates:[]},sourceReady=sourceRequirements?gpsSourceReviewReady(review,sourceRequirements):false,landingSuggestion=seraLandingSuggestionEnabled?facts[index].landing:null,pfOffered=suggestedPilotFlyingCounts(facts[index].pf,review.starts),pfCountError=review.pfMovement==="yes"?pilotFlyingCountError(review,Number(review.starts)):"",pfHelpId=`part-${index}-pf-suggestion`,estimatedBlock=blockEstimateUsed(review),nightTimeSuggestion=offeredNight[index]??null,landingHelpId=`part-${index}-landing-suggestion`,landingTotalMatchesSuggestion=landingSuggestion?.status==="AVAILABLE"&&Number(review.starts)===landingSuggestion.total;
        return <article className={`flight-review-card${credible?"":" invalid-flight"}`} data-ready={sourceReady&&credible?"true":"false"} key={`${cuts.join("-")}-${index}`} tabIndex={-1}>
          <header><div><span>{parts.length>1?`FLIGHT ${index+1} OF ${parts.length}`:"FLIGHT"}</span><h2>{review.departure||"?"} → {review.arrival||"?"}</h2><p>{shownLandings} {shownLandings===1?"landing":"landings"} · GPS {quality.status.toUpperCase()} · {stats.distanceKm.toFixed(1)} km</p></div></header>
          {!credible?<p className="ground-flight-warning">This section contains no credible flight movement. Adjust or remove the split.</p>:quality.status!=="good"?<p className="track-time-warning"><b>Check this GPS section.</b> {quality.warnings.join(" ")}</p>:null}
          <input type="hidden" name={`part_${index}_roleCrew_mode`} value={roleCrewOverride.mode}/>
          <p className="value-origin-note"><span>{roleCrewOverride.mode==="OVERRIDE"?"Flight Role/Crew override":"Common Role/Crew"}</span> {roleCrewSummary(resolvedBuffer,picConnections)}</p>
          {roleCrewOverride.mode==="INHERIT"?(parts.length>1?<div className="field-actions"><button type="button" className="secondary-button" onClick={()=>updateRoleCrewOverride(index,{mode:"OVERRIDE",...commonRoleCrewBuffer})}>Override Role/Crew</button></div>:null):<div className="form-grid review-grid"><label><span>Role override <span className="field-hint" aria-hidden="true">Required</span></span><select name={`part_${index}_roleCrew_role`} value={roleCrewOverride.role} onChange={event=>{const nextRole=event.target.value as (typeof GPS_IMPORT_ROLES)[number];updateRoleCrewOverride(index,{...roleCrewOverride,role:nextRole})}} required>{GPS_IMPORT_ROLES.map(value=><option key={value} value={value}>{value}</option>)}</select><small>This complete override applies only to flight {index+1}.</small></label>{roleCrewOverride.role==="DUAL"?<label><span>Instructor / PIC {overrideInstructorRequired?<span className="field-hint" aria-hidden="true">Required</span>:null}</span><input name={`part_${index}_roleCrew_instructor`} value={roleCrewOverride.instructor} onChange={event=>updateRoleCrewOverride(index,{...roleCrewOverride,instructor:event.target.value})} required={overrideInstructorRequired}/><small>{overrideInstructorRequired?"Required for this EASA DUAL override.":"Instructor / PIC for this DUAL override."}</small></label>:roleCrewOverride.role==="SAFETY PILOT"?<SafetyPilotFields namePrefix={`part_${index}_roleCrew_`} mode={roleCrewOverride.actualPicMode} commander={roleCrewOverride.commander} connectedPicUserId={roleCrewOverride.connectedPicUserId} picConnections={picConnections} commanderRequired={overrideSpec?.commander==="external_resolver"} onMode={mode=>updateRoleCrewOverride(index,{...roleCrewOverride,actualPicMode:mode})} onCommander={value=>updateRoleCrewOverride(index,{...roleCrewOverride,commander:value})} onConnected={value=>updateRoleCrewOverride(index,{...roleCrewOverride,connectedPicUserId:value})}/>:null}<div className="field-actions wide"><button type="button" className="secondary-button" onClick={()=>updateRoleCrewOverride(index,{mode:"INHERIT"})}>Reset to common</button></div></div>}
          <div className="kml-time-row"><span className="utc-chip">UTC</span><small className="field-hint">FCL.050 logbook times are reviewed and stored in UTC.</small></div>
          {touches.length?<div className="touch-review detected">
            <div><strong>{touches.length} touch-and-go {touches.length===1?"event":"events"} detected</strong><small>Included in the landing suggestion below. Edit the total if the detection is not correct.</small></div>
            <div className="touch-event-list">{touches.map((event,eventIndex)=>{const stamp=utcParts(event.time);return <span key={`${event.index}-${eventIndex}`} title={`${event.confidence} confidence · ${event.signal} profile`}><b>T&amp;G {eventIndex+1}</b>{stamp?`${stamp.time} UTC`:"Detected on profile"}<small>{event.signal}</small></span>})}</div>
          </div>:null}
          {ignored&&!airfieldsPending?<p className="value-origin-note"><span>Not counted</span>{ignored} descent and climb {ignored===1?"pattern":"patterns"} away from an airfield or well above the ground. If {ignored===1?"it was a landing":"any was a landing"}, correct the total.</p>:null}
          {airfieldsFailed?<p className="value-origin-note" role="status" data-airfields-unchecked><span>Not checked</span>The landings could not be checked against airfields. Check the landing total before you save.</p>:null}
          <PossibleLandings namePrefix={`part_${index}_`} events={possible} answers={review.possible} checking={airfieldsPending} totalEntered={landingTotalEntered(review)} onAnswer={(event,answer)=>answerPossibleLanding(index,event,answer)}/>
          <div className="form-grid review-grid">
            <label><span>Date <span className="field-hint" aria-hidden="true">Required</span></span><input name={`part_${index}_date`} type="date" required value={review.date} onChange={event=>updateReview(index,{date:event.target.value})}/></label>
            <input type="hidden" name={`part_${index}_entered`} value={enteredField(review)}/>
            <AirportReviewField label="Departure" note={airportUnknown(flight.takeoffMissing)?takeoffNote:""} name={`part_${index}_departure`} value={review.departure} candidates={options.departureCandidates} onChange={value=>updateReview(index,{departure:value})}/>
            <AirportReviewField label="Arrival" note={airportUnknown(flight.landingMissing)?landingNote:""} name={`part_${index}_arrival`} value={review.arrival} candidates={options.arrivalCandidates} onChange={value=>updateReview(index,{arrival:value})}/>
            <label>{selectedBalloon?"Landings total":"Landings / starts total"}<input name={`part_${index}_starts`} type="number" min="0" max="99" value={review.starts} onChange={event=>updateLandingTotal(index,event.target.value)}/><small>GPS suggestion: {detectedLandings}. Classify the reviewed total below.</small></label>
            {sourceRequirements?.landingMode==="DAY_NIGHT"?<><label><span>Day landings <span className="field-hint" aria-hidden="true">Required</span></span><input name={`part_${index}_landingsDay`} type="number" min="0" max="99" required value={review.landingsDay} aria-describedby={seraLandingSuggestionEnabled?landingHelpId:undefined} onChange={event=>updateLandingSplit(index,"landingsDay",event.target.value)}/></label><label><span>Night landings <span className="field-hint" aria-hidden="true">Required</span></span><input name={`part_${index}_landingsNight`} type="number" min="0" max="99" required value={review.landingsNight} aria-describedby={seraLandingSuggestionEnabled?landingHelpId:undefined} onChange={event=>updateLandingSplit(index,"landingsNight",event.target.value)}/><small>Day + night must equal the reviewed total.</small></label>{seraLandingSuggestionEnabled?<p id={landingHelpId} className="value-origin-note wide"><span>{review.landingSplitSource==="SUGGESTED"?"Suggested":review.landingSplitSource==="MANUAL"?"Manual":"Manual required"}</span>{landingSuggestion?.status==="AVAILABLE"?(review.landingSplitSource==="SUGGESTED"?"SERA civil-twilight suggestion · GPS event time/location.":review.landingSplitSource==="MANUAL"?`Pilot-edited Day/Night split · GPS event suggestion was ${landingSuggestion.day} day / ${landingSuggestion.night} night.`:landingTotalMatchesSuggestion?"Enter Day and Night counts manually.":`Automatic split cleared because the reviewed total no longer matches ${landingSuggestion.total} GPS-detected landing ${landingSuggestion.total===1?"event":"events"}.`):"Day/Night split unavailable from the GPS event evidence. Enter Day and Night counts manually."}</p>:null}</>:sourceRequirements?.landingMode==="TOTAL"?<label><span>Landings <span className="field-hint" aria-hidden="true">Required</span></span><input name={`part_${index}_landingsDay`} type="number" min="0" max="99" required value={review.landingsDay} onChange={event=>updateReview(index,{landingsDay:event.target.value})}/><input type="hidden" name={`part_${index}_landingsNight`} value="0"/><small>Must equal the reviewed landing total.</small></label>:null}
            {sourceRequirements?.movementMode==="SAILPLANE_LAUNCH"?<><label><span>Launch method <span className="field-hint" aria-hidden="true">Required</span></span><select name={`part_${index}_launchMethod`} required value={review.launchMethod} onChange={event=>updateReview(index,{launchMethod:event.target.value})}><option value="">Select</option>{LAUNCH_METHODS.map(value=><option key={value} value={value}>{value.replaceAll("_"," ")}</option>)}</select></label><label><span>Launches <span className="field-hint" aria-hidden="true">Required</span></span><input name={`part_${index}_launches`} type="number" min="1" max="99" required value={review.launches} onChange={event=>updateReview(index,{launches:event.target.value})}/></label></>:null}
            {sourceRequirements?.movementMode==="EXPLICIT_TAKEOFFS"?<><label>Take-offs total<input name={`part_${index}_takeoffs`} type="number" min="0" max="99" value={review.takeoffs} onChange={event=>updateReview(index,{takeoffs:event.target.value})}/><small>GPS suggestion only; classify it explicitly.</small></label><label><span>Day take-offs <span className="field-hint" aria-hidden="true">Required</span></span><input name={`part_${index}_takeoffsDay`} type="number" min="0" max="99" required value={review.takeoffsDay} onChange={event=>updateReview(index,{takeoffsDay:event.target.value})}/></label><label><span>Night take-offs <span className="field-hint" aria-hidden="true">Required</span></span><input name={`part_${index}_takeoffsNight`} type="number" min="0" max="99" required value={review.takeoffsNight} onChange={event=>updateReview(index,{takeoffsNight:event.target.value})}/><small>Day + night must equal the reviewed total.</small></label></>:null}
            {sourceRequirements?.movementMode==="FCL060_PF"?<PilotFlyingQuestion name={`part_${index}_movementEvidenceRecorded`} value={review.pfMovement} onChange={answer=>updateReview(index,{pfMovement:answer,...suggestedPilotFlyingCounts(answer==="yes"?facts[index].pf:null,review.starts)})}>{review.pfMovement==="yes"?<PilotFlyingCounts index={index} review={review} offered={pfOffered} error={pfCountError} helpId={pfHelpId} onChange={patch=>updateReview(index,patch)}/>:<><input type="hidden" name={`part_${index}_takeoffsDay`} value="0"/><input type="hidden" name={`part_${index}_takeoffsNight`} value="0"/><input type="hidden" name={`part_${index}_approachesDay`} value="0"/><input type="hidden" name={`part_${index}_approachesNight`} value="0"/></>}</PilotFlyingQuestion>:null}
            {sourceRequirements?.reviewNightIfr?<><DurationField label="Night time" name={`part_${index}_nightTime`} placeholder="0:00 if none" value={review.nightTime} onChange={value=>updateReview(index,{nightTime:value,nightTimeSource:"MANUAL"})}>{review.nightTimeSource==="SUGGESTED"?"GPS + SERA suggestion · editable.":review.nightTimeSource==="MANUAL"&&nightTimeSuggestion?.status==="AVAILABLE"?`Pilot-entered · GPS + SERA suggestion was ${formatEasaDuration(nightTimeSuggestion.minutes)}.`:nightTimeUnavailableText(nightTimeSuggestion)}</DurationField><DurationField label="IFR time" name={`part_${index}_ifrTime`} placeholder="0:00 if none" value={review.ifrTime} onChange={value=>updateReview(index,{ifrTime:value})}>H:MM · always pilot-entered; GPS does not prove IFR.</DurationField></>:<><input type="hidden" name={`part_${index}_nightTime`} value=""/><input type="hidden" name={`part_${index}_ifrTime`} value=""/></>}
            <UtcTimeInput label="Off-block" utcHint name={`part_${index}_offBlock`} value={review.offBlock} describedBy={estimatedBlock?`part-${index}-block-estimate`:undefined} onChange={value=>updateReview(index,{offBlock:value,offBlockSource:"MANUAL"})}>{review.offBlockSource==="ESTIMATED"&&review.offBlock?<small>Estimate: detected Takeoff −{BLOCK_ESTIMATE_TAXI_MINUTES} min.</small>:takeoffNote&&!review.offBlock?<small>No estimate without a detected take-off.</small>:null}</UtcTimeInput>
            <UtcTimeInput label="Takeoff" utcHint name={`part_${index}_takeoff`} value={review.takeoff} onChange={value=>updateReview(index,{takeoff:value})}>{takeoffNote?<small data-time-unknown="takeoff">{takeoffNote} {review.takeoff?"Entered by you.":"Enter the time, and check the date."}</small>:null}</UtcTimeInput>
            <UtcTimeInput label="Landing" utcHint name={`part_${index}_landing`} value={review.landing} onChange={value=>updateReview(index,{landing:value})}>{landingNote?<small data-time-unknown="landing">{landingNote} {review.landing?"Entered by you.":"Enter the time."}</small>:null}</UtcTimeInput>
            <UtcTimeInput label="On-block" utcHint name={`part_${index}_onBlock`} value={review.onBlock} describedBy={estimatedBlock?`part-${index}-block-estimate`:undefined} onChange={value=>updateReview(index,{onBlock:value,onBlockSource:"MANUAL"})}>{review.onBlockSource==="ESTIMATED"&&review.onBlock?<small>Estimate: detected Landing +{BLOCK_ESTIMATE_TAXI_MINUTES} min.</small>:landingNote&&!review.onBlock?<small>No estimate without a detected landing.</small>:null}</UtcTimeInput>
            {estimatedBlock?<div className="wide"><p id={`part-${index}-block-estimate`} className="value-origin-note"><span>Suggested</span>FlyTally does not measure taxi time. It assumes {BLOCK_ESTIMATE_TAXI_MINUTES} minutes before Takeoff and after Landing. Enter the real times, or confirm the estimate.</p><label className="review-confirm"><input name={`part_${index}_blockTimesConfirmed`} type="checkbox" value="yes" checked={review.blockTimesConfirmed} onChange={event=>updateReview(index,{blockTimesConfirmed:event.target.checked})}/> Off-block and On-block are correct for this flight.</label></div>:<input type="hidden" name={`part_${index}_blockTimesConfirmed`} value="yes"/>}
            <label className="wide">Notes<textarea name={`part_${index}_note`} rows={2} maxLength={parts.length>1?FLIGHT_NOTE_MAX-SPLIT_NOTE_SUFFIX:FLIGHT_NOTE_MAX} value={review.note} onChange={event=>updateReview(index,{note:event.target.value})}/></label>
          </div>
          <FlightOverlapCheck registration={registration} date={review.date} offBlock={review.offBlock} takeoff={review.takeoff} landing={review.landing} onBlock={review.onBlock}/>
          {!sourceReady?<small className="field-message-error">Complete the explicit logbook evidence above before saving this flight.</small>:null}
        </article>;
      })}</div>
    </>:null}
    {analysis&&singleReview&&parts.length===1?<section className="entry-certification-summary gps-certification-summary" aria-label="Certification summary"><div className="section-heading"><div><p className="eyebrow">COMPLETION</p><h2>Review &amp; finish</h2></div></div><div className="entry-certification-grid">
      <div><span>Flight</span><strong>{singleReview.date||"—"} · {singleReview.departure||"—"} → {singleReview.arrival||"—"}</strong></div>
      <div><span>Aircraft / role</span><strong>{singleAircraftSummary} · {roleCrewSummary(singleRoleCrew,picConnections)}</strong><small>{singleOperationSummary}</small></div>
      <div><span>UTC times</span><strong>{singleReview.offBlock||"—"} / {singleReview.takeoff||"—"} / {singleReview.landing||"—"} / {singleReview.onBlock||"—"}</strong><small>Off-block / Takeoff / Landing / On-block{blockEstimateUsed(singleReview)&&!singleReview.blockTimesConfirmed?" · block times are unconfirmed estimates":""}</small></div>
      <div><span>Evidence</span><strong>{singleLandingSummary} · Night {singleReview.nightTime||"—"} · IFR {singleReview.ifrTime||"—"}</strong></div>
    </div><p className="value-origin-note"><span>Certification</span> Certified flights are locked; later changes are recorded as corrections.</p></section>:null}
    {analysis?<section className="import-save-summary" aria-live="polite"><div><strong>{parts.length===1?"Flight import":`${parts.length} flight import`}</strong><small>{profileError?"Selected aircraft needs configuration before GPS import can be saved.":requiresOperationEngine&&(!operationType||!engineType)?"Select Operation and Engine before saving.":billing==="INVALID"?"Resolve the stored aircraft billing setting.":gpsQualityNeedsAcknowledgement&&!gpsWarningAcknowledged?"Review the GPS quality warning.":airfieldsPending?"Checking the airfields near the track.":selectedBalloon&&!balloonOperation?"Select free / tethered operation.":ready?(pilotFlyingUnanswered?(parts.length===1?"Ready to save as a draft. Answer whether you were pilot flying to certify.":"Ready to save as drafts. Unanswered pilot-flying questions must be answered before certifying."):"Ready to save."):`${reviewReadyCount} of ${parts.length} flights have complete logbook evidence.`}</small></div><span className={ready?"ready":"needs-attention"}>{ready?"Ready to save":profileError?"Needs configuration":"Needs attention"}</span>{dirty?<small className="unsaved-indicator">Unsaved import</small>:null}</section>:null}
    
    <div className="form-actions field-actions" hidden={!analysis}><Submit ready={ready} certifyReady={!pilotFlyingUnanswered} hasTrack={Boolean(analysis&&parts.length)} partCount={parts.length} onReview={reviewImported}/></div>
  </form>;
}
