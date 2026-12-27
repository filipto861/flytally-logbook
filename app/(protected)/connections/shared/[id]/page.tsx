import Link from "next/link";
import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { ensureRuntimeSchema } from "@/lib/runtime-schema";
import { findListedAircraft } from "@/lib/aircraft-list";
import { storedRegistration } from "@/lib/aircraft-registration";
import { flightMinutes } from "@/lib/dashboard-math";
import { openSharedFlight } from "@/lib/shared-flight-access";
import { sharedFlightCopy } from "@/lib/shared-flight-copy";
import { entryInTheWay,type EntryInTheWay } from "@/lib/shared-flight-entry";
import { ReadonlyLogbookEntry } from "@/components/readonly-logbook-entry";
import { acceptSharedFlight,declineSharedFlight,signAndAddInstructorParticipation,signOnlyInstructorParticipation } from "@/app/(protected)/flights/shared-actions";
import { revokeFlightVerification } from "@/app/(protected)/flights/instructor-actions";
import { NotificationMutationForm } from "@/components/notification-mutation-form";

const text=(value:unknown)=>String(value??"").trim();

function Workflow({status}:{status:"pending"|"accepted"|"added"|"certified"}){
  const added=["added","certified"].includes(status),certified=status==="certified",reviewed=status!=="pending";
  return <div className="shared-flight-progress" aria-label="Shared flight workflow">
    <div className={`shared-flight-step ${reviewed?"done":"current"}`}><span>1</span><div><strong>Review</strong><small>Certified source</small></div></div>
    <div className={`shared-flight-step ${added?"done":status==="accepted"?"current":""}`}><span>2</span><div><strong>Add</strong><small>Your own draft</small></div></div>
    <div className={`shared-flight-step ${certified?"done":added?"current":""}`}><span>3</span><div><strong>Certify</strong><small>Your logbook entry</small></div></div>
  </div>;
}

/** The request is open, but the invited role has no certifiable record of this flight. */
function RoleDoesNotFit({row,participationId}:{row:Record<string,unknown>;participationId:number}){
  const role=text(row.participant_role),decline=declineSharedFlight.bind(null,participationId);
  return <>
    <header className="page-header"><div><p className="eyebrow">FLIGHT REQUEST</p><h1>{text(row.registration)} · {text(row.date)}</h1><p className="muted">{text(row.source_name)} · Invited as {role}</p></div><Link className="secondary-link" href="/connections">← Connections</Link></header>
    <section className="panel instructor-decision-panel"><div><p className="eyebrow">CANNOT BE ADDED</p><h2>The {role} role does not fit this flight</h2><p className="form-error" role="alert">{role==="CO-PILOT"?"This flight is recorded as single-pilot, so it has no co-pilot entry.":"The recorded roles of this flight do not allow this entry."} Nothing was added to your logbook. Ask {text(row.source_name)} to invite you in another role.</p></div>
      <div className="instructor-decision-actions">{Number(row.participant_flight_id)>0?<Link className="primary-button" href={`/flights/${text(row.participant_flight_id)}`}>Open my entry</Link>:null}{row.status==="pending"?<form action={decline}><button className="secondary-button">Decline</button></form>:null}</div>
    </section>
  </>;
}

/** Why the flight is not added, which entry is there instead, and what the pilot can do about it. */
function EntryNotAdded({entry,signature,instructor}:{entry:EntryInTheWay;signature:"signed"|"open"|"none";instructor:boolean}){
  const what=entry.reason==="revision"?`the entry from revision ${entry.sourceRevision} of this flight`:entry.reason==="role"?`this flight with the role ${entry.role||"not recorded"}`:"this flight from another pilot's record",name=instructor?"FI entry":"entry";
  const next=entry.state==="draft"?`To add the ${name} instead, move that draft to the Trash and come back here.`
    :entry.state==="certified"?`That entry is certified, so it was not changed. If it is wrong, correct it. To replace it with the ${name}, first remove it from your logbook, which keeps a permanent audit record, and come back here.`
    :"That entry is an open correction, so it was not changed. Open it to change and certify it.";
  return <p className="muted" role="status">{signature==="signed"?"Your signature is recorded. No FI entry was added: your":signature==="open"?"You can sign, but no FI entry can be added: your":"Your"} logbook already has {what}. {next}</p>;
}

