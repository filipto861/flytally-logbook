"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";
import { ensureV132Schema } from "@/lib/v132-schema";
import { signVerificationPayload } from "@/lib/verification-signature";
import { notifyUser } from "@/lib/notifications";
import { addApprovedFlightToLogbook } from "./shared-actions";
import { cancelInstructorRequest,upsertInstructorRequest } from "@/lib/training-verification";
import { refreshRecencyAfter } from "@/lib/recency-service";
import { holdConnection } from "@/lib/pilot-connection";

const id=(value:unknown)=>{const parsed=Number(value);return Number.isSafeInteger(parsed)&&parsed>0?parsed:0};
const text=(value:unknown)=>String(value??"").trim();
const refresh=(flightId:number,approvalId?:number)=>{
  revalidatePath(`/flights/${flightId}`);revalidatePath(`/flights/${flightId}/audit`);revalidatePath("/connections");revalidatePath("/print");revalidatePath("/notifications");revalidatePath("/credentials");revalidatePath("/dashboard");
  if(approvalId)revalidatePath(`/connections/flight/${approvalId}`);
};

export async function requestInstructorApproval(flightId:number,form:FormData){
  const {userId}=await requireUser();await ensureDatabaseOptimizations();await ensureV132Schema();
  const enabled=await sql`SELECT enabled FROM feature_switches WHERE key='verified_approvals' LIMIT 1` as Array<{enabled:boolean}>;if(enabled[0]&&!enabled[0].enabled)return;
  const instructorId=id(form.get("instructor_id"));if(!Number.isSafeInteger(flightId)||flightId<=0||!instructorId||instructorId===userId)return;
  await upsertInstructorRequest(userId,flightId,instructorId);refresh(flightId);
}

/** Marks the notifications of a decided approval as read and refreshes the pages that show it. */
async function decided(approvalId:number,userId:number,flightId:number){
  await sql`UPDATE user_notifications SET read_at=COALESCE(read_at,NOW()) WHERE user_id=${userId} AND (href=${`/connections/flight/${approvalId}`} OR href IN (SELECT '/connections/shared/'||p.id FROM flight_participations p WHERE p.approval_id=${approvalId} AND p.participant_user_id=${userId}))`;
  refresh(flightId,approvalId);
}

