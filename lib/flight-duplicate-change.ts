import "server-only";
import { sql } from "@/lib/db";

export const DUPLICATE_FLIGHT="This flight already exists. The change was not saved.";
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
