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
export type PossibleLandingReason="airfields-unchecked"|"stop-away-from-airfield";
export type LandingDetection={
  /** Touch-and-goes that are counted in the suggested total. */
  touches:TouchAndGoEvent[];
  /** Not counted. The pilot is asked. */
  possible:PossibleLanding[];
  /** Touch-and-go patterns away from every known airfield. */
  ignored:number;
};

type Position={lat:number;lon:number};
const near=(a:Position,b:Position)=>haversineKm({...a,alt:null,time:null},{...b,alt:null,time:null})<=AIRFIELD_RADIUS_KM;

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
    if([...own,...airfields??[]].some(airfield=>near(airfield,place)))touches.push(event);
    // A stop is stronger evidence than a descent: helicopters and gliders do land away from airfields.
    else if(airfields&&event.signal==="speed")possible.push({index:event.index,time:event.time,reason:"stop-away-from-airfield"});
    else if(airfields)ignored++;
    else possible.push({index:event.index,time:event.time,reason:"airfields-unchecked"});
  }
  return{touches,possible,ignored};
}
