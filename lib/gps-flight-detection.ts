import { flightEnvelope,groundFlags,haversineKm,speeds,touchAndGoEvents,withoutGroundFlags,type FlightEnvelope,type KmlPoint,type TouchAndGoEvent } from "./track-processing.ts";

// Decides what a track says about one flight: which take-off and landing it contains and which
// landing-like patterns are landings. track-processing.ts finds movement patterns in the track alone.
// This module checks them against the ground: a descent and a climb look the same over a runway and
// over a practice area, and a log that starts in the cruise has no take-off to report.

/** Where an aircraft can land. The server looks these up, because the catalogue is not in the browser. */
export type Airfield={lat:number;lon:number;elevationM:number|null};
/** Real touch-and-goes lie within this distance of the airfield's reference point. */
export const AIRFIELD_RADIUS_KM=2.5;

/** Why FlyTally asks instead of counting. */
export type PossibleLandingReason="airfields-unchecked"|"stop-away-from-airfield"|"coverage-gap"|"stop-in-gap";
export type PossibleLanding={index:number;time:string|null;reason:PossibleLandingReason};
/** The track has no such moment: it starts (ends) in flight, or the moment lies in a coverage gap. */
export type MissingReason="in-flight"|"coverage-gap";
export type GpsFlight={
  /** Times are null when the track does not contain the take-off or landing. */
  envelope:FlightEnvelope;
  takeoffMissing:MissingReason|null;
  landingMissing:MissingReason|null;
  /** Touch-and-goes that are counted in the suggested total. */
  touches:TouchAndGoEvent[];
  /** Not counted. The pilot is asked. */
  possible:PossibleLanding[];
  /** Touch-and-go patterns away from every known airfield, or too high above one. */
  ignored:number;
};

/** What the pilot is told about a time that FlyTally did not fill in. */
export function missingTimeText(moment:"take-off"|"landing",reason:MissingReason){
  if(reason==="coverage-gap")return`The track has a gap at the ${moment}, so FlyTally does not know the time.`;
  return moment==="take-off"?"The track starts in flight, so it does not contain the take-off.":"The track ends in flight, so it does not contain the landing.";
}
export const POSSIBLE_LANDING_TEXT:Record<PossibleLandingReason,string>={
  "airfields-unchecked":"Looks like a touch-and-go, but the airfields nearby could not be checked.",
  "stop-away-from-airfield":"The aircraft stopped, but no known airfield is near.",
  "coverage-gap":"The aircraft descended to an airfield and climbed again. The track has a gap at the lowest point.",
  "stop-in-gap":"The track has a gap at an airfield, long enough for a landing and a new take-off.",
};

type Position={lat:number;lon:number};
const distanceKm=(a:Position,b:Position)=>haversineKm({...a,alt:null,time:null},{...b,alt:null,time:null});
const near=(a:Position,b:Position)=>distanceKm(a,b)<=AIRFIELD_RADIUS_KM;
/** Seconds between a point and the one before it, 0 when unknown. */
function gapSeconds(points:KmlPoint[],index:number){
  const from=points[index-1]?.time,to=points[index]?.time,value=from&&to?(Date.parse(to)-Date.parse(from))/1000:0;
  return value>0?value:0;
}
/** Speed between a point and the one before it, null when unknown. */
function legSpeed(points:KmlPoint[],index:number){const duration=gapSeconds(points,index);return duration?haversineKm(points[index-1],points[index])/duration*3600:null}

const peak=(speed:number[])=>speed.reduce((a,b)=>Math.max(a,b),0);

/** An altitude below which the aircraft is on or just above the ground at a place, in the log's own reference. */
type GroundLevel={altitude:number;/** Seen on the ground in this log; otherwise derived from the airfield elevation. */measured:boolean};
/** On the ground an aircraft is slow in absolute terms and for its own speed. A balloon drifts at 15 km/h in flight. */
const GROUND_SPEED_KMH=60,GROUND_SPEED_SHARE=.45;
const GROUND_MAX_LEG_SECONDS=60;
/** One slow leg can be a position error in the cruise. */
const GROUND_MIN_SAMPLES=3;
/** Pressure altitude differs from elevation by up to about this much. Slow flight further above is not taxiing. */
const PRESSURE_ALTITUDE_ERROR_M=150;
type GroundReference=(place:Position)=>GroundLevel|null;
function groundReference(points:KmlPoint[],airfields:Airfield[]|null,speeds:number[],flagged:boolean[]):GroundReference{
  const groundSpeed=Math.min(GROUND_SPEED_KMH,GROUND_SPEED_SHARE*peak(speeds));
  // The distance across a long gap says nothing about the speed: the aircraft may have flown a circuit.
  // A point flagged as on the ground has no altitude of its own; the nearest real sample is just above it.
  const slow=withoutGroundFlags(points).filter((point,index)=>{
    if(flagged[index])return Boolean(point.alt);
    const speed=index&&point.alt&&gapSeconds(points,index)<=GROUND_MAX_LEG_SECONDS?legSpeed(points,index):null;
    return speed!==null&&speed<groundSpeed;
  });
  const known=(airfields??[]).filter(airfield=>airfield.elevationM!==null);
  return place=>{
    const elevation=known.filter(airfield=>near(airfield,place)).sort((a,b)=>distanceKm(a,place)-distanceKm(b,place))[0]?.elevationM??null;
    const altitudes=slow.filter(point=>near(point,place)&&(elevation===null||point.alt!<=elevation+PRESSURE_ALTITUDE_ERROR_M)).map(point=>point.alt!);
    // Slow flight can only be higher than the ground, so the lower quartile is the better estimate.
    if(altitudes.length>=GROUND_MIN_SAMPLES)return{altitude:altitudes.sort((a,b)=>a-b)[Math.floor(altitudes.length/4)],measured:true};
    return elevation===null?null:{altitude:elevation,measured:false};
  };
}

