import { LAUNCH_METHODS } from "./flight-input.ts";
import { gpsFlightNightMinutesSuggestion,gpsLandingDayNightSuggestion,gpsPfMovementDayNightSuggestion,type CivilTwilightLandingSuggestion,type CivilTwilightNightTimeSuggestion } from "./civil-twilight.ts";
import { formatEasaDuration } from "./easa-logbook.ts";
import type { GpsImportSourceRequirements } from "./gps-import-integrity.ts";
import { initialPilotFlyingAnswer,pilotFlyingCountError,reviewWithLandingTotal } from "./pilot-flying.ts";
import { detectGpsFlight,missingTimeText,type Airfield,type GpsFlight } from "./gps-flight-detection.ts";
import { flightEnvelope,hasAirborneMovement,trackQuality,trackStats,type KmlPoint } from "./track-processing.ts";
import { utcParts } from "./track-time.ts";

// The review a pilot completes for each detected flight before a GPS import is saved. The server
// checks the submitted values again in importKmlFlight().

export type LandingSplitSource="UNSET"|"SUGGESTED"|"MANUAL";
export type NightTimeSource="UNSET"|"SUGGESTED"|"MANUAL";
export type BlockTimeSource="ESTIMATED"|"MANUAL";
export type GpsFlightReview={date:string;offBlock:string;offBlockSource:BlockTimeSource;takeoff:string;landing:string;onBlock:string;onBlockSource:BlockTimeSource;blockTimesConfirmed:boolean;departure:string;arrival:string;starts:string;takeoffs:string;landingsDay:string;landingsNight:string;landingSplitSource:LandingSplitSource;pfMovement:""|"yes"|"no";takeoffsDay:string;takeoffsNight:string;approachesDay:string;approachesNight:string;launchMethod:string;launches:string;nightTime:string;nightTimeSource:NightTimeSource;ifrTime:string;note:string;
  /** Fields the pilot changed. A later detection result must not replace them. */
  edited:string[];
  /** Answers about possible landings, by their point in the track. */
  possible:Record<number,"yes"|"no">};

/** Landings the log supports: the final one, the counted touch-and-goes and those the pilot confirmed. */
export const suggestedLandings=(flight:GpsFlight,possible:GpsFlightReview["possible"])=>String(1+flight.touches.length+flight.possible.filter(event=>possible[event.index]==="yes").length);

export function reviewFor(part:KmlPoint[],flight=detectGpsFlight(part,null)):GpsFlightReview{
  const envelope=flight.envelope,stats=trackStats(part),fallbackStart=utcParts(stats.startUtc),off=utcParts(envelope.offBlockUtc),takeoff=utcParts(envelope.takeoffUtc),landing=utcParts(envelope.landingUtc),on=utcParts(envelope.onBlockUtc),movements=suggestedLandings(flight,{});
  return{date:off?.date||takeoff?.date||fallbackStart?.date||"",offBlock:off?.time||"",offBlockSource:"ESTIMATED",takeoff:takeoff?.time||"",landing:landing?.time||"",onBlock:on?.time||"",onBlockSource:"ESTIMATED",blockTimesConfirmed:false,departure:"",arrival:"",starts:movements,takeoffs:movements,landingsDay:"",landingsNight:"",landingSplitSource:"UNSET",pfMovement:initialPilotFlyingAnswer({editing:false}),takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:"",launchMethod:"",launches:"",nightTime:"",nightTimeSource:"UNSET",ifrTime:"",note:"",edited:[],possible:{}};
}

/** A change made by the pilot. */
export const withPilotEdit=(review:GpsFlightReview,patch:Partial<GpsFlightReview>):GpsFlightReview=>({...review,...patch,edited:[...new Set([...review.edited,...Object.keys(patch)])]});

function withSuggestedLandings(review:GpsFlightReview,flight:GpsFlight):GpsFlightReview{
  const total=suggestedLandings(flight,review.possible);
  const next=review.edited.includes("takeoffs")?review:{...review,takeoffs:total};
  return review.edited.includes("starts")||review.starts===total?next:reviewWithLandingTotal(next,total);
}

