import "server-only";
import { sql } from "@/lib/db";
import { recencyRole } from "@/lib/recency-role";
import { sharedFlightCopy } from "@/lib/shared-flight-copy";

export type EntryInTheWay={
  flightId:number;
  /** What the logbook already has: the copy of another revision, the flight in another role, or a copy of another pilot's record. */
  reason:"revision"|"role"|"source";
  role:string;
  sourceRevision:number;
  state:"draft"|"certified"|"correction";
};
const text=(value:unknown)=>String(value??"").trim();

/**
 * The entry of this pilot that keeps the shared flight from being added, or null when it can be added (or already is).
 * `source` is what openSharedFlight() returned for this pilot; `registration` is the spelling the copy would get.
 */
export async function entryInTheWay(source:Record<string,unknown>,userId:number,registration:string):Promise<EntryInTheWay|null>{
  const copy=sharedFlightCopy(source);if(!copy)return null;
  const linked=Number(source.participant_flight_id)||0,sourceFlightId=Number(source.source_flight_id),revision=Number(source.source_revision);
  const rows=await sql`SELECT own.id,UPPER(TRIM(COALESCE(own.role,''))) role,own.certified_at,COALESCE(own.record_revision,1)::int record_revision,origin.source_flight_id,origin.source_revision
    FROM flights own LEFT JOIN flight_source_provenance origin ON origin.participant_flight_id=own.id AND origin.participant_user_id=own.user_id
    WHERE own.user_id=${userId} AND own.id IN(
      SELECT ${linked}::bigint
      UNION ALL SELECT p.participant_flight_id FROM flight_source_provenance p WHERE p.participant_user_id=${userId} AND p.source_flight_id=${sourceFlightId}
      UNION ALL SELECT f.id FROM flights f WHERE f.user_id=${userId} AND f.date::text=${text(source.date)}
        AND UPPER(TRIM(f.registration))=${registration.toUpperCase()}
        AND COALESCE(f.off_block,'')=${text(source.off_block)} AND (COALESCE(f.off_block,'')<>'' OR COALESCE(f.takeoff,'')=${text(source.takeoff)})
        AND UPPER(TRIM(COALESCE(f.departure,'')))=${text(source.departure).toUpperCase()} AND UPPER(TRIM(COALESCE(f.arrival,'')))=${text(source.arrival).toUpperCase()})
    ORDER BY (own.id=${linked}::bigint) DESC,(origin.source_flight_id IS NOT DISTINCT FROM ${sourceFlightId}::bigint) DESC,(origin.source_revision IS NOT DISTINCT FROM ${revision}::int) DESC,own.id LIMIT 1` as Array<Record<string,unknown>>;
  const row=rows[0];if(!row)return null;
  const flightId=Number(row.id),role=text(row.role),origin=Number(row.source_flight_id)||0,sourceRevision=Number(row.source_revision)||0;
  // Pilots change their own drafts, so the role that the entry has now decides whether it is the FI entry.
  const fits=copy.instructor?recencyRole(role)==="INSTRUCTOR":flightId===linked||role===copy.role;
  const reason=origin===sourceFlightId&&sourceRevision!==revision?"revision":!fits?"role":origin&&origin!==sourceFlightId?"source":null;
  return reason&&{flightId,reason,role,sourceRevision,state:row.certified_at?"certified":Number(row.record_revision)>1?"correction":"draft"};
}