/** Up to this height above the ground the take-off or landing is only seconds away from the first or last sample. */
const EDGE_MAX_HEIGHT_M=100;
const EDGE_MAX_UNSEEN_SECONDS=120;
const TAXI_KMH=40,TAXI_SPEED_SHARE=.3;
const AIRBORNE_KMH=50;
/**
 * Does the track contain the take-off (first=true) or the landing? `index` is the first or last
 * airborne sample. Without evidence of the ground the answer is no: then nothing in the track is the
 * moment the pilot has to log.
 */
function missingEdge(points:KmlPoint[],index:number,first:boolean,groundAt:GroundReference,speed:number[],flagged:boolean[]):MissingReason|null{
  const edge=first?0:points.length-1,outward=first?-1:1;
  const heightAt=(at:number)=>{
    if(flagged[at])return 0;
    const level=groundAt(points[at]),altitude=points[at].alt;
    return level===null||altitude===null?null:altitude-level.altitude;
  };
  const low=(at:number)=>{const height=heightAt(at);return height!==null&&height<=EDGE_MAX_HEIGHT_M};
  const high=(at:number)=>{const height=heightAt(at);return height!==null&&height>EDGE_MAX_HEIGHT_M};
  // From the edge of the track inwards, up to the first fast sample: taxi or standing.
  const taxi=Math.min(TAXI_KMH,TAXI_SPEED_SHARE*peak(speed));let stood=false;
  for(let at=edge;at!==index&&speed[at]<AIRBORNE_KMH&&!stood;at-=outward){
    const leg=legSpeed(points,first?at+1:at);
    stood=flagged[at]||leg!==null&&leg<taxi&&!high(at);
  }
  if(!stood&&!low(edge))return"in-flight";
  if(low(index))return null;
  // Otherwise the last sample before the take-off (the first one after the landing) must be close in time.
  let outer=index,unseen=0;
  do{outer+=outward;if(outer<0||outer>=points.length)return"in-flight";unseen+=gapSeconds(points,first?outer+1:outer)}while(high(outer));
  return unseen<=EDGE_MAX_UNSEEN_SECONDS?null:"coverage-gap";
}

/** A real touchdown is not higher than this above the ground, allowing for altitude steps and sparse samples. */
const TOUCHDOWN_MAX_HEIGHT_M=30;
const STEEP_VERTICAL_SPEED_MPS=5;
/**
 * Does a touch-and-go pattern reach the level where this log shows the ground? A log that never shows
 * it cannot rule the touchdown out. "hidden" means that the aircraft was not seen that low, but the
 * coverage gap next to its lowest point is long enough for the rest of the descent and the climb.
 */
function touchdownLevel(points:KmlPoint[],event:TouchAndGoEvent,own:KmlPoint[],groundAt:GroundReference):"ground"|"hidden"|"above"{
  const altitude=points[event.index].alt;if(event.signal==="speed"||!altitude)return"ground";
  const place=points[event.index],ground=groundAt(place);
  // The first and last samples of the flight are at or just above the ground of their airfield.
  const edges=own.filter(point=>point.alt&&near(point,place)).map(point=>point.alt!+TOUCHDOWN_MAX_HEIGHT_M);
  const highest=ground?.measured?ground.altitude+TOUCHDOWN_MAX_HEIGHT_M:Math.min(ground?ground.altitude+PRESSURE_ALTITUDE_ERROR_M:Infinity,...edges);
  if(altitude<=highest)return"ground";
  const level=ground?.altitude??highest-TOUCHDOWN_MAX_HEIGHT_M;
  const room=(index:number)=>{
    const a=points[index-1],b=points[index];
    return Boolean(a?.alt&&b?.alt)&&gapSeconds(points,index)>=(a.alt!+b.alt!-2*level)/STEEP_VERTICAL_SPEED_MPS;
  };
  return room(event.index)||room(event.index+1)?"hidden":"above";
}

