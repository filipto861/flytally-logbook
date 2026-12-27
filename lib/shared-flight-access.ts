import "server-only";
import { sql } from "@/lib/db";

/**
 * The certified flight behind an invitation, for the pilot it is addressed to. It is available only while
 * the invitation is open (pending or accepted), the two pilots are connected, and the source still is the
 * certified revision that was shared. A certified record cannot change, so this is what the copy will contain.
 * Costs and rates of the source pilot are not part of it. `instructor_connection` says whether the source pilot has
 * this pilot connected as instructor, which a signature needs.
 */
export async function openSharedFlight(participationId:number,userId:number):Promise<Record<string,unknown>|null>{
  if(!Number.isSafeInteger(participationId)||participationId<=0)return null;
  const rows=await sql`SELECT p.id participation_id,p.status,p.participant_role,p.pic_commander_basis,p.source_flight_id,p.source_user_id,p.source_revision,p.source_hash,p.approval_id,own.id participant_flight_id,own.certified_at participant_certified_at,
    source.display_name source_name,participant.display_name participant_name,
    f.date::text date,f.evidence,f.registration,f.aircraft_type,f.aircraft_make,f.aircraft_model,f.aircraft_variant,f.aircraft_class,f.regulatory_category,f.balloon_class,f.balloon_group,f.balloon_operation,f.launch_method,f.launches,
    f.departure,f.arrival,f.off_block,f.takeoff,f.landing,f.on_block,f.role,f.commander,f.instructor,f.verification_name,f.task,f.purpose_code,f.note,
    f.operation_type,f.engine_type,f.operator_name,f.flight_number,f.operation_context,f.starts,f.landings_day,f.landings_night,f.movement_evidence_recorded,
    f.takeoffs_day,f.takeoffs_night,f.approaches_day,f.approaches_night,f.night_minutes,f.ifr_minutes,
    (SELECT NULLIF(TRIM(ac.icao_type),'') FROM aircraft ac WHERE ac.user_id=f.user_id AND UPPER(TRIM(ac.registration))=UPPER(TRIM(f.registration)) ORDER BY ac.id DESC LIMIT 1) icao_type,
    EXISTS(SELECT 1 FROM flight_tracks t WHERE t.flight_id=f.id AND t.user_id=f.user_id) has_track,
    EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND
      ((c.requester_user_id=p.source_user_id AND c.recipient_user_id=p.participant_user_id AND (c.requester_label='instructor' OR c.relationship='recipient_instructor')) OR
       (c.recipient_user_id=p.source_user_id AND c.requester_user_id=p.participant_user_id AND (c.recipient_label='instructor' OR c.relationship='requester_instructor')))) instructor_connection,
    verify.verification_id,verify.verification_status,verify.revocation_reason
    FROM flight_participations p JOIN flights f ON f.id=p.source_flight_id AND f.user_id=p.source_user_id
    JOIN users source ON source.id=p.source_user_id JOIN users participant ON participant.id=p.participant_user_id
    LEFT JOIN flights own ON own.id=p.participant_flight_id AND own.user_id=p.participant_user_id
    LEFT JOIN LATERAL(SELECT v.id verification_id,v.status verification_status,v.revocation_reason FROM flight_verifications v WHERE v.flight_id=f.id AND v.flight_user_id=f.user_id AND v.signer_user_id=p.participant_user_id AND v.record_revision=p.source_revision AND v.flight_hash=p.source_hash AND v.verification_role IN ('INSTRUCTOR','SUPERVISING PIC') ORDER BY v.id DESC LIMIT 1) verify ON TRUE
    WHERE p.id=${participationId} AND p.participant_user_id=${userId} AND p.status IN ('pending','accepted')
      AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=p.source_revision AND f.certification_hash=p.source_hash
      AND EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND ((c.requester_user_id=p.source_user_id AND c.recipient_user_id=p.participant_user_id) OR (c.recipient_user_id=p.source_user_id AND c.requester_user_id=p.participant_user_id)))
    LIMIT 1` as Array<Record<string,unknown>>;
  return rows[0]??null;
}
