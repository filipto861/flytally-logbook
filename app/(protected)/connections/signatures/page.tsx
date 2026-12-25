import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { ensureRuntimeSchema } from "@/lib/runtime-schema";
import { revokeFlightVerification } from "@/app/(protected)/flights/instructor-actions";
import { PendingActionButton } from "@/components/pending-action-button";

export const metadata={title:"Signatures you gave | FlyTally"};
const text=(value:unknown)=>String(value??"").trim(),PAGE_SIZE=50;

async function revoke(form:FormData){"use server";await revokeFlightVerification(form);revalidatePath("/connections/signatures")}

/**
 * The flight signatures of the signed-in pilot, so that each can be revoked whether or not the pilots are still
 * connected. It names only the signed revision (date, registration, number); the flight itself is not shown.
 */
export default async function SignaturesPage({searchParams}:{searchParams:Promise<{page?:string}>}){
  const {userId}=await requireUser(),requested=Number((await searchParams).page),page=Number.isSafeInteger(requested)&&requested>1&&requested<100_000?requested:1;
  await ensureRuntimeSchema();
  // A corrected flight has other data now. The signed revision is then the archived one.
  const rows=await sql`SELECT v.id,v.record_revision,COALESCE(f.date::text,r.snapshot_data->>'date','') date,COALESCE(f.registration,r.snapshot_data->>'registration','') registration
    FROM flight_verifications v
    LEFT JOIN flights f ON f.id=v.flight_id AND f.user_id=v.flight_user_id AND f.certified_at IS NOT NULL AND COALESCE(f.record_revision,1)=v.record_revision AND f.certification_hash=v.flight_hash
    LEFT JOIN flight_certified_revisions r ON r.flight_id=v.flight_id AND r.user_id=v.flight_user_id AND r.revision_number=v.record_revision AND r.certification_hash=v.flight_hash
    WHERE v.signer_user_id=${userId} AND v.status='signed'
    ORDER BY v.signed_at DESC NULLS LAST,v.id DESC LIMIT ${PAGE_SIZE+1} OFFSET ${(page-1)*PAGE_SIZE}` as Array<Record<string,unknown>>;
  const shown=rows.slice(0,PAGE_SIZE);
  return <div className="ui-page-stack">
    <header className="page-header"><div><p className="eyebrow">VERIFICATION</p><h1>Signatures you gave</h1><p className="muted">You can revoke a signature even when the connection has ended. It stays in the audit history of the flight and is marked as revoked.</p></div><Link className="secondary-link" href="/connections">← Connections</Link></header>
    <section className="panel">{shown.length?<div className="connection-list">{shown.map(row=><article className="connection-card" key={text(row.id)}><div className="connection-identity"><strong>{text(row.registration)||"—"} · {text(row.date).slice(0,10)||"—"}</strong><span>Revision {text(row.record_revision)}</span></div>
      <div className="connection-actions"><details><summary className="secondary-button">Revoke signature…</summary><form action={revoke} className="stack-form"><input type="hidden" name="verification_id" value={text(row.id)}/><label>Reason<textarea name="reason" rows={2} minLength={5} maxLength={500} required/></label><PendingActionButton className="danger-button" pendingLabel="Revoking…">Revoke signature</PendingActionButton></form></details></div>
    </article>)}</div>:<p className="muted">There is no signature to revoke.</p>}</section>
    {page>1||rows.length>PAGE_SIZE?<nav className="connection-actions" aria-label="Signature pages">{page>1?<Link className="secondary-button" href={`/connections/signatures?page=${page-1}`}>Newer</Link>:null}{rows.length>PAGE_SIZE?<Link className="secondary-button" href={`/connections/signatures?page=${page+1}`}>Older</Link>:null}</nav>:null}
  </div>;
}
