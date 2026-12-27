import { flightEnvelope,groundFlags,hasGroundFlags,haversineKm,PRESSURE_ALTITUDE_ERROR_M,SAME_TOUCHDOWN_SECONDS,speeds,touchAndGoEvents,UNSEEN_STOP_SECONDS,withoutGroundFlags,type FlightEnvelope,type KmlPoint,type TouchAndGoEvent } from "./track-processing.ts";

// Decides what a track says about one flight: which take-off and landing it contains and which
// landing-like patterns are landings. track-processing.ts finds movement patterns in the track alone.
// This module checks them against the ground: a descent and a climb look the same over a runway and
// over a practice area, and a log that starts in the cruise has no take-off to report.

/** Where an aircraft can land. The server looks these up, because the catalogue is not in the browser. */
export type Airfield={lat:number;lon:number;elevationM:number|null};
/** Real touch-and-goes lie within this distance of the airfield's reference point. */
export const AIRFIELD_RADIUS_KM=2.5;

/** Why FlyTally asks instead of counting. */
export type PossibleLandingReason="airfields-unchecked"|"ground-unknown"|"stop-away-from-airfield"|"coverage-gap"|"stop-in-gap"|"stop-in-gap-unchecked"|"no-slowdown";
export type PossibleLanding={index:number;time:string|null;reason:PossibleLandingReason};
/**
 * Why a time is not known: the track starts (ends) in flight, the moment lies in a coverage gap, the
 * samples do not show the moment, or the aircraft was slow where nothing tells how high the ground is.
 */
export type MissingReason="in-flight"|"coverage-gap"|"not-visible"|"ground-unknown";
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

/** A track that starts (ends) in flight or at an unknown height does not show the airport. One with a gap or an unclear moment does. */
export const airportUnknown=(reason:MissingReason|null)=>reason==="in-flight"||reason==="ground-unknown";