export async function approveInstructorFlight(approvalId:number,form:FormData){
  if(text(form.get("confirm"))!=="approve")return;
  const session=await requireUser(),{userId}=session;await ensureDatabaseOptimizations();await ensureV132Schema();
  const enabled=await sql`SELECT enabled FROM feature_switches WHERE key='verified_approvals' LIMIT 1` as Array<{enabled:boolean}>;if(enabled[0]&&!enabled[0].enabled)return;
  if(!approvalId)return;
  const note=text(form.get("note")).slice(0,500);
  const [rows,licences,qualifications]=await Promise.all([
    sql`SELECT a.flight_id,a.student_user_id,a.record_revision,a.flight_hash,f.role,u.display_name FROM instructor_flight_approvals a JOIN flights f ON f.id=a.flight_id AND f.user_id=a.student_user_id JOIN users u ON u.id=a.instructor_user_id WHERE a.id=${approvalId} AND a.instructor_user_id=${userId} AND a.status='pending' LIMIT 1` as Promise<Array<Record<string,unknown>>>,
    sql`SELECT licence_type,licence_number,authority,country,validity_mode,valid_until::text,recency_until::text FROM pilot_licences WHERE user_id=${session.userId} AND active=TRUE ORDER BY id`,
    sql`SELECT qualification_type,certificate_reference,validity_mode,valid_until::text,recency_until::text FROM pilot_qualifications WHERE user_id=${session.userId} AND active=TRUE ORDER BY id`,
  ]);
  const row=rows[0];if(!row)return;
  const credentialSnapshot={identity:String(row.display_name),source:"FlyTally account",licences,qualifications},verificationRole=String(row.role).toUpperCase()==="DUAL"?"INSTRUCTOR":"SUPERVISING PIC";
  const payload={flightId:Number(row.flight_id),flightUserId:Number(row.student_user_id),signerUserId:userId,recordRevision:Number(row.record_revision),flightHash:String(row.flight_hash),verificationRole,credentialSnapshot};
  const signature=signVerificationPayload(payload);
  // The signature table holds the present state; the database adds every signature and revocation to its history.
  // Decision and signature are one statement; the locks before it keep the connection and the certified revision as they are to the end.
  const results=await sql.transaction([
    holdConnection(userId,payload.flightUserId),
    sql`SELECT id FROM flights WHERE id=${payload.flightId} AND user_id=${payload.flightUserId} FOR SHARE`,
    sql`WITH decision AS(
      UPDATE instructor_flight_approvals a SET status='approved',decided_at=NOW(),decision_note=${note}
      FROM flights f WHERE a.id=${approvalId} AND a.flight_id=f.id AND a.instructor_user_id=${userId} AND a.status='pending'
        AND a.flight_id=${payload.flightId} AND a.student_user_id=${payload.flightUserId} AND a.record_revision=${payload.recordRevision} AND a.flight_hash=${payload.flightHash}
        AND f.user_id=a.student_user_id AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=a.record_revision AND f.certification_hash=a.flight_hash
        AND EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND
          ((c.requester_user_id=${userId} AND c.recipient_user_id=a.student_user_id AND (c.requester_label='student' OR c.relationship='requester_instructor')) OR
           (c.recipient_user_id=${userId} AND c.requester_user_id=a.student_user_id AND (c.recipient_label='student' OR c.relationship='recipient_instructor'))))
      RETURNING a.flight_id,a.student_user_id,a.record_revision,a.flight_hash
    ),signature AS(INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,credential_snapshot,payload_hash,server_signature,status,signed_at)
      SELECT flight_id,student_user_id,${userId},${verificationRole},record_revision,flight_hash,${JSON.stringify(credentialSnapshot)}::jsonb,flight_hash,${signature},'signed',NOW() FROM decision
      ON CONFLICT(flight_id,record_revision,signer_user_id,verification_role) DO UPDATE SET flight_hash=EXCLUDED.flight_hash,credential_snapshot=EXCLUDED.credential_snapshot,payload_hash=EXCLUDED.payload_hash,server_signature=EXCLUDED.server_signature,status='signed',signed_at=NOW(),revoked_at=NULL,revocation_reason=''
        WHERE flight_verifications.status<>'signed' OR flight_verifications.flight_hash<>EXCLUDED.flight_hash
    ) SELECT flight_id FROM decision`,
    sql`UPDATE flight_participations p SET status='accepted',responded_at=COALESCE(p.responded_at,NOW()),decision_note=${note} WHERE p.approval_id=${approvalId} AND p.participant_user_id=${userId} AND p.status IN ('pending','accepted')
      AND p.source_flight_id=${payload.flightId} AND p.source_revision=${payload.recordRevision}
      AND EXISTS(SELECT 1 FROM flight_verifications v WHERE v.flight_id=${payload.flightId} AND v.signer_user_id=${userId} AND v.record_revision=${payload.recordRevision} AND v.flight_hash=${payload.flightHash} AND v.status='signed')`,
  ]);
  if(!(results[2] as unknown[]).length)return;
  await decided(approvalId,userId,payload.flightId);
  await notifyUser(payload.flightUserId,{kind:"approval_approved",title:"Flight approved",body:note,href:`/flights/${payload.flightId}`,dedupeKey:`approval-decision:${approvalId}:approved`});
  await notifyUser(payload.flightUserId,{kind:"signature_completed",title:"Flight approved and signed",body:`${String(row.display_name)} signed revision ${payload.recordRevision}.`,href:`/flights/${payload.flightId}`,dedupeKey:`approval-signed:${approvalId}`});
  await refreshRecencyAfter("signature",payload.flightUserId);
}

