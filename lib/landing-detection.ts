import { flightEnvelope,haversineKm,touchAndGoEvents,type KmlPoint,type TouchAndGoEvent } from "./track-processing.ts";

// Decides which landing-like patterns of a track are offered to the pilot as landings. The pattern
// search in track-processing.ts looks at one track only. A descent and a climb look the same over a
// runway and over a practice area, so a touch-and-go also needs an airfield.

/** Where an aircraft can land. The server looks these up, because the catalogue is not in the browser. */
export type Airfield={lat:number;lon:number;elevationM:number|null};
/** Real touch-and-goes lie within this distance of the airfield's reference point. */
export const AIRFIELD_RADIUS_KM=2.5;

export type PossibleLanding={index:number;time:string|null;reason:PossibleLandingReason};
/** Why FlyTally asks instead of counting. */
export type PossibleLandingReason="airfields-unchecked"|"stop-away-from-airfield"|"coverage-gap";
export type LandingDetection={
  /** Touch-and-goes that are counted in the suggested total. */
  touches:TouchAndGoEvent[];
  /** Not counted. The pilot is asked. */
  possible:PossibleLanding[];
  /** Touch-and-go patterns away from every known airfield, or too high above one. */
  ignored:number;
};

type Position={lat:number;lon:number};
const near=(a:Position,b:Position)=>haversineKm({...a,alt:null,time:null},{...b,alt:null,time:null})<=AIRFIELD_RADIUS_KM;

/** Seconds between a point and the one before it, 0 when unknown. */
function gapSeconds(points:KmlPoint[],index:number){
  const from=points[index-1]?.time,to=points[index]?.time,value=from&&to?(Date.parse(to)-Date.parse(from))/1000:0;
  return value>0?value:0;
}

/** A real touchdown is not higher than this above the ground, allowing for altitude steps and sparse samples. */
const TOUCHDOWN_MAX_HEIGHT_M=30;
const GROUND_SPEED_KMH=60;
/** The altitude at which this log shows the aircraft on the ground near a place, in the log's own reference. null when it was never seen there. */
function groundAltitudeNear(points:KmlPoint[],place:Position,own:KmlPoint[]){
  const altitudes:number[]=[];
  for(let index=1;index<points.length;index++){
    const point=points[index],duration=gapSeconds(points,index);
    if(duration>0&&point.alt&&haversineKm(points[index-1],point)/duration*3600<GROUND_SPEED_KMH&&near(point,place))altitudes.push(point.alt);
  }
  if(altitudes.length)return altitudes.sort((a,b)=>a-b)[Math.floor(altitudes.length/2)];
  const edges=[...own,points[0],points[points.length-1]].filter(point=>point.alt&&near(point,place)).map(point=>point.alt!);
  return edges.length?Math.min(...edges):null;
}
const STEEP_VERTICAL_SPEED_MPS=5;
/**
 * Does a touch-and-go pattern reach the level where this log shows the ground? A log that never shows
 * it cannot rule the touchdown out. "hidden" means that the aircraft was not seen that low, but the
 * coverage gap next to its lowest point is long enough for the rest of the descent and the climb.
 */
function touchdownLevel(points:KmlPoint[],event:TouchAndGoEvent,own:KmlPoint[]):"ground"|"hidden"|"above"{
  const altitude=points[event.index].alt;if(event.signal==="speed"||!altitude)return"ground";
  const ground=groundAltitudeNear(points,points[event.index],own);
  if(ground===null||altitude<=ground+TOUCHDOWN_MAX_HEIGHT_M)return"ground";
  const room=(index:number)=>{
    const a=points[index-1],b=points[index];
    return Boolean(a?.alt&&b?.alt)&&gapSeconds(points,index)>=(a.alt!-ground+b.alt!-ground)/STEEP_VERTICAL_SPEED_MPS;
  };
  return room(event.index)||room(event.index+1)?"hidden":"above";
}

/** Positions for which the airfields must be known before detectLandings() can decide. */
export function airfieldLookupPoints(points:KmlPoint[]):Position[]{
  return touchAndGoEvents(points).map(({index})=>({lat:points[index].lat,lon:points[index].lon}));
}

/**
 * The flight's own take-off and landing places are airfields too, because small strips are often
 * missing from the catalogue. `airfields` is null while they are not known: nothing that depends on
 * them is counted then.
 */
export function detectLandings(points:KmlPoint[],airfields:Airfield[]|null):LandingDetection{
  const envelope=flightEnvelope(points),own=points.length?[points[envelope.takeoffIndex],points[envelope.landingIndex]]:[];
  const touches:TouchAndGoEvent[]=[],possible:PossibleLanding[]=[];let ignored=0;
  for(const event of touchAndGoEvents(points)){
    const place=points[event.index];
    const ask=(reason:PossibleLandingReason)=>possible.push({index:event.index,time:event.time,reason});
    const level=touchdownLevel(points,event,own);
    if(level==="above"){ignored++;continue}
    if([...own,...airfields??[]].some(airfield=>near(airfield,place))){if(level==="hidden")ask("coverage-gap");else touches.push(event)}
    // A stop is stronger evidence than a descent: helicopters and gliders do land away from airfields.
    else if(airfields&&event.signal==="speed")ask("stop-away-from-airfield");
    else if(airfields)ignored++;
    else ask("airfields-unchecked");
  }
  return{touches,possible,ignored};
}