/** What the pilot is told about a time that FlyTally did not fill in. */
export function missingTimeText(moment:"take-off"|"landing",reason:MissingReason){
  if(reason==="coverage-gap")return`The track has a gap at the ${moment}, so FlyTally does not know the time.`;
  if(reason==="not-visible")return`The track does not show the moment of the ${moment} clearly, so FlyTally does not know the time.`;
  if(reason==="ground-unknown")return`FlyTally does not know the elevation where the track ${moment==="take-off"?"starts":"ends"}, so it cannot tell if the track contains the ${moment}.`;
  return moment==="take-off"?"The track starts in flight, so it does not contain the take-off.":"The track ends in flight, so it does not contain the landing.";
}
export const POSSIBLE_LANDING_TEXT:Record<PossibleLandingReason,string>={
  "airfields-unchecked":"Looks like a touch-and-go, but the airfields nearby could not be checked.",
  "ground-unknown":"The aircraft descended near an airfield and climbed again. FlyTally does not know the elevation there.",
  "stop-away-from-airfield":"The aircraft stopped, but not at an airfield that FlyTally knows. Heliports are not checked.",
  "coverage-gap":"The aircraft descended to an airfield and climbed again. The track has a gap at the lowest point.",
  "no-slowdown":"The aircraft came down to the runway and climbed again without slowing down. It may have been a low pass or a go-around.",
  "stop-in-gap":"The track has a gap at an airfield, long enough for a landing and a new take-off.",
  "stop-in-gap-unchecked":"The track has a gap long enough for a landing and a new take-off. The airfields nearby could not be checked.",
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
/** Without a known elevation, only an aircraft that stands still at the lowest level of the log shows the ground. */
const STANDING_SECONDS=20,STANDING_NOISE_M=15,STANDING_MPS=.5,STANDING_MAX_ALTITUDE_CHANGE_M=15,LOWEST_LEVEL_M=30,LOWEST_LEVEL_MIN_CLIMB_M=100;
type GroundReference=(place:Position)=>GroundLevel|null;
/** Places this close (about 20 m) share one ground level, so a long log is not searched again for every sample. */
const PLACE_GRID_DEGREES=.0002;
/** More slow samples than this do not change the level, only the time it takes. */
const GROUND_MAX_SAMPLES=2000;
const thinned=<T>(items:T[])=>{const step=Math.ceil(items.length/GROUND_MAX_SAMPLES);return step>1?items.filter((_,index)=>index%step===0):items};
function byPlace<T>(find:(place:Position)=>T):(place:Position)=>T{
  const known=new Map<string,T>();
  return({lat,lon})=>{
    const row=Math.round(lat/PLACE_GRID_DEGREES),column=Math.round(lon/PLACE_GRID_DEGREES),key=`${row},${column}`;
    if(!known.has(key))known.set(key,find({lat:row*PLACE_GRID_DEGREES,lon:column*PLACE_GRID_DEGREES}));
    return known.get(key)!;
  };
}
function elevationReference(airfields:Airfield[]|null){
  const known=(airfields??[]).filter(airfield=>airfield.elevationM!==null);
  return byPlace(place=>known.filter(airfield=>near(airfield,place)).sort((a,b)=>distanceKm(a,place)-distanceKm(b,place))[0]?.elevationM??null);
}
function groundReference(points:KmlPoint[],elevationAt:(place:Position)=>number|null,speeds:number[],flagged:boolean[]):GroundReference{
  const top=peak(speeds),groundSpeed=Math.min(GROUND_SPEED_KMH,GROUND_SPEED_SHARE*top),levels=withoutGroundFlags(points);
  // The distance across a long gap says nothing about the speed: the aircraft may have flown a circuit.
  // A point flagged as on the ground has no altitude of its own; the nearest real sample is just above it.
  const slow=thinned(levels.filter((point,index)=>{
    if(flagged[index])return Boolean(point.alt);
    const speed=index&&point.alt&&gapSeconds(points,index)<=GROUND_MAX_LEG_SECONDS?legSpeed(points,index):null;
    return speed!==null&&speed<groundSpeed;
  }));
  // A hover or a thermal is slow as well, so where nothing bounds the height the level has to look like a parked aircraft.
  const altitudes=points.flatMap(point=>point.alt?[point.alt]:[]),lowest=altitudes.reduce((a,b)=>Math.min(a,b),Infinity),highest=altitudes.reduce((a,b)=>Math.max(a,b),-Infinity);
  const parked=points.map((point,index)=>flagged[index]&&Boolean(levels[index].alt));
  if(highest>=lowest+LOWEST_LEVEL_MIN_CLIMB_M)for(let index=1;index<points.length;index++){
    const{alt}=points[index];if(!alt||alt>lowest+LOWEST_LEVEL_M)continue;
    // Position errors move a parked aircraft by some metres, so the distance is taken over a while. A balloon drifts further.
    let from=index,duration=0;
    while(from>0&&duration<STANDING_SECONDS){
      const gap=gapSeconds(points,from),before=points[from-1].alt;
      if(!gap||gap>GROUND_MAX_LEG_SECONDS||!before||Math.abs(before-alt)>STANDING_MAX_ALTITUDE_CHANGE_M)break;
      duration+=gap;from--;
    }
    if(duration>=STANDING_SECONDS&&haversineKm(points[from],points[index])*1000<=STANDING_NOISE_M+STANDING_MPS*duration)parked.fill(true,from,index+1);
  }
  const standing=thinned(levels.filter((_,index)=>parked[index]));
  return byPlace(place=>{
    const elevation=elevationAt(place);
    const seen=(elevation===null?standing:slow).filter(point=>near(point,place)&&(elevation===null||point.alt!<=elevation+PRESSURE_ALTITUDE_ERROR_M)).map(point=>point.alt!);
    // Slow flight can only be higher than the ground, so the lower quartile is the better estimate.
    if(seen.length>=GROUND_MIN_SAMPLES)return{altitude:seen.sort((a,b)=>a-b)[Math.floor(seen.length/4)],measured:true};
    return elevation===null?null:{altitude:elevation,measured:false};
  });
}

/** Up to this height above the ground the take-off or landing is only seconds away from the first or last sample. */
const EDGE_MAX_HEIGHT_M=100;
const EDGE_MAX_UNSEEN_SECONDS=120;
const EDGE_ON_GROUND_M=30;
const TAXI_KMH=40,TAXI_SPEED_SHARE=.3;
const AIRBORNE_KMH=50;
/**
 * Does the track contain the take-off (first=true) or the landing? `index` is the first or last
 * airborne sample. Without evidence of the ground the answer is no: then nothing in the track is the
 * moment the pilot has to log.
 */
function missingEdge(points:KmlPoint[],index:number,first:boolean,groundAt:GroundReference,speed:number[],flagged:boolean[]):MissingReason|null{
  const altitudes=points.some(point=>Number.isFinite(point.alt)),zeroIsMark=hasGroundFlags(points);
  const edge=first?0:points.length-1,outward=first?-1:1;
  const heightAt=(at:number)=>{
    if(flagged[at])return 0;
    const level=groundAt(points[at]),altitude=points[at].alt;
    // A zero that is not a ground mark is a missing altitude.
    return level===null||altitude===null||altitude===0&&zeroIsMark?null:altitude-level.altitude;
  };
  const low=(at:number)=>{const height=heightAt(at);return height!==null&&height<=EDGE_MAX_HEIGHT_M};
  const high=(at:number)=>{const height=heightAt(at);return height!==null&&height>EDGE_MAX_HEIGHT_M};
  // From the edge of the track inwards, up to the first fast sample: taxi or standing.
  const taxi=Math.min(TAXI_KMH,TAXI_SPEED_SHARE*peak(speed));let stood=false,slow=false,seen=edge;
  for(let at=edge;at!==index&&speed[at]<AIRBORNE_KMH&&!stood;at-=outward){
    const leg=legSpeed(points,first?at+1:at);
    const slowHere=leg!==null&&leg<taxi&&!high(at);
    slow||=slowHere;
    // Slow is not yet on the ground: gliders circle and helicopters hover. Only a log without altitudes has no better evidence.
    stood=flagged[at]||slowHere&&(low(at)||!altitudes);seen=at;
  }
  // Slow and low, but the track goes on to climb where the ground is not known: the aircraft was only flying slowly.
  const levels=withoutGroundFlags(points),standing=levels[seen].alt;
  if(stood&&standing!==null)for(let at=seen;at!==edge;){at+=outward;const{alt}=levels[at];if(alt!==null&&alt>standing+EDGE_MAX_HEIGHT_M){stood=false;slow=true;break}}
  if(!stood&&!low(edge))return slow?"ground-unknown":"in-flight";
  // From there to the ground: the last sample in the air is the moment only when the log shows the rest,
  // without a gap, and the time above the edge height is short.
  let unseen=0;
  for(let at=index;(heightAt(at)??(at===index?Infinity:0))>EDGE_ON_GROUND_M;at+=outward){
    const next=at+outward,above=high(at)||at===index&&!low(at);
    if(next<0||next>=points.length)return above?"in-flight":null;
    const gap=gapSeconds(points,first?at:next);
    if(gap>UNSEEN_STOP_SECONDS)return"coverage-gap";
    if(above&&(unseen+=gap)>EDGE_MAX_UNSEEN_SECONDS)return"not-visible";
  }
  return null;
}

/** A real touchdown is not higher than this above the ground, allowing for altitude steps and sparse samples. */
const TOUCHDOWN_MAX_HEIGHT_M=30;
/** The same where only the elevation is known, not the level this log shows there. Usual pressure differences fit in. */
const UNSEEN_GROUND_MARGIN_M=150;
const STEEP_VERTICAL_SPEED_MPS=5;
/**
 * Does a touch-and-go pattern reach the ground? "hidden" means that the aircraft was not seen that low, but the
 * coverage gap next to its lowest point is long enough for the rest of the descent and the climb.
 * "unknown" means that nothing shows how high the ground is there.
 */
function touchdownLevel(points:KmlPoint[],event:TouchAndGoEvent,own:KmlPoint[],groundAt:GroundReference):"ground"|"hidden"|"unknown"|"above"{
  const altitude=points[event.index].alt;if(event.signal==="speed"||!altitude)return"ground";
  const place=points[event.index],ground=groundAt(place);
  // The first and last samples of the flight are at or just above the ground of their airfield.
  const edges=own.filter(point=>point.alt&&near(point,place)).map(point=>point.alt!+TOUCHDOWN_MAX_HEIGHT_M);
  const highest=ground?.measured?ground.altitude+TOUCHDOWN_MAX_HEIGHT_M:Math.min(ground?ground.altitude+UNSEEN_GROUND_MARGIN_M:Infinity,...edges);
  if(highest===Infinity)return"unknown";
  if(altitude<=highest)return"ground";
  const level=ground?.altitude??highest-TOUCHDOWN_MAX_HEIGHT_M;
  const room=(index:number)=>{
    const a=points[index-1],b=points[index];
    return Boolean(a?.alt&&b?.alt)&&gapSeconds(points,index)>=(a.alt!+b.alt!-2*level)/STEEP_VERTICAL_SPEED_MPS;
  };
  return room(event.index)||room(event.index+1)?"hidden":"above";
}

/** On the runway an aircraft is slower than on its approach. In a low pass or a go-around it keeps its speed. */
const RUNWAY_SPEED_SHARE=.9;
const RUNWAY_SEARCH_SECONDS=20,RUNWAY_MEAN_SECONDS=10,RUNWAY_MAX_LEG_SECONDS=8,APPROACH_FROM_SECONDS=70;
function keptItsSpeed(points:KmlPoint[],index:number){
  const at=Date.parse(points[index].time??""),legs:Array<{middle:number;duration:number;kmh:number}>=[];
  const add=(leg:number)=>{
    const duration=gapSeconds(points,leg),middle=(Date.parse(points[leg].time??"")-at)/1000-duration/2;
    if(duration)legs.push({middle,duration,kmh:legSpeed(points,leg)!});
    return middle;
  };
  for(let leg=index;leg>0;leg--)if(add(leg)<-APPROACH_FROM_SECONDS)break;
  for(let leg=index+1;leg<points.length;leg++)if(add(leg)>RUNWAY_SEARCH_SECONDS+RUNWAY_MEAN_SECONDS)break;
  const mean=(from:number,to:number)=>{
    const within=legs.filter(leg=>leg.middle>=from&&leg.middle<=to),duration=within.reduce((sum,leg)=>sum+leg.duration,0);
    return duration?within.reduce((sum,leg)=>sum+leg.kmh*leg.duration,0)/duration:null;
  };
  // Between sparse samples the slowdown cannot be seen.
  if(legs.some(leg=>leg.duration>RUNWAY_MAX_LEG_SECONDS&&Math.abs(leg.middle)-leg.duration/2<=RUNWAY_SEARCH_SECONDS))return false;
  const approach=mean(-APPROACH_FROM_SECONDS,-RUNWAY_SEARCH_SECONDS);let runway=Infinity;
  for(let middle=-RUNWAY_SEARCH_SECONDS;middle<=RUNWAY_SEARCH_SECONDS;middle+=4)runway=Math.min(runway,mean(middle-RUNWAY_MEAN_SECONDS/2,middle+RUNWAY_MEAN_SECONDS/2)??Infinity);
  return approach!==null&&Number.isFinite(runway)&&runway>RUNWAY_SPEED_SHARE*approach;
}

const HIDDEN_STOP_MAX_HEIGHT_M=45;
const FLYING_KMH=70,FLYING_MIN_SECONDS=30;
/** A long gap in which the aircraft hardly moved. It may have stood on the ground, or flown a circuit unseen. */
const STILL_GAP_MAX_KMH=25;
const isStillGap=(points:KmlPoint[],index:number)=>gapSeconds(points,index)>=UNSEEN_STOP_SECONDS&&legSpeed(points,index)!<=STILL_GAP_MAX_KMH;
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
      // Unknown ground cannot rule a landing out. detectGpsFlight() drops the gaps that are not at an airfield.
      return ground===null||altitude!==null&&altitude<=ground.altitude+(ground.measured?HIDDEN_STOP_MAX_HEIGHT_M:EDGE_MAX_HEIGHT_M);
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
  const elevationAt=elevationReference(airfields),movement=flightEnvelope(points,elevationAt);let possible:PossibleLanding[]=[],touches:TouchAndGoEvent[]=[],ignored=0;
  if(points.length<2)return{envelope:movement,takeoffMissing:null,landingMissing:null,touches,possible,ignored};
  const speed=speeds(points),flagged=groundFlags(points,speed,elevationAt),groundAt=groundReference(points,elevationAt,speed,flagged);
  const takeoffMissing=missingEdge(points,movement.takeoffIndex,true,groundAt,speed,flagged),landingMissing=missingEdge(points,movement.landingIndex,false,groundAt,speed,flagged);
  const envelope={...movement,...takeoffMissing?{takeoffUtc:null,offBlockUtc:null}:{},...landingMissing?{landingUtc:null,onBlockUtc:null}:{}};
  const own=[...takeoffMissing?[]:[points[movement.takeoffIndex]],...landingMissing?[]:[points[movement.landingIndex]]];
  // The aircraft was slow there, so it may be an airfield that nobody knows about.
  const doubtful=[...takeoffMissing==="ground-unknown"?[points[0]]:[],...landingMissing==="ground-unknown"?[points.at(-1)!]:[]];
  const time=(index:number)=>Date.parse(points[index].time??""),samePass=(a:number,b:number)=>Math.abs(time(a)-time(b))<=SAME_TOUCHDOWN_SECONDS*1000;
  const firstTouch=takeoffMissing?0:movement.takeoffIndex+1,lastTouch=landingMissing?points.length-1:movement.landingIndex-1;
  for(const event of touchAndGoEvents(points)){
    // Altitude noise while taxiing looks like a small circuit.
    if(event.index<firstTouch||event.index>lastTouch)continue;
    // This close to the take-off or the landing it is that same ground contact, moved by a position error.
    if(!takeoffMissing&&samePass(event.index,movement.takeoffIndex)||!landingMissing&&samePass(event.index,movement.landingIndex))continue;
    const place=points[event.index],ask=(reason:PossibleLandingReason)=>possible.push({index:event.index,time:event.time,reason});
    const level=touchdownLevel(points,event,own,groundAt);
    if(level==="above"){ignored++;continue}
    if([...own,...airfields??[]].some(airfield=>near(airfield,place))){if(level==="hidden")ask("coverage-gap");else if(level==="unknown")ask(airfields?"ground-unknown":"airfields-unchecked");else if(event.signal==="altitude"&&keptItsSpeed(points,event.index))ask("no-slowdown");else touches.push(event)}
    // A stop is stronger evidence than a descent: helicopters and gliders do land away from airfields.
    else if(airfields&&event.signal==="speed")ask("stop-away-from-airfield");
    else if(doubtful.some(edge=>near(edge,place)))ask("ground-unknown");
    else if(airfields)ignored++;
    else ask("airfields-unchecked");
  }
  for(const index of hiddenStops(points,groundAt,flagged)){
    // A pattern next to the gap is that landing, seen from one side. Nobody saw the stop, so it is a question too.
    const beside=(event:{index:number})=>time(event.index)>time(index-1)-60_000&&time(event.index)<time(index)+60_000;
    const counted=touches.some(beside),known=[...own,...airfields??[]].some(airfield=>near(airfield,points[index-1]));
    touches=touches.filter(event=>!beside(event));
    if(airfields&&!known&&(!counted||possible.some(beside)))continue;
    possible=possible.filter(event=>!beside(event));
    possible.push({index:index-1,time:points[index-1].time,reason:airfields||known?"stop-in-gap":"stop-in-gap-unchecked"});
  }
  possible.sort((a,b)=>a.index-b.index);
  return{envelope,takeoffMissing,landingMissing,touches,possible,ignored};
}