export async function approveAndAddInstructorFlight(approvalId:number,form:FormData){form.set("confirm","approve");await approveInstructorFlight(approvalId,form);return addApprovedFlightToLogbook(approvalId);}

export async function revokeFlightVerification(form:FormData){const session=await requireUser(),verificationId=id(form.get("verification_id")),reason=text(form.get("reason")).slice(0,500);if(!verificationId||reason.length<5)return;const rows=await sql`UPDATE flight_verifications SET status='revoked',revoked_at=NOW(),revocation_reason=${reason} WHERE id=${verificationId} AND signer_user_id=${session.userId} AND status='signed' RETURNING flight_id,flight_user_id` as Array<{flight_id:number|string;flight_user_id:number|string}>;if(rows[0]){await notifyUser(Number(rows[0].flight_user_id),{kind:"signature_revoked",title:"Flight approval revoked",body:reason,href:`/flights/${rows[0].flight_id}/audit`,dedupeKey:`verification-revoked:${verificationId}`});await refreshRecencyAfter("revocation",Number(rows[0].flight_user_id));refresh(Number(rows[0].flight_id))}}
export async function declineInstructorFlight(approvalId:number,form:FormData){
  const {userId}=await requireUser();await ensureDatabaseOptimizations();await ensureV132Schema();
  if(!approvalId)return;
  const note=text(form.get("note")).slice(0,500);
  const rows=await sql`WITH declined AS(
      UPDATE instructor_flight_approvals a SET status='declined',decided_at=NOW(),decision_note=${note}
      FROM flights f WHERE a.id=${approvalId} AND a.flight_id=f.id AND a.instructor_user_id=${userId} AND a.status='pending'
        AND f.user_id=a.student_user_id AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=a.record_revision AND f.certification_hash=a.flight_hash
        AND EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND
          ((c.requester_user_id=${userId} AND c.recipient_user_id=a.student_user_id AND (c.requester_label='student' OR c.relationship='requester_instructor')) OR
           (c.recipient_user_id=${userId} AND c.requester_user_id=a.student_user_id AND (c.recipient_label='student' OR c.relationship='recipient_instructor'))))
      RETURNING a.id,a.flight_id,a.student_user_id,a.record_revision
    ),request AS(
      UPDATE flight_participations p SET status='declined',responded_at=NOW(),decision_note=${note} FROM declined
      WHERE p.approval_id=declined.id AND p.participant_user_id=${userId} AND p.source_flight_id=declined.flight_id AND p.source_revision=declined.record_revision AND p.status='pending'
    ) SELECT flight_id,student_user_id FROM declined` as Array<{flight_id:number|string;student_user_id:number|string}>;
  const row=rows[0];if(!row)return;
  await decided(approvalId,userId,Number(row.flight_id));
  await notifyUser(Number(row.student_user_id),{kind:"approval_declined",title:"Flight approval declined",body:note,href:`/flights/${row.flight_id}`,dedupeKey:`approval-decision:${approvalId}:declined`});
}
export async function cancelInstructorApproval(flightId:number,form:FormData){
  const{userId}=await requireUser();await ensureV132Schema();const approvalId=id(form.get("approval_id")),participationId=id(form.get("participation_id"));
  if(participationId){await cancelInstructorRequest(userId,flightId,participationId);refresh(flightId);return}
  if(!approvalId)return;
  const p=await sql`SELECT id FROM flight_participations WHERE approval_id=${approvalId} AND source_flight_id=${flightId} AND source_user_id=${userId} AND status='pending' LIMIT 1` as Array<{id:number|string}>;
  if(p[0])await cancelInstructorRequest(userId,flightId,Number(p[0].id));else await sql`UPDATE instructor_flight_approvals SET status='cancelled',decided_at=NOW(),decision_note='Cancelled by pilot.' WHERE id=${approvalId} AND flight_id=${flightId} AND student_user_id=${userId} AND status='pending'`;
  refresh(flightId,approvalId);
}