export default async function SharedFlightReview({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<{error?:string}>}){
  const {userId}=await requireUser(),participationId=Number((await params).id),query=await searchParams;if(!Number.isSafeInteger(participationId)||participationId<=0)notFound();
  await ensureRuntimeSchema();
  const row=await openSharedFlight(participationId,userId);if(!row)notFound();
  const copy=sharedFlightCopy(row);
  if(!copy)return <RoleDoesNotFit row={row} participationId={participationId}/>;
  const own=await findListedAircraft(userId,row.registration),{instructor,pic,role:logbookRole}=copy;
  const other=await entryInTheWay(row,userId,own?storedRegistration(own.registration):text(row.registration)),hasOwnEntry=Boolean(row.participant_flight_id)&&!other,participantCertified=hasOwnEntry&&Boolean(row.participant_certified_at),verificationStatus=text(row.verification_status).toLowerCase(),signed=verificationStatus==="signed",revoked=verificationStatus==="revoked",mayNotSign=instructor&&!row.instructor_connection;
  const accept=acceptSharedFlight.bind(null,participationId),decline=declineSharedFlight.bind(null,participationId),signOnly=signOnlyInstructorParticipation.bind(null,participationId),signAdd=signAndAddInstructorParticipation.bind(null,participationId);
  async function revoke(form:FormData){"use server";await revokeFlightVerification(form);revalidatePath(`/connections/shared/${participationId}`)}
  const otherEntry=other?<Link className="secondary-button" href={`/flights/${other.flightId}`}>Open that entry</Link>:null;
  const minutes=(start:unknown,end:unknown)=>flightMinutes(text(start),text(end));
  const preview={...row,...copy,registration:own?storedRegistration(own.registration):row.registration,instructor:"",verification_name:"",dual_minutes:0,block_minutes:minutes(row.off_block,row.on_block),air_minutes:minutes(row.takeoff,row.landing)};
  const workflowStatus:"pending"|"accepted"|"added"|"certified"=participantCertified?"certified":hasOwnEntry?"added":text(row.status)==="accepted"?"accepted":"pending";
  const professional=[["Operator",row.operator_name],["Flight number",row.flight_number],["Operation context",row.operation_context]].filter(([,value])=>text(value)).map(([label,value])=>`${label}: ${text(value)}`).join(" · ");
  const contents=`${professional?`Also copied: ${professional}. `:""}${row.has_track?"The copy includes the GPS track of this flight. ":""}Costs and rates of ${text(row.source_name)} are never included.`;
  const revokeControl=signed?<details className="confirm-action"><summary className="secondary-link">Revoke verification…</summary><form action={revoke}><input type="hidden" name="verification_id" value={text(row.verification_id)}/><label>Reason<textarea name="reason" rows={2} minLength={5} maxLength={500} required placeholder="Why is this verification being revoked?"/></label><p className="muted">Revocation is preserved in the audit trail. It does not delete or rewrite the pilot&apos;s certified flight.</p><button className="danger-button">Revoke verification</button></form></details>:null;
  return <>
    <header className="page-header"><div><p className="eyebrow">FLIGHT REQUEST</p><h1>{text(row.registration)} · {text(row.date)}</h1><p className="muted">{text(row.source_name)} · {instructor?"Instructor verification":`Invited as ${copy.participantRole}`}</p></div><Link className="secondary-link" href="/connections">← Connections</Link></header>
    {query.error?<p className="form-error">{query.error==="duplicate"?"A matching flight already exists in your logbook.":"Instructor requests must be signed before an FI entry can be created."}</p>:null}
    {!instructor?<Workflow status={workflowStatus}/>:null}
    <ReadonlyLogbookEntry row={preview} pilotName={text(row.participant_name)} certified={false} easa={text(row.evidence).toUpperCase()==="EASA"} preview/>
    {instructor?<section className={`panel instructor-decision-panel ${signed?"approved":revoked?"revoked":text(row.status)}`}><div><p className="eyebrow">INSTRUCTOR VERIFICATION</p><h2>{signed&&hasOwnEntry?"SIGNED · FI ENTRY ADDED":signed?"SIGNED IN FLYTALLY":revoked?"VERIFICATION REVOKED":"Review certified revision"}</h2><p className="muted">{mayNotSign&&!signed?revoked?`Your previous verification was revoked${text(row.revocation_reason)?`: ${text(row.revocation_reason)}`:""}. The certified source record was not changed.`:"The certified revision is shown above.":signed&&hasOwnEntry?"Your signature remains attached to the student's exact revision and your separate FI/PIC record is linked in your own logbook.":signed&&other?"The student's revision is signed.":signed?"The student's revision is signed. Adding an FI entry to your own logbook remains optional.":revoked?`Your previous verification was revoked${text(row.revocation_reason)?`: ${text(row.revocation_reason)}`:""}. The certified source record was not changed. You may sign this current revision again.`:other?"Sign this exact certified revision.":"Sign this exact certified revision. You can keep only the verification, or also create your own FI/PIC logbook entry."}</p>{other&&!mayNotSign?<EntryNotAdded entry={other} signature={signed?"signed":"open"} instructor/>:hasOwnEntry||mayNotSign?null:<p className="muted">{contents}</p>}{mayNotSign?<p className="form-error" role="alert">{signed?"No FI entry can be added":"You cannot sign this flight"}: {text(row.source_name)} does not have you connected as instructor. If you are the instructor, ask {text(row.source_name)} to open Connections, set you as Instructor, and then come back here.</p>:null}</div>
      {mayNotSign?<div className="instructor-decision-actions">{hasOwnEntry?<Link className="secondary-button" href={`/flights/${text(row.participant_flight_id)}`}>Open my FI entry</Link>:null}{revokeControl}{row.status==="pending"?<NotificationMutationForm action={decline}><button className="secondary-button">Decline</button></NotificationMutationForm>:null}</div>:signed&&hasOwnEntry?<div className="instructor-decision-actions"><Link className="primary-button" href={`/flights/${text(row.participant_flight_id)}`}>Open my FI entry</Link>{revokeControl}</div>:signed?<div className="instructor-decision-actions"><Link className="secondary-button" href="/connections">Done</Link>{otherEntry??<form action={signAdd}><button className="primary-button">Add FI entry to my logbook</button></form>}{revokeControl}</div>:revoked?<div className="instructor-decision-actions">{hasOwnEntry?<Link className="secondary-button" href={`/flights/${text(row.participant_flight_id)}`}>Open my FI entry</Link>:null}<form action={signOnly}><button className="secondary-button">Sign again</button></form>{other?otherEntry:!hasOwnEntry?<form action={signAdd}><button className="primary-button">Sign again &amp; add FI entry</button></form>:null}</div>:row.status==="pending"?<div className="instructor-decision-actions"><form action={signOnly}><button className="secondary-button">Sign only</button></form>{otherEntry??<form action={signAdd}><button className="primary-button">Sign &amp; add FI entry</button></form>}<NotificationMutationForm action={decline}><button className="secondary-button">Decline</button></NotificationMutationForm></div>:null}
    </section>:<section className={`panel instructor-decision-panel ${workflowStatus}`}><div><p className="eyebrow">YOUR LOGBOOK · {workflowStatus.toUpperCase()}</p><h2>{other?"Not added to your logbook":workflowStatus==="certified"?"Certified in your logbook":workflowStatus==="added"?"Added to your logbook":workflowStatus==="accepted"?"Accepted · copy missing":"Review & add this flight"}</h2>{other?<EntryNotAdded entry={other} signature="none" instructor={false}/>:<p className="muted">{workflowStatus==="certified"?"Your separate logbook record is certified. The source pilot's record remains independent.":workflowStatus==="added"?"Your separate draft is ready. Open it, check your own logbook data and certify it when complete.":workflowStatus==="accepted"?"The invitation was accepted earlier, but your separate copy is no longer present. You can restore it without changing the source record.":`Check the certified source data above. FlyTally will then create your own editable ${logbookRole} draft${pic?" with the complete certified event data":""}; the source flight remains owned by ${text(row.source_name)}.`}</p>}{hasOwnEntry||other?null:<p className="muted">{contents}</p>}</div>
      {hasOwnEntry?<Link className="primary-button" href={`/flights/${text(row.participant_flight_id)}`}>{participantCertified?"Open certified flight":"Open my draft"}</Link>:<div className="instructor-decision-actions">{otherEntry??<form action={accept}><button className="primary-button">{workflowStatus==="accepted"?"Restore to my logbook":"Add to my logbook"}</button></form>}{workflowStatus==="pending"?<form action={decline}><button className="secondary-button">Decline</button></form>:null}</div>}
    </section>}
  </>;
}
