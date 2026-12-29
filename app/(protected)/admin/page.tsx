import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/require-user";
import { sql } from "@/lib/db";
import { getSystemHealth } from "@/lib/system-health";
import { getCommercialReleaseAudit } from "@/lib/commercial-release-audit";
import { AuthInviteCreator } from "@/components/auth-invite-creator";
import { revokeInvitation,toggleFeature } from "./actions";
import Link from "next/link";
import { AdminPeople,ConfirmAction } from "./people";
import { CreateAccountForm } from "./account-forms";
import { getUserTimezone } from "@/lib/data/user-settings";
import { formatLocalDateTime } from "@/lib/display-format";
export const metadata={title:"Administration | FlyTally"};
const t=(v:unknown)=>String(v??"");

export default async function AdminPage({searchParams}:{searchParams:Promise<{view?:string}>}){
  const session=await requireUser();if(session.role!=="admin")redirect("/dashboard");
  const releaseAudit=getCommercialReleaseAudit();
  const [users,health,invites,features,timeZone]=await Promise.all([
    sql`SELECT u.id,u.email,u.display_name,u.role,u.active,u.created_at,COALESCE(c.last_login_at::text,(SELECT MAX(last_login_at)::text FROM auth_identities i WHERE i.user_id=u.id)) last_login_at,(SELECT COUNT(*) FROM flights f WHERE f.user_id=u.id)::int flights,(SELECT COUNT(*) FROM flight_tracks ft WHERE ft.user_id=u.id)::int tracks FROM users u LEFT JOIN user_credentials c ON c.user_id=u.id ORDER BY u.active DESC,u.email` as Promise<Array<Record<string,unknown>>>,
    getSystemHealth(session.userId),
    sql`SELECT id,email,expires_at,created_at FROM auth_invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at>NOW() ORDER BY created_at DESC` as Promise<Array<Record<string,unknown>>>,
    sql`SELECT key,enabled,updated_at FROM feature_switches ORDER BY key` as Promise<Array<Record<string,unknown>>>,
    getUserTimezone(session.userId),
  ]);
  const views=["Overview","People","Invitations","System"];
  const {view}=await searchParams;
  const current=views.find(label=>label.toLowerCase()===view)??"Overview";
  const active=users.filter(u=>Number(u.active)===1).length;
  const schemaOk=health.schemaVersion===health.targetSchemaVersion&&health.indexes===health.expectedIndexes;
  const disabled=features.filter(feature=>!feature.enabled).length;
  return <div className="ui-page-stack ft-admin">
    <header className="page-header">
      <h1>Administration</h1>
      {current!=="Invitations"&&<Link href="/admin?view=invitations" className="primary-link">Invite a tester</Link>}
    </header>
    <nav aria-label="Administration" className="ft-views">{views.map(label=>
      <Link key={label} href={"/admin?view="+label.toLowerCase()} aria-current={current===label?"page":undefined}>{label}</Link>
    )}</nav>
    {current==="Overview"&&<>
      <section className="ft-totals" aria-label="Activity">
        <Link href="/admin?view=people"><span>Active accounts</span><strong>{active}</strong><small>{users.length-active} inactive</small></Link>
        <Link href="/admin?view=invitations"><span>Invitations</span><strong>{invites.length}</strong><small>Awaiting acceptance</small></Link>
        <div><span>Flights</span><strong>{users.reduce((n,u)=>n+Number(u.flights),0)}</strong><small>{users.reduce((n,u)=>n+Number(u.tracks),0)} GPS tracks</small></div>
      </section>
      <section className="ft-checks">
        <h2>Service checks</h2>
        <Link href="/admin?view=system"><span>Database<small>Schema v{health.schemaVersion} · {health.indexes} of {health.expectedIndexes} indexes</small></span><strong data-ok={schemaOk}>{schemaOk?"Up to date":"Review"}</strong></Link>
        <Link href="/admin?view=system#release"><span>Commercial release<small>{releaseAudit.blockers.length} blockers</small></span><strong data-ok={releaseAudit.verdict==="CLEARED"}>{releaseAudit.verdict.replaceAll("_"," ")}</strong></Link>
        <Link href="/admin?view=system#crew"><span>Crew features<small>Sharing and signatures</small></span><strong>{disabled} disabled</strong></Link>
      </section>
    </>}
    {current==="People"&&<>
      <AdminPeople users={users.map(u=>({
        id:t(u.id),email:t(u.email),name:t(u.display_name)||t(u.email),role:t(u.role),
        active:Number(u.active)===1,current:Number(u.id)===session.userId,flights:Number(u.flights),tracks:Number(u.tracks),
        lastLogin:u.last_login_at?formatLocalDateTime(t(u.last_login_at),timeZone):"Never"
      }))}/>
    <details className="panel"><summary>Legacy account creation</summary><p className="muted">Use only when a pilot cannot use an invitation.</p><CreateAccountForm/></details>
    </>}
    {current==="Invitations"&&(
    <section className="panel"><div className="section-heading"><div><p className="eyebrow">PRIVATE BETA</p><h2>Invite a tester</h2><p className="muted">Invitations are email-bound, expire automatically and can only be used once.</p></div></div><AuthInviteCreator/>{invites.length?<div className="invite-list">{invites.map(invite=><div key={t(invite.id)}><span><strong>{t(invite.email)}</strong><small>Expires {formatLocalDateTime(t(invite.expires_at),timeZone)}</small></span><ConfirmAction action={revokeInvitation} message={"Revoke the invitation for "+t(invite.email)+"?"}><input type="hidden" name="id" value={t(invite.id)}/><button className="icon-danger">Revoke</button></ConfirmAction></div>)}</div>:<p className="empty-state">No active invitations.</p>}</section>
    )}
    {current==="System"&&<>
    <section className="panel"><div className="section-heading"><div><p className="eyebrow">SYSTEM HEALTH</p><h2>Database and logbook checks</h2><p className="muted">GPS and backup results apply to your own logbook.</p></div><span className={health.schemaVersion===health.targetSchemaVersion?"status-on":"status-off"}>Schema v{health.schemaVersion}/{health.targetSchemaVersion}</span></div><div className="admin-health-grid"><div><span>Migrations</span><strong>{health.migrations}</strong></div><div><span>Performance indexes</span><strong>{health.indexes}/{health.expectedIndexes}</strong></div><div><span>Orphan GPS tracks</span><strong>{health.orphanTracks}</strong></div><div><span>Orphan GPS points</span><strong>{health.orphanPoints}</strong></div><div><span>Duplicate GPS tracks</span><strong>{health.duplicateTracks}</strong></div><div><span>Latest backup</span><strong>{health.backupStatus==="verified"?"Verified":health.backupStatus==="invalid"?"Invalid":"Missing"}</strong><small>{health.lastBackup?formatLocalDateTime(health.lastBackup,timeZone):"No stored backup"}</small></div></div></section>
    <section id="release" className="panel"><div className="section-heading"><div><p className="eyebrow">COMMERCIAL RELEASE AUDIT</p><h2>{releaseAudit.verdict==="CLEARED"?"Cleared":releaseAudit.verdict==="READY_FOR_TRANSITION"?"Ready for transition":"Blocked"}</h2><p className="muted">Audit {releaseAudit.auditVersion} · effective stage {releaseAudit.effectiveStage}. Technical C1–C6 controls are implemented; a blocked section remains a real release blocker.</p></div><span className={releaseAudit.verdict==="BLOCKED"?"status-off":"status-on"}>{releaseAudit.verdict.replaceAll("_"," ")}</span></div><div className="admin-health-grid">{releaseAudit.sections.map(section=><div key={section.id}><span>{section.id.toUpperCase()} · {section.label}</span><strong>{section.releaseReady?"Ready":"Blocked"}</strong><small>{section.blockers.length?section.blockers.join(", "):"No blockers"}</small></div>)}</div>{releaseAudit.blockers.length?<p className="muted" style={{marginTop:"12px"}}><strong>Canonical blockers:</strong> {releaseAudit.blockers.join(", ")}</p>:null}</section>
    <section id="crew" className="panel"><div className="section-heading"><div><p className="eyebrow">EMERGENCY CONTROLS</p><h2>Crew features</h2><p className="muted">Disable new sharing or signatures without changing existing logbook records.</p></div></div><div className="invite-list">{features.map(item=><div key={t(item.key)}><span><strong>{t(item.key).replaceAll("_"," ")}</strong><small>{item.enabled?"Enabled":"Disabled"}</small></span><ConfirmAction action={toggleFeature} message={(item.enabled?"Disable ":"Enable ")+t(item.key).replaceAll("_"," ")+" for everyone?"}><input type="hidden" name="key" value={t(item.key)}/><button className={item.enabled?"status-on":"status-off"}>{item.enabled?"On":"Off"}</button></ConfirmAction></div>)}</div></section>
    </>}
  </div>;
}
