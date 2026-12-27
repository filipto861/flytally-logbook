import "server-only";
import { catalogAirfieldsNear,airportCatalogSize } from "@/lib/airport-catalog";
import { parseAirportElevationFt } from "@/lib/airport-elevation";
import { sql } from "@/lib/db";
import { AIRFIELD_RADIUS_KM,airfieldLookupPoints,detectGpsFlight,type Airfield,type GpsFlight } from "@/lib/gps-flight-detection";
import { haversineKm,type KmlPoint } from "@/lib/track-processing";

type Position={lat:number;lon:number};
/** Far more than the edges, touch-and-goes and gaps of one flight. */
const MAX_LOOKUP_POINTS=500;
const usable=(point:Position)=>Number.isFinite(point?.lat)&&Number.isFinite(point?.lon)&&Math.abs(point.lat)<=90&&Math.abs(point.lon)<=180;
const metres=(feet:number|null)=>feet===null?null:feet*0.3048;

/**
 * Airfields near the given places of each flight: the catalogue and the airports this pilot added.
 * null means unknown, never "none": the catalogue is missing or the request cannot be answered in full.
 */
export async function airfieldsForFlights(userId:number,flights:Position[][]):Promise<Array<Airfield[]|null>>{
  if(!airportCatalogSize())return flights.map(()=>null);
  const rows=await sql`SELECT latitude_deg,longitude_deg,elevation_ft FROM airports WHERE user_id=${userId} AND active=1 AND COALESCE(closed,0)=0 AND LOWER(COALESCE(source,'')) NOT LIKE 'ourairports%' AND latitude_deg IS NOT NULL AND longitude_deg IS NOT NULL` as Array<{latitude_deg:unknown;longitude_deg:unknown;elevation_ft:unknown}>;
  const added=rows.map(row=>({lat:Number(row.latitude_deg),lon:Number(row.longitude_deg),elevationM:metres(parseAirportElevationFt(row.elevation_ft))})).filter(usable);
  return flights.map(points=>{
    if(!Array.isArray(points)||points.length>MAX_LOOKUP_POINTS||!points.every(usable))return null;
    const near=added.filter(airfield=>points.some(point=>haversineKm({...point,alt:null,time:null},{...airfield,alt:null,time:null})<=AIRFIELD_RADIUS_KM));
    return[...near,...catalogAirfieldsNear(points,AIRFIELD_RADIUS_KM).map(airport=>({lat:airport.lat,lon:airport.lon,elevationM:metres(airport.elevationFt)}))];
  });
}

/** The same decision as in the import review, for a track the server already has. */
export async function detectTrackFlight(userId:number,points:KmlPoint[]):Promise<GpsFlight>{
  const[airfields]=await airfieldsForFlights(userId,[airfieldLookupPoints(points)]);
  return detectGpsFlight(points,airfields);
}
