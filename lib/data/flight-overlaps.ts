import { sql } from "@/lib/db";
import { REGISTRATION_SEPARATORS,registrationKey } from "@/lib/aircraft-registration";
import { overlapDates,overlappingFlights,untimedFlights,type FlightTimes,type OverlapFlight } from "@/lib/flight-overlap";

export type FlightOverlaps={overlapping:OverlapFlight[];untimed:OverlapFlight[]};

/** Other flights of this pilot in the same aircraft that may be the same flight. A hint for the pilot; it never blocks or changes a record. */
export async function getFlightOverlaps(userId:number,flight:FlightTimes&{id?:number|null;registration:unknown}):Promise<FlightOverlaps>{
  const registration=registrationKey(flight.registration),[before,day,after]=overlapDates(flight.date);
  if(!registration||!day)return{overlapping:[],untimed:[]};
  const rows=await sql`SELECT id,date,registration,COALESCE(departure,'') departure,COALESCE(arrival,'') arrival,COALESCE(off_block,'') off_block,COALESCE(takeoff,'') takeoff,COALESCE(landing,'') landing,COALESCE(on_block,'') on_block
    FROM flights WHERE user_id=${userId} AND date IN (${before},${day},${after}) AND translate(UPPER(registration),${REGISTRATION_SEPARATORS},'')=${registration} AND id<>${Number(flight.id)||0}
    ORDER BY date,off_block,takeoff,id` as Array<Record<string,unknown>>;
  const others=rows.map(row=>({id:Number(row.id),date:String(row.date),registration:String(row.registration),departure:String(row.departure),arrival:String(row.arrival),offBlock:String(row.off_block),takeoff:String(row.takeoff),landing:String(row.landing),onBlock:String(row.on_block)}));
  return{overlapping:overlappingFlights(flight,others),untimed:untimedFlights(flight,others)};
}
