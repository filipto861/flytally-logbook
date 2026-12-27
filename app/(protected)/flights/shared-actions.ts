"use server";
import { redirect } from "next/navigation";import { revalidatePath } from "next/cache";import { isParticipantOwnedFlight } from "@/lib/flight-participant-ownership";import { requireUser } from "@/lib/auth/require-user";import { sql } from "@/lib/db";import { ensureRuntimeSchema } from "@/lib/runtime-schema";import { flightFingerprint } from "@/lib/flight-dedup";import { canInviteAsPic,coPilotPossible,normalizeCrewRole,validCrewCombination,type PicCommanderBasis } from "@/lib/crew";import { notifyUser } from "@/lib/notifications";import { signVerificationPayload } from "@/lib/verification-signature";import { refreshRecencyAfter } from "@/lib/recency-service";import { openSharedFlight } from "@/lib/shared-flight-access";import { sharedFlightCopy } from "@/lib/shared-flight-copy";import { entryInTheWay } from "@/lib/shared-flight-entry";import { holdConnection,isConnectedInstructor } from "@/lib/pilot-connection";import { findListedAircraft,lockAircraftAdds } from "@/lib/aircraft-list";import { REGISTRATION_SEPARATORS,registrationKey,storedRegistration } from "@/lib/aircraft-registration";import { resolvedPrice } from "@/lib/aircraft-rate";import { parseOptionalBilling } from "@/lib/billing";
const id=(value:unknown)=>{const parsed=Number(value);return Number.isSafeInteger(parsed)&&parsed>0?parsed:0};const text=(value:unknown)=>String(value??"").trim();const refresh=(sourceFlightId:number)=>{revalidatePath(`/flights/${sourceFlightId}`);revalidatePath(`/flights/${sourceFlightId}/audit`);revalidatePath("/connections");revalidatePath("/notifications");revalidatePath("/flights");revalidatePath("/dashboard");revalidatePath("/print")};const markRequestRead=(userId:number,participationId:number)=>sql`UPDATE user_notifications SET read_at=COALESCE(read_at,NOW()) WHERE user_id=${userId} AND href=${`/connections/shared/${participationId}`}`;
/** Locks the source flight before the request, in the order in which a correction and a removal take them. */
const holdRequest=(participationId:number,userId:number)=>[
 sql`SELECT f.id FROM flights f JOIN flight_participations p ON p.source_flight_id=f.id AND p.source_user_id=f.user_id WHERE p.id=${participationId} AND p.participant_user_id=${userId} FOR SHARE OF f`,
 sql`SELECT id FROM flight_participations WHERE id=${participationId} AND participant_user_id=${userId} FOR UPDATE`,
];
async function materializeParticipation(participationId:number,userId:number){
 const source=await openSharedFlight(participationId,userId);if(!source)return 0;
 const copy=sharedFlightCopy(source);
 if(!copy)return Number(source.participant_flight_id)||0;
 const{participantRole,role,picCommanderBasis,commander}=copy,sourceUserId=Number(source.source_user_id);
 // An aircraft this pilot already lists keeps its own spelling, billing setting and rate. The source pilot's costs are never copied.
 const own=await findListedAircraft(userId,source.registration),row:Record<string,unknown>={...source,registration:own?storedRegistration(own.registration):text(source.registration)};
 // An entry in another role or from another revision is never changed or doubled; the review page explains it.
 if(await entryInTheWay(source,userId,text(row.registration)))return 0;
 if(source.participant_flight_id)return Number(source.participant_flight_id);
 const billingBasis=parseOptionalBilling(own?.billing_basis).value,ownRate=billingBasis?await resolvedPrice(userId,text(row.registration),text(row.date)):null,rate=ownRate&&Number(ownRate.price_per_hour)>0?ownRate:{price_per_hour:null,currency_code:null,currency_minor_units:null,rate_decimal:null};
 const fingerprint=flightFingerprint(userId,{date:text(row.date),registration:text(row.registration),offBlock:text(row.off_block),takeoff:text(row.takeoff),departure:text(row.departure),arrival:text(row.arrival)});
 // The locks come first, so the last statement sees everything that finished before it: the connection, the source, the request.
 const results=await sql.transaction([
 holdConnection(userId,sourceUserId),
 lockAircraftAdds(userId),
 sql`SELECT pg_advisory_xact_lock(hashtextextended(${fingerprint},0))`,
 ...holdRequest(participationId,userId),
 sql`WITH current_source AS MATERIALIZED(
   SELECT 1 ok FROM flights sf JOIN flight_participations request ON request.source_flight_id=sf.id AND request.source_user_id=sf.user_id
   WHERE request.id=${participationId} AND request.participant_user_id=${userId} AND request.status IN ('pending','accepted') AND request.participant_flight_id IS NULL
     AND request.participant_role=${participantRole} AND request.source_revision=${Number(row.source_revision)} AND request.source_hash=${text(row.source_hash)}
     AND sf.id=${Number(row.source_flight_id)} AND sf.user_id=${sourceUserId}
     AND sf.certified_at IS NOT NULL
     AND COALESCE(sf.record_revision,1)=${Number(row.source_revision)}
     AND sf.certification_hash=${text(row.source_hash)}
     AND NOT EXISTS(SELECT 1 FROM flight_source_provenance other WHERE other.participant_user_id=${userId} AND other.source_flight_id=sf.id AND other.source_revision<>request.source_revision)
     AND EXISTS(
       SELECT 1 FROM pilot_connections pc WHERE pc.status='accepted'
       AND ((pc.requester_user_id=${sourceUserId} AND pc.recipient_user_id=${userId})
         OR (pc.recipient_user_id=${sourceUserId} AND pc.requester_user_id=${userId}))
     )
     AND (${picCommanderBasis!=="CERTIFIED_SOURCE_COMMANDER"} OR (
       UPPER(TRIM(COALESCE(sf.role,'')))='SAFETY PILOT'
       AND EXISTS(
         SELECT 1 FROM flight_connected_crew linked
         WHERE linked.source_flight_id=sf.id AND linked.source_user_id=sf.user_id
           AND linked.connected_user_id=${userId} AND linked.intended_role='PIC'
       )
     ))
     AND (${picCommanderBasis!=="RECIPIENT_ACCOUNT"} OR NOT EXISTS(
       SELECT 1 FROM flight_participations lineage
       WHERE lineage.participant_user_id=sf.user_id AND lineage.participant_flight_id=sf.id AND lineage.status='accepted'
     ))
 ),
 aircraft_profile AS(
   INSERT INTO aircraft(user_id,registration,aircraft_type,aircraft_make,aircraft_model,aircraft_variant,icao_type,aircraft_class,regulatory_category,balloon_class,balloon_group,evidence,default_role,billing_basis,active,note,created_at,updated_at)
   SELECT ${userId},${text(row.registration)},${text(row.aircraft_type)},${text(row.aircraft_make)},${text(row.aircraft_model)},${text(row.aircraft_variant)},${text(row.icao_type)},${text(row.aircraft_class)},${text(row.regulatory_category)},${text(row.balloon_class)},${text(row.balloon_group)},${text(row.evidence)},${role},'',1,'Added from a shared certified flight',NOW(),NOW()
   FROM current_source
   WHERE NOT EXISTS(SELECT 1 FROM aircraft WHERE user_id=${userId} AND translate(UPPER(registration),${REGISTRATION_SEPARATORS},'')=${registrationKey(row.registration)})
   ON CONFLICT(user_id,registration) DO NOTHING RETURNING id
 ),
 existing AS MATERIALIZED(
   SELECT id,UPPER(TRIM(COALESCE(role,''))) role FROM flights
   WHERE user_id=${userId} AND date::text=${text(row.date)}
     AND UPPER(TRIM(registration))=${text(row.registration).toUpperCase()}
     AND COALESCE(off_block,'')=${text(row.off_block)}
     AND (COALESCE(off_block,'')<>'' OR COALESCE(takeoff,'')=${text(row.takeoff)})
     AND UPPER(TRIM(COALESCE(departure,'')))=${text(row.departure).toUpperCase()}
     AND UPPER(TRIM(COALESCE(arrival,'')))=${text(row.arrival).toUpperCase()}
   ORDER BY id LIMIT 1
 ),
 inserted AS(
   INSERT INTO flights(user_id,date,evidence,registration,aircraft_type,aircraft_class,regulatory_category,balloon_class,balloon_group,balloon_operation,launch_method,launches,aircraft_make,aircraft_model,aircraft_variant,departure,arrival,off_block,takeoff,landing,on_block,starts,commander,instructor,role,task,purpose_code,price_per_hour,price_currency_code,price_currency_minor_units,price_per_hour_decimal,billing_basis,note,operation_type,engine_type,operator_name,flight_number,operation_context,landings_day,landings_night,movement_evidence_recorded,takeoffs_day,takeoffs_night,approaches_day,approaches_night,night_minutes,ifr_minutes,pic_minutes,copilot_minutes,dual_minutes,instructor_minutes,verification_name,verification_reference)
   SELECT ${userId},${text(row.date)},${text(row.evidence)},${text(row.registration)},${text(row.aircraft_type)},${text(row.aircraft_class)},${text(row.regulatory_category)},${text(row.balloon_class)},${text(row.balloon_group)},${text(row.balloon_operation)},${text(row.launch_method)},${Number(row.launches)||0},${text(row.aircraft_make)},${text(row.aircraft_model)},${text(row.aircraft_variant)},${text(row.departure)},${text(row.arrival)},${text(row.off_block)},${text(row.takeoff)},${text(row.landing)},${text(row.on_block)},${Number(row.starts)||0},${commander},'',${role},${text(row.task)},${text(row.purpose_code)},${rate.price_per_hour},${rate.currency_code},${rate.currency_minor_units},${rate.rate_decimal},${billingBasis},${copy.note},${text(row.operation_type)||"SP"},${text(row.engine_type)||"SE"},${text(row.operator_name)},${text(row.flight_number)},${text(row.operation_context)},${Number(row.landings_day)||0},${Number(row.landings_night)||0},${copy.movement_evidence_recorded},${copy.takeoffs_day},${copy.takeoffs_night},${copy.approaches_day},${copy.approaches_night},${Number(row.night_minutes)||0},${Number(row.ifr_minutes)||0},${copy.pic_minutes},${copy.copilot_minutes},0,${copy.instructor_minutes},'',''
   FROM current_source WHERE NOT EXISTS(SELECT 1 FROM existing) RETURNING id
 ),
 copied_tracks AS(
   INSERT INTO flight_tracks(user_id,flight_id,file_name,imported_at,point_count,distance_km,start_utc,end_utc,min_alt_m,max_alt_m,coordinates_json,overview_coordinates_json,overview_version)
   SELECT ${userId},inserted.id,${`Flight track ${text(row.date)} ${text(row.registration)}`}||CASE WHEN COUNT(*) OVER()>1 THEN ' ('||ROW_NUMBER() OVER(ORDER BY source_track.id)||')' ELSE '' END,NOW(),source_track.point_count,source_track.distance_km,source_track.start_utc,source_track.end_utc,source_track.min_alt_m,source_track.max_alt_m,source_track.coordinates_json,source_track.overview_coordinates_json,source_track.overview_version
   FROM inserted JOIN flight_tracks source_track ON source_track.flight_id=${Number(row.source_flight_id)} AND source_track.user_id=${Number(row.source_user_id)} RETURNING id
 ),
 chosen AS(
   SELECT id FROM existing WHERE role=${role} OR (${participantRole==="INSTRUCTOR"} AND role='INSTRUCTOR')
   UNION ALL SELECT id FROM inserted LIMIT 1
 ),
 provenance AS(
   INSERT INTO flight_source_provenance(
     participant_flight_id,participant_user_id,source_flight_id,source_user_id,source_revision,source_hash,
     participant_role,pic_commander_basis,accepted_at
   )
   SELECT chosen.id,${userId},${Number(row.source_flight_id)},${sourceUserId},${Number(row.source_revision)},${text(row.source_hash)},
     ${participantRole},${row.pic_commander_basis===null?null:text(row.pic_commander_basis)},
     COALESCE((SELECT responded_at FROM flight_participations WHERE id=${participationId}),NOW())
   FROM chosen,current_source
   ON CONFLICT(participant_flight_id,participant_user_id) DO UPDATE
     SET updated_at=NOW()
     WHERE flight_source_provenance.source_flight_id=EXCLUDED.source_flight_id
       AND flight_source_provenance.source_user_id=EXCLUDED.source_user_id
       AND flight_source_provenance.source_revision=EXCLUDED.source_revision
       AND flight_source_provenance.source_hash=EXCLUDED.source_hash
   RETURNING participant_flight_id
 ),
 linked AS(
   UPDATE flight_participations p SET status='accepted',responded_at=COALESCE(p.responded_at,NOW()),participant_flight_id=provenance.participant_flight_id
   FROM provenance,current_source
   WHERE p.id=${participationId} AND p.participant_user_id=${userId} AND p.status IN ('pending','accepted')
   RETURNING p.participant_flight_id
 )
 SELECT participant_flight_id FROM linked`,
 ]);
 const added=Number((results.at(-1) as Array<{participant_flight_id:number|string}>)[0]?.participant_flight_id)||0;
 // The same request answered twice at once: the second answer gets the copy that the first one made.
 return added||Number((await openSharedFlight(participationId,userId))?.participant_flight_id)||0;
}
/** Where a pilot goes when no copy was created: back to the review while the request is open, otherwise to Connections. */
async function backToRequest(participationId:number,userId:number):Promise<never>{
 const source=await openSharedFlight(participationId,userId);
 if(source){
  const own=await findListedAircraft(userId,source.registration),explained=await entryInTheWay(source,userId,own?storedRegistration(own.registration):text(source.registration));
  redirect(`/connections/shared/${participationId}${explained?"":`?error=${sharedFlightCopy(source)?"duplicate":"role"}`}`);
 }
 return requestUnavailable(userId,participationId);
}
/** The request is no longer open. A signature this pilot already gave for it stands, and the message says so. */
async function requestUnavailable(userId:number,participationId:number,approvalId=0):Promise<never>{
 const rows=await sql`SELECT EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND ((c.requester_user_id=${userId} AND c.recipient_user_id=v.flight_user_id) OR (c.recipient_user_id=${userId} AND c.requester_user_id=v.flight_user_id))) connected
  FROM flight_verifications v WHERE v.signer_user_id=${userId} AND v.status='signed' AND (
   EXISTS(SELECT 1 FROM flight_participations p WHERE p.id=${participationId} AND p.participant_user_id=${userId} AND p.participant_role='INSTRUCTOR' AND p.source_flight_id=v.flight_id AND p.source_user_id=v.flight_user_id AND p.source_revision=v.record_revision AND p.source_hash=v.flight_hash)
   OR EXISTS(SELECT 1 FROM instructor_flight_approvals a WHERE a.id=${approvalId} AND a.instructor_user_id=${userId} AND a.flight_id=v.flight_id AND a.student_user_id=v.flight_user_id AND a.record_revision=v.record_revision AND a.flight_hash=v.flight_hash)
  ) LIMIT 1` as Array<{connected:boolean}>;
 redirect(rows[0]?`/connections?signed=${rows[0].connected?"changed":"disconnected"}`:"/connections?unavailable=1");
}