/** Applies a detection result that came later, once the airfields are known. What the pilot changed stays. */
export function withDetection(review:GpsFlightReview,part:KmlPoint[],flight:GpsFlight):GpsFlightReview{
  const detected=reviewFor(part,flight),next={...review};
  for(const field of ["date","offBlock","takeoff","landing","onBlock"] as const)if(!review.edited.includes(field))next[field]=detected[field];
  // The pilot confirmed other estimates than these.
  if(next.offBlock!==review.offBlock||next.onBlock!==review.onBlock)next.blockTimesConfirmed=false;
  // The split was made from other landings. It is offered again from these.
  if(review.landingSplitSource==="SUGGESTED")Object.assign(next,{landingsDay:"",landingsNight:"",landingSplitSource:"UNSET"});
  return withSuggestedLandings(next,flight);
}

export function withPossibleLanding(review:GpsFlightReview,flight:GpsFlight,index:number,answer:"yes"|"no"):GpsFlightReview{
  return withSuggestedLandings({...review,possible:{...review.possible,[index]:answer}},flight);
}
/** A total the pilot entered already answers the question. */
export const landingTotalEntered=(review:GpsFlightReview)=>review.edited.includes("starts");
export const possibleLandingsOpen=(review:GpsFlightReview,flight:GpsFlight)=>!landingTotalEntered(review)&&flight.possible.some(event=>!review.possible[event.index]);

/** Tells the server which values the pilot entered: `part_N_entered`, the names separated by commas. */
export const enteredField=(review:GpsFlightReview)=>review.edited.join(",");
/**
 * Why an imported flight may not be saved as submitted, or "". The server calls this with its own
 * detection: a possible landing needs an answer or a total from the pilot, and a time that the track
 * does not contain is accepted only when the pilot entered it.
 */
export function detectionProblem(part:KmlPoint[],flight:GpsFlight,submitted:{entered:string;value:(field:"offBlock"|"takeoff"|"landing"|"onBlock")=>string;answer:(index:number)=>string}){
  const entered=new Set(submitted.entered.split(",")),movement=flightEnvelope(part);
  const open=entered.has("starts")?undefined:flight.possible.find(event=>!["yes","no"].includes(submitted.answer(event.index)));
  if(open){const at=utcParts(open.time);return`the track shows a possible landing${at?` at ${at.time} UTC`:""} that was not reviewed. Answer Yes or No, or enter the landing total yourself.`}
  const checks=[["takeoff",flight.takeoffMissing,movement.takeoffUtc,"take-off"],["offBlock",flight.takeoffMissing,movement.offBlockUtc,"take-off"],["landing",flight.landingMissing,movement.landingUtc,"landing"],["onBlock",flight.landingMissing,movement.onBlockUtc,"landing"]] as const;
  for(const[field,missing,fromTrack,moment] of checks){
    const value=submitted.value(field);
    if(missing&&value&&!entered.has(field)&&value===utcParts(fromTrack)?.time)return`${missingTimeText(moment,missing)} Enter the ${field==="offBlock"?"Off-block":field==="onBlock"?"On-block":field==="takeoff"?"Takeoff":"Landing"} time yourself.`;
  }
  return"";
}

function explicitCount(value:string){return /^\d{1,2}$/.test(value)&&Number(value)>=0&&Number(value)<=99}
export function gpsSourceReviewReady(review:GpsFlightReview,requirements:GpsImportSourceRequirements){
  const starts=Number(review.starts);
  if(!Number.isInteger(starts)||starts<0||starts>99)return false;
  if(requirements.landingMode==="DAY_NIGHT"){
    if(!explicitCount(review.landingsDay)||!explicitCount(review.landingsNight)||Number(review.landingsDay)+Number(review.landingsNight)!==starts)return false;
  }else if(!explicitCount(review.landingsDay)||Number(review.landingsDay)!==starts)return false;
  if(requirements.movementMode==="SAILPLANE_LAUNCH"&&(!LAUNCH_METHODS.includes(review.launchMethod as (typeof LAUNCH_METHODS)[number])||!explicitCount(review.launches)||Number(review.launches)<1))return false;
  if(requirements.movementMode==="EXPLICIT_TAKEOFFS"){
    const takeoffs=Number(review.takeoffs);
    if(!Number.isInteger(takeoffs)||takeoffs<0||takeoffs>99||!explicitCount(review.takeoffsDay)||!explicitCount(review.takeoffsNight)||Number(review.takeoffsDay)+Number(review.takeoffsNight)!==takeoffs)return false;
  }
  if(requirements.movementMode==="FCL060_PF"&&review.pfMovement==="yes"&&![review.takeoffsDay,review.takeoffsNight,review.approachesDay,review.approachesNight].every(explicitCount))return false;
  if(requirements.movementMode==="FCL060_PF"&&review.pfMovement==="yes"&&pilotFlyingCountError(review,starts))return false;
  return true;
}
/** An untouched estimate is not a logbook value until the pilot confirms it. */
export const blockEstimateUsed=(review:GpsFlightReview)=>review.offBlockSource==="ESTIMATED"&&Boolean(review.offBlock)||review.onBlockSource==="ESTIMATED"&&Boolean(review.onBlock);
export const blockTimesReady=(review:GpsFlightReview)=>!blockEstimateUsed(review)||review.blockTimesConfirmed;

