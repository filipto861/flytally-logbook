import Link from "next/link";
import { notFound,redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { ensureRuntimeSchema } from "@/lib/runtime-schema";
import { ReadonlyLogbookEntry } from "@/components/readonly-logbook-entry";
import { approveAndAddInstructorFlight,approveInstructorFlight,declineInstructorFlight,revokeFlightVerification } from "@/app/(protected)/flights/instructor-actions";
import { addApprovedFlightToLogbook } from "@/app/(protected)/flights/shared-actions";

const text=(value:unknown)=>String(value??"").trim();

export default async function InstructorFlightReview({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<{error?:string}>}){
  const {userId}=await requireUser(),approvalId=Number((await params).id),query=await searchParams;if(!Number.isSafeInteger(approvalId)||approvalId<=0)notFound();
  await ensureRuntimeSchema();
  const rows=await sql`SELECT a.id approval_id,a.status,p.id participation_id,p.participant_flight_id,v.id verification_id,v.status verification_status,u.display_name pilot_name,
    f.date::text date,f.evidence,f.registration,f.aircraft_type,f.aircraft_make,f.aircraft_model,f.aircraft_variant,f.aircraft_class,f.regulatory_category,f.balloon_class,f.balloon_group,f.balloon_operation,f.launch_method,f.launches,
    f.departure,f.arrival,f.off_block,f.takeoff,f.landing,f.on_block,f.role,f.commander,f.instructor,f.verification_name,f.verification_reference,f.task,f.note,f.operation_type,f.engine_type,
    f.landings_day,f.landings_night,f.takeoffs_day,f.takeoffs_night,f.night_minutes,f.ifr_minutes,f.pic_minutes,f.copilot_minutes,f.dual_minutes,f.instructor_minutes,f.certified_at,
    (SELECT NULLIF(TRIM(ac.icao_type),'') FROM aircraft ac WHERE ac.user_id=f.user_id AND UPPER(TRIM(ac.registration))=UPPER(TRIM(f.registration)) ORDER BY ac.id DESC LIMIT 1) icao_type,
    CASE WHEN f.off_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' AND f.on_block~'^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN MOD((split_part(f.on_block,':',1)::int*60+split_part(f.on_block,':',2)::int)-(split_part(f.off_block,':',1)::int*60+split_part(f.off_block,':',2)::int)+1440,1440) ELSE 0 END::int block_minutes
    FROM instructor_flight_approvals a JOIN flights f ON f.id=a.flight_id AND f.user_id=a.student_user_id JOIN users u ON u.id=a.student_user_id
    LEFT JOIN flight_participations p ON p.source_flight_id=a.flight_id AND p.source_revision=a.record_revision AND p.participant_role='INSTRUCTOR' AND p.participant_user_id=a.instructor_user_id
    LEFT JOIN flight_verifications v ON v.flight_id=a.flight_id AND v.record_revision=a.record_revision AND v.signer_user_id=a.instructor_user_id
    WHERE a.id=${approvalId} AND a.instructor_user_id=${userId} AND a.status IN ('pending','approved')
      AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=a.record_revision AND f.certification_hash=a.flight_hash
      AND EXISTS(SELECT 1 FROM pilot_connections c WHERE c.status='accepted' AND ((c.requester_user_id=${userId} AND c.recipient_user_id=a.student_user_id) OR (c.recipient_user_id=${userId} AND c.requester_user_id=a.student_user_id))) LIMIT 1` as Array<Record<string,unknown>>;
  const row=rows[0];if(!row)notFound();
  // v1.32 backfills historical approvals into the canonical participation
  // workflow. Once a mapping exists there must be only one review UI.
  if(Number(row.participation_id)>0)redirect(`/connections/shared/${Number(row.participation_id)}`);
  const approve=approveInstructorFlight.bind(null,approvalId),approveAndAdd=approveAndAddInstructorFlight.bind(null,approvalId),decline=declineInstructorFlight.bind(null,approvalId),add=addApprovedFlightToLogbook.bind(null,approvalId),pending=row.status==="pending";
  return <>
    <header className="page-header"><div><p className="eyebrow">INSTRUCTOR REVIEW · LEGACY</p><h1>{text(row.registration)} · {text(row.date)}</h1><p className="muted">{text(row.pilot_name)} · {text(row.departure)} → {text(row.arrival)} · {text(row.role)}</p></div><Link className="secondary-link" href="/connections">← Connections</Link></header>
    {query.error?<p className="form-error">{query.error==="duplicate"?"A flight with the same date, time and route already exists with a different role.":"This approval no longer matches the current certified flight."}</p>:null}
    <ReadonlyLogbookEntry row={row} pilotName={text(row.pilot_name)} certified={Boolean(row.certified_at)} easa={text(row.evidence).toUpperCase()==="EASA"}/>
    <section className={`panel instructor-decision-panel ${text(row.status)}`}><div><p className="eyebrow">FLYTALLY VERIFIED APPROVAL</p><h2>{row.status==="approved"?"Flight approved and signed":"Approve this entry?"}</h2><p className="muted">{row.status==="approved"?"Your signature is attached to the student's exact revision. Your own logbook entry remains a separate record owned only by you.":"Review the student's exact DUAL record. Sign it only, or sign it and create your own FI entry with PIC and instruction-given time. No extra sign-in is required."}</p></div>
      {pending?<div className="instructor-decision-actions"><form action={approveAndAdd}><input type="hidden" name="confirm" value="approve"/><button className="primary-button">Sign &amp; add FI entry</button></form><form action={approve}><input type="hidden" name="confirm" value="approve"/><button className="secondary-button">Sign only</button></form><details><summary className="secondary-button">Decline</summary><form action={decline} className="stack-form"><label>Reason (optional)<textarea name="note" maxLength={500} rows={2}/></label><button className="icon-danger">Decline request</button></form></details></div>:null}
    </section>
    {row.status==="approved"?<section className="panel instructor-approval-panel approved"><div><p className="eyebrow">YOUR LOGBOOK</p><h2>{row.participant_flight_id?"FI entry added":"Add your FI entry"}</h2><p className="muted">{row.participant_flight_id?"This is your own separate FI/PIC record. Removing your draft does not remove the student's DUAL record or your signature on it.":"Create your own editable FI draft. It records the same physical flight as PIC plus FI time, while the student's source entry remains DUAL."}</p></div>{row.participant_flight_id?<Link className="primary-button" href={`/flights/${text(row.participant_flight_id)}`}>Open my FI entry</Link>:<form action={add}><button className="primary-button">Add FI entry</button></form>}</section>:null}
    {row.verification_status==="signed"?<details className="panel danger-zone"><summary>Revoke my approval…</summary><form action={revokeFlightVerification} className="stack-form"><input type="hidden" name="verification_id" value={text(row.verification_id)}/><p className="muted">The signed evidence stays in the audit history and will be marked revoked.</p><label>Reason<textarea name="reason" minLength={5} maxLength={500} required rows={2}/></label><button className="icon-danger">Revoke signature</button></form></details>:null}
  </>;
}