const HIDDEN_STOP_MAX_HEIGHT_M=45;
const FLYING_KMH=70,FLYING_MIN_SECONDS=30;
/** A long gap in which the aircraft hardly moved. It may have stood on the ground, or flown a circuit unseen. */
const STILL_GAP_MIN_SECONDS=90;
const STILL_GAP_MAX_KMH=25;
const isStillGap=(points:KmlPoint[],index:number)=>gapSeconds(points,index)>=STILL_GAP_MIN_SECONDS&&legSpeed(points,index)!<=STILL_GAP_MAX_KMH;
/**
 * Coverage gaps in which the aircraft may have landed, stopped and taken off again: it hardly moved
 * for a while, was low on both sides and flew before and after. The number is the index after the gap.
 */
function hiddenStops(points:KmlPoint[],groundAt:GroundReference,flagged:boolean[]){
  const flying=points.map((_,index)=>(legSpeed(points,index)??0)>FLYING_KMH?gapSeconds(points,index):0);
  let before=0,after=flying.reduce((a,b)=>a+b,0);const stops:number[]=[];
  for(let index=1;index<points.length;index++){
    before+=flying[index-1];after-=flying[index-1];
    if(!isStillGap(points,index)||before<FLYING_MIN_SECONDS||after<FLYING_MIN_SECONDS)continue;
    const down=[index-1,index].every(at=>{
      if(flagged[at])return true;
      const ground=groundAt(points[at]),altitude=points[at].alt;
      return ground!==null&&altitude!==null&&altitude<=ground.altitude+(ground.measured?HIDDEN_STOP_MAX_HEIGHT_M:EDGE_MAX_HEIGHT_M);
    });
    if(down)stops.push(index);
  }
  return stops;
}

/** Positions for which the airfields must be known before detectGpsFlight() can decide. */
export function airfieldLookupPoints(points:KmlPoint[]):Position[]{
  if(!points.length)return[];
  const {takeoffIndex,landingIndex}=flightEnvelope(points),gaps=points.flatMap((_,index)=>isStillGap(points,index)?[index-1,index]:[]);
  const indices=[0,points.length-1,takeoffIndex,landingIndex,...touchAndGoEvents(points).map(event=>event.index),...gaps];
  return[...new Set(indices)].map(index=>({lat:points[index].lat,lon:points[index].lon}));
}

/**
 * `airfields` is null while they are not known, for example when the lookup failed: nothing that
 * depends on them is counted then. The flight's own take-off and landing places are airfields too,
 * because small strips are often missing from the catalogue.
 */
export function detectGpsFlight(points:KmlPoint[],airfields:Airfield[]|null):GpsFlight{
  const movement=flightEnvelope(points),possible:PossibleLanding[]=[];let touches:TouchAndGoEvent[]=[],ignored=0;
  if(points.length<2)return{envelope:movement,takeoffMissing:null,landingMissing:null,touches,possible,ignored};
  const speed=speeds(points),flagged=groundFlags(points,speed),groundAt=groundReference(points,airfields,speed,flagged);
  const takeoffMissing=missingEdge(points,movement.takeoffIndex,true,groundAt,speed,flagged),landingMissing=missingEdge(points,movement.landingIndex,false,groundAt,speed,flagged);
  const envelope={...movement,...takeoffMissing?{takeoffUtc:null,offBlockUtc:null}:{},...landingMissing?{landingUtc:null,onBlockUtc:null}:{}};
  const own=[...takeoffMissing?[]:[points[movement.takeoffIndex]],...landingMissing?[]:[points[movement.landingIndex]]];
  const firstTouch=takeoffMissing?0:movement.takeoffIndex+1,lastTouch=landingMissing?points.length-1:movement.landingIndex-1;
  for(const event of touchAndGoEvents(points)){
    // Altitude noise while taxiing looks like a small circuit.
    if(event.index<firstTouch||event.index>lastTouch)continue;
    const place=points[event.index],ask=(reason:PossibleLandingReason)=>possible.push({index:event.index,time:event.time,reason});
    const level=touchdownLevel(points,event,own,groundAt);
    if(level==="above"){ignored++;continue}
    if([...own,...airfields??[]].some(airfield=>near(airfield,place))){if(level==="hidden")ask("coverage-gap");else touches.push(event)}
    // A stop is stronger evidence than a descent: helicopters and gliders do land away from airfields.
    else if(airfields&&event.signal==="speed")ask("stop-away-from-airfield");
    else if(airfields)ignored++;
    else ask("airfields-unchecked");
  }
  const time=(index:number)=>Date.parse(points[index].time??"");
  for(const index of hiddenStops(points,groundAt,flagged)){
    // A pattern next to the gap is that landing, seen from one side. Nobody saw the stop, so it is a question too.
    const beside=(event:{index:number})=>time(event.index)>time(index-1)-60_000&&time(event.index)<time(index)+60_000;
    const counted=touches.some(beside);touches=touches.filter(event=>!beside(event));
    if(possible.some(beside))continue;
    if(!counted&&airfields&&![...own,...airfields].some(airfield=>near(airfield,points[index-1])))continue;
    possible.push({index:index-1,time:points[index-1].time,reason:"stop-in-gap"});
  }
  possible.sort((a,b)=>a.index-b.index);
  return{envelope,takeoffMissing,landingMissing,touches,possible,ignored};
}