/** What the detector says about one flight. `airfields` is null until they are known. It does not depend on the form, so it is not repeated on every keystroke. */
export function partFacts(part:KmlPoint[],airfields:Airfield[]|null=null){
  const flight=detectGpsFlight(part,airfields);
  return{stats:trackStats(part),detected:flightEnvelope(part),flight,credible:hasAirborneMovement(part),quality:trackQuality(part),landing:gpsLandingDayNightSuggestion(part,flight),pf:gpsPfMovementDayNightSuggestion(part,flight)};
}

/**
 * Reads a chosen track file. null means the pilot has chosen another file in the meantime, so neither
 * the result nor an error of this one may be shown.
 */
export async function readTrackSource<T>(file:Pick<File,"text">,isCurrent:()=>boolean,parse:(source:string)=>T):Promise<{track:T;error?:undefined}|{track?:undefined;error:string}|null>{
  let source:string;
  try{source=await file.text()}catch{return isCurrent()?{error:"Unable to read the selected GPS file. Choose another KML, GPX or CSV track."}:null}
  if(!isCurrent())return null;
  try{return{track:parse(source)}}catch{return{error:"Unable to process the selected GPS file. Choose a valid KML, GPX or CSV track."}}
}

/** Offers the GPS day/night split of the reviewed landing total. What the pilot typed stays. No suggestion means it does not apply to this aircraft. */
export function withLandingSuggestion(review:GpsFlightReview,suggestion:CivilTwilightLandingSuggestion|undefined):GpsFlightReview{
  if(review.landingSplitSource==="MANUAL")return review;
  if(!suggestion)return review.landingSplitSource==="SUGGESTED"?{...review,landingsDay:"",landingsNight:"",landingSplitSource:"UNSET"}:review;
  if(review.landingSplitSource!=="UNSET"||review.landingsDay||review.landingsNight)return review;
  if(suggestion.status!=="AVAILABLE"||Number(review.starts)!==suggestion.total)return review;
  return{...review,landingsDay:String(suggestion.day),landingsNight:String(suggestion.night),landingSplitSource:"SUGGESTED"};
}

/** Night time to offer for each reviewed flight. It depends on the date and times in the form, not only on the log. */
export function nightSuggestions(parts:KmlPoint[][],times:Array<Pick<GpsFlightReview,"date"|"offBlock"|"takeoff"|"landing"|"onBlock">>){
  return times.map((flight,index)=>gpsFlightNightMinutesSuggestion(parts[index]??[],flight));
}

/** Offers the GPS night time and takes it back when it is no longer available. What the pilot typed stays. */
export function withNightSuggestion(review:GpsFlightReview,suggestion:CivilTwilightNightTimeSuggestion|undefined):GpsFlightReview{
  if(review.nightTimeSource==="MANUAL"||review.nightTimeSource==="UNSET"&&review.nightTime)return review;
  if(suggestion?.status==="AVAILABLE")return{...review,nightTime:formatEasaDuration(suggestion.minutes),nightTimeSource:"SUGGESTED"};
  return review.nightTimeSource==="SUGGESTED"?{...review,nightTime:"",nightTimeSource:"UNSET"}:review;
}
