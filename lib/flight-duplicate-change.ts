import "server-only";
import { sql } from "@/lib/db";
import { canonicalAirportIdent } from "@/lib/airport-catalog";
import type { FlightIdentity } from "@/lib/flight-dedup";

export const DUPLICATE_FLIGHT="This flight already exists. The change was not saved.";
/** Also the answer to a save that is sent again after its first answer was lost, so it says what to check. */
export const ALREADY_SAVED_FLIGHT="This flight is already in your logbook, so it was not added again. If you were not sure whether an earlier save worked, it did. Open the saved flight to check it.";
export const ALREADY_SAVED_IMPORT="A flight from this import is already in your logbook, so nothing was added again. If you were not sure whether an earlier save worked, it did. Open the saved flight to check it.";
type IdentityChange={date?:string;registration?:string;offBlock?:string;takeoff?:string;departure?:string;arrival?:string};

/**
 * True when the change would give this flight the identity of another one (lib/flight-dedup.ts). Values
 * that are left out stay as stored. A flight that already shares its identity may still be edited, so
 * old duplicates can be corrected.
 */
export async function becomesDuplicateFlight(userId:number,flightId:number,change:IdentityChange):Promise<boolean>{
  const rows=await sql`WITH own AS(
      SELECT id,date::text date,UPPER(TRIM(registration)) registration,COALESCE(off_block,'') off_block,COALESCE(takeoff,'') takeoff,UPPER(TRIM(COALESCE(departure,''))) departure,UPPER(TRIM(COALESCE(arrival,''))) arrival
      FROM flights WHERE id=${flightId} AND user_id=${userId}
    ),next AS(
      SELECT id,COALESCE(${change.date??null}::text,date) date,COALESCE(${change.registration??null}::text,registration) registration,COALESCE(${change.offBlock??null}::text,off_block) off_block,
        COALESCE(${change.takeoff??null}::text,takeoff) takeoff,COALESCE(${change.departure??null}::text,departure) departure,COALESCE(${change.arrival??null}::text,arrival) arrival FROM own
    ) SELECT 1 FROM next JOIN own ON own.id=next.id JOIN flights other ON other.user_id=${userId} AND other.id<>next.id
      AND other.date::text=next.date AND UPPER(TRIM(other.registration))=next.registration AND COALESCE(other.off_block,'')=next.off_block AND (next.off_block<>'' OR COALESCE(other.takeoff,'')=next.takeoff)
      AND UPPER(TRIM(COALESCE(other.departure,'')))=next.departure AND UPPER(TRIM(COALESCE(other.arrival,'')))=next.arrival
    WHERE (own.date,own.registration,own.off_block,CASE WHEN own.off_block='' THEN own.takeoff ELSE '' END,own.departure,own.arrival)
      IS DISTINCT FROM (next.date,next.registration,next.off_block,CASE WHEN next.off_block='' THEN next.takeoff ELSE '' END,next.departure,next.arrival) LIMIT 1` as Array<unknown>;
  return Boolean(rows[0]);
}

/** The flight that already has this identity (lib/flight-dedup.ts), if there is one. */
export async function existingFlightId(userId:number,flight:FlightIdentity):Promise<number|undefined>{
  const rows=await sql`SELECT id FROM flights WHERE user_id=${userId} AND date::text=${String(flight.date)} AND UPPER(TRIM(registration))=${String(flight.registration)} AND COALESCE(off_block,'')=${String(flight.offBlock)} AND (COALESCE(off_block,'')<>'' OR COALESCE(takeoff,'')=${String(flight.takeoff)})
    AND UPPER(TRIM(COALESCE(departure,'')))=${canonicalAirportIdent(String(flight.departure))} AND UPPER(TRIM(COALESCE(arrival,'')))=${canonicalAirportIdent(String(flight.arrival))} ORDER BY id LIMIT 1` as Array<{id:number|string}>;
  return rows[0]?Number(rows[0].id):undefined;
}
