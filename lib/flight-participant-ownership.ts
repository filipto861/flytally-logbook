import "server-only";
import { sql } from "@/lib/db";

/**
 * True when this flight came from another pilot's flight (a shared copy, or an approved training flight).
 * Such a record cannot be shared again as PIC. The flight page and the invitation action both ask here, so that
 * the page never offers what the action refuses. For the Trash see hasSourceProvenance().
 */
export async function isParticipantOwnedFlight(userId:number,flightId:number):Promise<boolean>{
  const rows=await sql`SELECT own.id FROM flights own WHERE own.id=${flightId} AND own.user_id=${userId} AND EXISTS(
      SELECT 1 FROM (
        SELECT p.participant_flight_id linked_id,p.source_flight_id,p.source_user_id FROM flight_participations p WHERE p.participant_user_id=${userId}
        UNION ALL
        SELECT NULL,a.flight_id,a.student_user_id FROM instructor_flight_approvals a WHERE a.instructor_user_id=${userId} AND a.status='approved'
      ) link LEFT JOIN flights source ON source.id=link.source_flight_id AND source.user_id=link.source_user_id
      WHERE link.linked_id=own.id OR (link.linked_id IS NULL
        AND source.date::text=own.date::text AND UPPER(TRIM(source.registration))=UPPER(TRIM(own.registration))
        AND COALESCE(source.off_block,'')=COALESCE(own.off_block,'') AND (COALESCE(own.off_block,'')<>'' OR COALESCE(source.takeoff,'')=COALESCE(own.takeoff,''))
        AND UPPER(TRIM(COALESCE(source.departure,'')))=UPPER(TRIM(COALESCE(own.departure,''))) AND UPPER(TRIM(COALESCE(source.arrival,'')))=UPPER(TRIM(COALESCE(own.arrival,'')))
      )
    ) LIMIT 1` as Array<{id:number|string}>;
  return Boolean(rows[0]);
}


/** True for a copy whose origin is recorded. The Trash can archive that origin, so a draft copy can be moved there. */
export async function hasSourceProvenance(userId:number,flightId:number):Promise<boolean>{
  const rows=await sql`SELECT 1 FROM flight_source_provenance WHERE participant_flight_id=${flightId} AND participant_user_id=${userId} LIMIT 1` as unknown[];
  return Boolean(rows[0]);
}