async function insertPicParticipation(sourceFlightId:number,userId:number,participantId:number,basis:PicCommanderBasis){
 const lockKey=`pic-invite:${sourceFlightId}`;
 const results=await sql.transaction([
  sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey},0))`,
  sql`INSERT INTO flight_participations(source_flight_id,source_user_id,participant_user_id,participant_role,pic_commander_basis,source_revision,source_hash,status,decision_note)
    SELECT f.id,f.user_id,${participantId},'PIC',${basis},COALESCE(f.record_revision,1),f.certification_hash,'pending',''
    FROM flights f
    WHERE f.id=${sourceFlightId} AND f.user_id=${userId}
      AND f.certified_at IS NOT NULL AND COALESCE(f.certification_hash,'')<>''
      AND ${participantId}<>${userId}
      AND EXISTS(
        SELECT 1 FROM pilot_connections pc WHERE pc.status='accepted'
        AND ((pc.requester_user_id=${userId} AND pc.recipient_user_id=${participantId})
          OR (pc.recipient_user_id=${userId} AND pc.requester_user_id=${participantId}))
        FOR SHARE
      )
      AND (${basis!=="CERTIFIED_SOURCE_COMMANDER"} OR (
        UPPER(TRIM(COALESCE(f.role,'')))='SAFETY PILOT'
        AND EXISTS(
          SELECT 1 FROM flight_connected_crew linked
          WHERE linked.source_flight_id=f.id AND linked.source_user_id=f.user_id
            AND linked.connected_user_id=${participantId} AND linked.intended_role='PIC'
        )
      ))
      AND NOT EXISTS(
        SELECT 1 FROM flight_participations active_pic
        WHERE active_pic.source_flight_id=f.id AND active_pic.source_user_id=f.user_id
          AND active_pic.source_revision=COALESCE(f.record_revision,1)
          AND active_pic.participant_role='PIC' AND active_pic.status IN ('pending','accepted')
          AND active_pic.participant_user_id<>${participantId}
      )
    ON CONFLICT(source_flight_id,source_revision,participant_user_id) DO UPDATE
      SET participant_role='PIC',
          pic_commander_basis=CASE
            WHEN flight_participations.participant_role='PIC' THEN flight_participations.pic_commander_basis
            ELSE EXCLUDED.pic_commander_basis
          END,
          source_hash=EXCLUDED.source_hash,status='pending',created_at=NOW(),responded_at=NULL,cancelled_at=NULL,superseded_at=NULL,decision_note=''
      WHERE flight_participations.status IN ('pending','declined','cancelled')
    RETURNING id,participant_user_id`
 ]);
 return (results[1] as Array<{id:number|string;participant_user_id:number|string}>)[0]??null;
}

export async function inviteConnectedPic(sourceFlightId:number){
 const{userId}=await requireUser();await ensureRuntimeSchema();
 if(!Number.isSafeInteger(sourceFlightId)||sourceFlightId<=0)return;
 const enabled=await sql`SELECT enabled FROM feature_switches WHERE key='crew_sharing' LIMIT 1` as Array<{enabled:boolean}>;if(enabled[0]&&!enabled[0].enabled)return;
 const target=await sql`SELECT c.connected_user_id
   FROM flights f
   JOIN flight_connected_crew c ON c.source_flight_id=f.id AND c.source_user_id=f.user_id AND c.intended_role='PIC'
   WHERE f.id=${sourceFlightId} AND f.user_id=${userId}
     AND UPPER(TRIM(COALESCE(f.role,'')))='SAFETY PILOT'
     AND f.certified_at IS NOT NULL AND COALESCE(f.certification_hash,'')<>''
   LIMIT 1` as Array<{connected_user_id:number|string}>;
 const participantId=Number(target[0]?.connected_user_id)||0;if(!participantId)return;
 const row=await insertPicParticipation(sourceFlightId,userId,participantId,"CERTIFIED_SOURCE_COMMANDER");
 if(row)await notifyUser(Number(row.participant_user_id),{kind:"flight_request",title:"PIC logbook invitation",body:"Review this certified Safety Pilot flight before adding the complete PIC copy to your logbook.",href:`/connections/shared/${row.id}`,dedupeKey:`flight-request:${row.id}`});
 refresh(sourceFlightId);
}

export async function inviteCrewMember(sourceFlightId:number,form:FormData){
 const{userId}=await requireUser();await ensureRuntimeSchema();
 const participantId=id(form.get("participant_id")),role=normalizeCrewRole(form.get("participant_role"));
 if(!Number.isSafeInteger(sourceFlightId)||sourceFlightId<=0||!participantId||participantId===userId)return;
 const enabled=await sql`SELECT enabled FROM feature_switches WHERE key='crew_sharing' LIMIT 1` as Array<{enabled:boolean}>;if(enabled[0]&&!enabled[0].enabled)return;
  const source=await sql`SELECT f.role,f.evidence,f.aircraft_class,f.regulatory_category,f.operation_type FROM flights f WHERE f.id=${sourceFlightId} AND f.user_id=${userId} LIMIT 1` as Array<{role:string;evidence:string;aircraft_class:string;regulatory_category:string;operation_type:string}>,refused=()=>redirect(`/flights/${sourceFlightId}?invite=blocked`);
 if(!role||!source[0])return;
 if(role==="PIC"){
   if(!canInviteAsPic(source[0].role)||await isParticipantOwnedFlight(userId,sourceFlightId))refused();
   const row=await insertPicParticipation(sourceFlightId,userId,participantId,"RECIPIENT_ACCOUNT");
   if(row)await notifyUser(participantId,{kind:"flight_request",title:"PIC logbook invitation",body:"Review this certified flight before adding the complete PIC copy to your logbook.",href:`/connections/shared/${row.id}`,dedupeKey:`flight-request:${row.id}`});
   else refused();
   refresh(sourceFlightId);return;
 }
 if(!validCrewCombination(source[0].role,role)||role==="CO-PILOT"&&!coPilotPossible(source[0]))refused();
 const rows=await sql`INSERT INTO flight_participations(source_flight_id,source_user_id,participant_user_id,participant_role,source_revision,source_hash,status,decision_note)
   SELECT f.id,f.user_id,${participantId},${role},COALESCE(f.record_revision,1),f.certification_hash,'pending',''
   FROM flights f
   WHERE f.id=${sourceFlightId} AND f.user_id=${userId}
     AND f.certified_at IS NOT NULL AND COALESCE(f.certification_hash,'')<>''
     AND EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND
       ((c.requester_user_id=${userId} AND c.recipient_user_id=${participantId} AND (${role!=="INSTRUCTOR"} OR c.requester_label='instructor' OR c.relationship='recipient_instructor')) OR
        (c.recipient_user_id=${userId} AND c.requester_user_id=${participantId} AND (${role!=="INSTRUCTOR"} OR c.recipient_label='instructor' OR c.relationship='requester_instructor'))) FOR SHARE)
   ON CONFLICT(source_flight_id,source_revision,participant_user_id) DO UPDATE
     SET participant_role=EXCLUDED.participant_role,pic_commander_basis=NULL,source_hash=EXCLUDED.source_hash,status='pending',created_at=NOW(),responded_at=NULL,cancelled_at=NULL,decision_note=''
   WHERE flight_participations.status IN ('pending','declined','cancelled')
   RETURNING id` as Array<{id:number|string}>;
 if(rows[0])await notifyUser(participantId,{kind:"flight_request",title:role==="INSTRUCTOR"?"Instructor verification requested":`Flight invitation · ${role}`,body:role==="INSTRUCTOR"?"Review and sign this certified revision. Adding an FI entry is optional.":"Review the flight before adding a separate record to your logbook.",href:`/connections/shared/${rows[0].id}`,dedupeKey:`flight-request:${rows[0].id}`});
 else if(role==="INSTRUCTOR"&&!await isConnectedInstructor(userId,participantId))redirect(`/flights/${sourceFlightId}?invite=instructor`);
 else refused();
 refresh(sourceFlightId);
}
export async function cancelSafetyInvitation(sourceFlightId:number,form:FormData){const{userId}=await requireUser();await ensureRuntimeSchema();const participationId=id(form.get("participation_id"));if(!participationId)return;const rows=await sql`UPDATE flight_participations SET status='cancelled',cancelled_at=NOW(),responded_at=NOW(),decision_note='Cancelled by source pilot.' WHERE id=${participationId} AND source_flight_id=${sourceFlightId} AND source_user_id=${userId} AND status='pending' RETURNING participant_user_id` as Array<{participant_user_id:number|string}>;if(rows[0])await sql`UPDATE user_notifications SET read_at=COALESCE(read_at,NOW()) WHERE user_id=${Number(rows[0].participant_user_id)} AND href=${`/connections/shared/${participationId}`}`;refresh(sourceFlightId)}
export async function declineSharedFlight(participationId:number,form?:FormData){const{userId}=await requireUser();await ensureRuntimeSchema();if(!Number.isSafeInteger(participationId)||participationId<=0)return;const note=text(form?.get("note")).slice(0,500);const rows=await sql`UPDATE flight_participations SET status='declined',responded_at=NOW(),decision_note=${note} WHERE id=${participationId} AND participant_user_id=${userId} AND status='pending' RETURNING source_flight_id,source_user_id,source_revision,source_hash,participant_role,approval_id` as Array<Record<string,unknown>>;await markRequestRead(userId,participationId);if(rows[0]){if(text(rows[0].participant_role).toUpperCase()==="INSTRUCTOR")await sql`UPDATE instructor_flight_approvals SET status='declined',decided_at=NOW(),decision_note=${note} WHERE id=${Number(rows[0].approval_id)||0} AND flight_id=${Number(rows[0].source_flight_id)} AND student_user_id=${Number(rows[0].source_user_id)} AND instructor_user_id=${userId} AND record_revision=${Number(rows[0].source_revision)} AND flight_hash=${text(rows[0].source_hash)} AND status='pending'`;await notifyUser(Number(rows[0].source_user_id),{kind:"flight_declined",title:text(rows[0].participant_role).toUpperCase()==="INSTRUCTOR"?"Instructor verification declined":"Flight invitation declined",body:note,href:`/flights/${rows[0].source_flight_id}`,dedupeKey:`flight-declined:${participationId}`});refresh(Number(rows[0].source_flight_id))}}
async function signInstructorParticipation(participationId:number,addToLogbook:boolean,form:FormData){
 const session=await requireUser();await ensureRuntimeSchema();
 const note=text(form.get("note")).slice(0,500),row=await openSharedFlight(participationId,session.userId);
 if(!row||text(row.participant_role).toUpperCase()!=="INSTRUCTOR")return requestUnavailable(session.userId,participationId);
 const[licences,qualifications]=await Promise.all([
  sql`SELECT licence_type,licence_number,authority,country,validity_mode,valid_until::text,recency_until::text FROM pilot_licences WHERE user_id=${session.userId} AND active=TRUE ORDER BY id`,
  sql`SELECT qualification_type,certificate_reference,validity_mode,valid_until::text,recency_until::text FROM pilot_qualifications WHERE user_id=${session.userId} AND active=TRUE ORDER BY id`,
 ]);
 const signer=String(row.participant_name),credentialSnapshot={identity:signer,source:"FlyTally account",licences,qualifications},verificationRole=text(row.role).toUpperCase()==="DUAL"?"INSTRUCTOR":"SUPERVISING PIC";
 const payload={flightId:Number(row.source_flight_id),flightUserId:Number(row.source_user_id),signerUserId:session.userId,recordRevision:Number(row.source_revision),flightHash:text(row.source_hash),verificationRole,credentialSnapshot},signature=signVerificationPayload(payload);
 // Signed only while the request is open, the source is this revision and the pilot has this signer connected as instructor; the locks keep that true to the end.
 const results=await sql.transaction([
  holdConnection(session.userId,payload.flightUserId),
  ...holdRequest(participationId,session.userId),
  // A signature that is in force is not replaced, so adding the FI entry later does not sign again. The present state is
  // kept here, and the database adds every signature and revocation to flight_verification_history.
  sql`WITH open_request AS MATERIALIZED(
   SELECT p.id,p.source_flight_id,p.source_user_id,p.source_revision,p.source_hash FROM flight_participations p JOIN flights f ON f.id=p.source_flight_id AND f.user_id=p.source_user_id
   WHERE p.id=${participationId} AND p.participant_user_id=${session.userId} AND p.participant_role='INSTRUCTOR' AND p.status IN ('pending','accepted')
    AND p.source_flight_id=${payload.flightId} AND p.source_user_id=${payload.flightUserId} AND p.source_revision=${payload.recordRevision} AND p.source_hash=${payload.flightHash}
    AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=p.source_revision AND f.certification_hash=p.source_hash
    AND EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND
     ((c.requester_user_id=p.source_user_id AND c.recipient_user_id=p.participant_user_id AND (c.requester_label='instructor' OR c.relationship='recipient_instructor')) OR
      (c.recipient_user_id=p.source_user_id AND c.requester_user_id=p.participant_user_id AND (c.recipient_label='instructor' OR c.relationship='requester_instructor'))))
  ),signature AS(
   INSERT INTO flight_verifications(flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,credential_snapshot,payload_hash,server_signature,status,signed_at,decision_note)
   SELECT source_flight_id,source_user_id,${session.userId},${verificationRole},source_revision,source_hash,${JSON.stringify(credentialSnapshot)}::jsonb,source_hash,${signature},'signed',NOW(),${note} FROM open_request
   ON CONFLICT(flight_id,record_revision,signer_user_id,verification_role) DO UPDATE SET flight_hash=EXCLUDED.flight_hash,credential_snapshot=EXCLUDED.credential_snapshot,payload_hash=EXCLUDED.payload_hash,server_signature=EXCLUDED.server_signature,status='signed',signed_at=NOW(),revoked_at=NULL,revocation_reason='',decision_note=EXCLUDED.decision_note
    WHERE flight_verifications.status<>'signed' OR flight_verifications.flight_hash<>EXCLUDED.flight_hash
   RETURNING id
  ),accepted AS(
   UPDATE flight_participations p SET status='accepted',responded_at=NOW(),decision_note=${note} FROM open_request WHERE p.id=open_request.id
  ),approved AS(
   UPDATE instructor_flight_approvals a SET status='approved',decided_at=NOW(),decision_note=${note} FROM open_request WHERE a.id=${Number(row.approval_id)||0} AND a.flight_id=open_request.source_flight_id AND a.student_user_id=open_request.source_user_id AND a.instructor_user_id=${session.userId} AND a.record_revision=open_request.source_revision AND a.flight_hash=open_request.source_hash
  ) SELECT (SELECT COUNT(*)::int FROM signature) signed_now FROM open_request`,
  markRequestRead(session.userId,participationId),
 ]);
 const completed=(results[3] as Array<{signed_now:number|string}>)[0];
 if(!completed){
  // The request can still be open: the pilot does not have this signer as instructor. The review page explains it.
  const open=await openSharedFlight(participationId,session.userId);
  if(open&&!open.instructor_connection)redirect(`/connections/shared/${participationId}`);
  return requestUnavailable(session.userId,participationId);
 }
 if(Number(completed.signed_now))await notifyUser(payload.flightUserId,{kind:"signature_completed",title:"Flight approved and signed",body:`${signer} signed revision ${payload.recordRevision}.`,href:`/flights/${payload.flightId}`,dedupeKey:`participation-signed:${participationId}`});
 await refreshRecencyAfter("signature",payload.flightUserId);refresh(payload.flightId);
 if(!addToLogbook)redirect("/connections");
 const flightId=await materializeParticipation(participationId,session.userId);
 if(!flightId)return backToRequest(participationId,session.userId);
 revalidatePath(`/flights/${flightId}`);redirect(`/flights/${flightId}`);
}
export async function signOnlyInstructorParticipation(participationId:number,form:FormData){return signInstructorParticipation(participationId,false,form)}export async function signAndAddInstructorParticipation(participationId:number,form:FormData){return signInstructorParticipation(participationId,true,form)}
export async function acceptSharedFlight(participationId:number){const{userId}=await requireUser();await ensureRuntimeSchema();const type=await sql`SELECT participant_role FROM flight_participations WHERE id=${participationId} AND participant_user_id=${userId} LIMIT 1` as Array<{participant_role:string}>;if(text(type[0]?.participant_role).toUpperCase()==="INSTRUCTOR")redirect(`/connections/shared/${participationId}?error=signature-required`);const flightId=await materializeParticipation(participationId,userId);await markRequestRead(userId,participationId);if(flightId){const source=await sql`SELECT source_user_id,source_flight_id,participant_role FROM flight_participations WHERE id=${participationId} LIMIT 1` as Array<Record<string,unknown>>;if(source[0])await notifyUser(Number(source[0].source_user_id),{kind:"flight_accepted",title:"Flight invitation accepted",body:`Role: ${text(source[0].participant_role)}`,href:`/flights/${source[0].source_flight_id}`,dedupeKey:`flight-accepted:${participationId}`})}if(!flightId)return backToRequest(participationId,userId);revalidatePath(`/flights/${flightId}`);redirect(`/flights/${flightId}`)}
export async function addApprovedFlightToLogbook(approvalId:number){const{userId}=await requireUser();await ensureRuntimeSchema();if(!Number.isSafeInteger(approvalId)||approvalId<=0)return;let rows=await sql`SELECT id FROM flight_participations WHERE approval_id=${approvalId} AND participant_user_id=${userId} LIMIT 1` as Array<{id:number|string}>;if(!rows[0])rows=await sql`INSERT INTO flight_participations(source_flight_id,source_user_id,participant_user_id,participant_role,source_revision,source_hash,status,approval_id) SELECT a.flight_id,a.student_user_id,a.instructor_user_id,'INSTRUCTOR',a.record_revision,a.flight_hash,'accepted',a.id FROM instructor_flight_approvals a JOIN flights f ON f.id=a.flight_id WHERE a.id=${approvalId} AND a.instructor_user_id=${userId} AND a.status='approved' AND f.user_id=a.student_user_id AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=a.record_revision AND f.certification_hash=a.flight_hash AND EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND ((c.requester_user_id=a.student_user_id AND c.recipient_user_id=${userId}) OR (c.recipient_user_id=a.student_user_id AND c.requester_user_id=${userId})) FOR SHARE) ON CONFLICT(source_flight_id,source_revision,participant_user_id) DO UPDATE SET participant_role='INSTRUCTOR',source_hash=EXCLUDED.source_hash,status='accepted',approval_id=EXCLUDED.approval_id WHERE flight_participations.status IN ('pending','accepted') RETURNING id` as Array<{id:number|string}>;const participationId=Number(rows[0]?.id);if(!participationId)return requestUnavailable(userId,0,approvalId);const flightId=await materializeParticipation(participationId,userId);if(!flightId)return backToRequest(participationId,userId);revalidatePath(`/flights/${flightId}`);redirect(`/flights/${flightId}`)}