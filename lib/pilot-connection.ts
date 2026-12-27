import "server-only";
import { sql } from "@/lib/db";

/**
 * Keeps an accepted connection as it is until the transaction ends. Removing the connection waits, so an
 * answer to a request is either complete before the connection ends or finds that it has ended.
 */
export const holdConnection=(userId:number,otherUserId:number)=>sql`SELECT id FROM pilot_connections
  WHERE status='accepted' AND ((requester_user_id=${userId} AND recipient_user_id=${otherUserId}) OR (recipient_user_id=${userId} AND requester_user_id=${otherUserId})) FOR SHARE`;

/** Whether the pilot has the other pilot connected as instructor. Only the pilot can name an instructor, or accept a request that says so. */
export async function isConnectedInstructor(pilotId:number,instructorId:number):Promise<boolean>{
  const rows=await sql`SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND
    ((c.requester_user_id=${pilotId} AND c.recipient_user_id=${instructorId} AND (c.requester_label='instructor' OR c.relationship='recipient_instructor')) OR
     (c.recipient_user_id=${pilotId} AND c.requester_user_id=${instructorId} AND (c.recipient_label='instructor' OR c.relationship='requester_instructor'))) LIMIT 1` as unknown[];
  return rows.length>0;
}

/**
 * Ends every request that is still pending between two pilots, in both directions, while they are not
 * connected. Accepted copies and given signatures are not touched. Statements for the transaction that ends
 * a connection (after it) or accepts a new one (before it).
 */
export function endPendingRequests(userId:number,otherUserId:number){
  const first=Math.min(userId,otherUserId),second=Math.max(userId,otherUserId);
  return[
    sql`WITH ended AS(
        UPDATE flight_participations p SET status='cancelled',cancelled_at=NOW(),responded_at=NOW(),decision_note='Connection removed.'
        WHERE p.status='pending' AND LEAST(p.source_user_id,p.participant_user_id)=${first} AND GREATEST(p.source_user_id,p.participant_user_id)=${second}
          AND NOT EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND LEAST(c.requester_user_id,c.recipient_user_id)=${first} AND GREATEST(c.requester_user_id,c.recipient_user_id)=${second})
        RETURNING p.id,p.participant_user_id
      ) UPDATE user_notifications n SET read_at=COALESCE(n.read_at,NOW()) FROM ended WHERE n.user_id=ended.participant_user_id AND n.href='/connections/shared/'||ended.id`,
    sql`WITH ended AS(
        UPDATE instructor_flight_approvals a SET status='cancelled',decided_at=NOW(),decision_note='Connection removed.'
        WHERE a.status='pending' AND LEAST(a.student_user_id,a.instructor_user_id)=${first} AND GREATEST(a.student_user_id,a.instructor_user_id)=${second}
          AND NOT EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND LEAST(c.requester_user_id,c.recipient_user_id)=${first} AND GREATEST(c.requester_user_id,c.recipient_user_id)=${second})
        RETURNING a.id,a.instructor_user_id
      ) UPDATE user_notifications n SET read_at=COALESCE(n.read_at,NOW()) FROM ended WHERE n.user_id=ended.instructor_user_id AND n.href='/connections/flight/'||ended.id`,
    sql`WITH ended AS(
        UPDATE aircraft_profile_shares s SET status='cancelled',cancelled_at=NOW()
        WHERE s.status='pending' AND LEAST(s.source_user_id,s.recipient_user_id)=${first} AND GREATEST(s.source_user_id,s.recipient_user_id)=${second}
          AND NOT EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND LEAST(c.requester_user_id,c.recipient_user_id)=${first} AND GREATEST(c.requester_user_id,c.recipient_user_id)=${second})
        RETURNING s.id,s.recipient_user_id
      ) UPDATE user_notifications n SET read_at=COALESCE(n.read_at,NOW()) FROM ended WHERE n.user_id=ended.recipient_user_id AND n.href='/connections/aircraft/'||ended.id`,
    // The training record stays with its owner; only the open signature request ends, as when the owner cancels it.
    sql`WITH open_request AS(
        SELECT q.id,q.requested_signer_user_id signer FROM pilot_qualifications q
        WHERE q.record_kind='aircraft_training' AND q.signature_status='pending' AND q.verified_at IS NULL
          AND q.user_id IN (${first},${second}) AND q.requested_signer_user_id IN (${first},${second}) AND q.requested_signer_user_id<>q.user_id
          AND NOT EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND LEAST(c.requester_user_id,c.recipient_user_id)=${first} AND GREATEST(c.requester_user_id,c.recipient_user_id)=${second})
        FOR UPDATE
      ),ended AS(
        UPDATE pilot_qualifications q SET requested_signer_user_id=NULL,signature_status='unsigned',verification_role=NULL,verification_note='',updated_at=NOW()
        FROM open_request WHERE q.id=open_request.id RETURNING q.id,open_request.signer
      ) UPDATE user_notifications n SET read_at=COALESCE(n.read_at,NOW()) FROM ended WHERE n.user_id=ended.signer AND n.href='/connections/aircraft-training/'||ended.id`,
  ];
}
