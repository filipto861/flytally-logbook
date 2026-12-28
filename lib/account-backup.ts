import "server-only";
import { sql } from "@/lib/db";
import { DATABASE_SCHEMA_VERSION } from "@/lib/migration-plan";
import type { BackupRow } from "@/lib/portable-backup";
import { writePortableBackup,type BackupStreamSection } from "@/lib/portable-backup-stream";
import { signPortableBackup } from "@/lib/backup-authenticity";
import { ensureV162Schema } from "@/lib/v162-schema";
import { ensureV163Schema } from "@/lib/v163-schema";
import { ensureV164Schema } from "@/lib/v164-schema";
import { ensureV165Schema } from "@/lib/v165-schema";
import { ensureV166Schema } from "@/lib/v166-schema";
import { ensureDatabaseOptimizations } from "@/lib/db-optimization";

const BACKUP_VERSION=14;
const PAGE_ROWS=500,PAGE_BYTES=2*1024*1024;
/** Assumed size of a row without large columns, and of stored (compressed) bytes once they are JSON text. */
const ROW_BYTES=4096,STORED_TO_TEXT=4;

type Query=ReturnType<typeof sql>;
/** Runs one query so that aborting the signal ends the wait for it. The tagged form takes no options, a transaction does. */
const run=async(query:()=>Query,signal?:AbortSignal)=>signal?(await sql.transaction([query()],{fetchOptions:{signal}}))[0]:query();
type IndexRow={row_id:string;row_version:string;stored_bytes?:number|string};
/**
 * index: which rows belong to the backup, in backup order, with their version and the stored size of large columns.
 * page: the full rows for some of those ids. Both are scoped to the pilot.
 * mutable: rows that change just by using the app and carry no evidence; their newest content is accepted.
 */
type Section={name:string;mutable?:boolean;index:(u:number)=>Query;page:(u:number,ids:string)=>Query};

export const BACKUP_SECTIONS:ReadonlyArray<Section|{name:"settings"}>=[
  {name:"flights",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM flights WHERE user_id=${u} ORDER BY date,off_block,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flights WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"aircraft",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM aircraft WHERE user_id=${u} ORDER BY registration,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM aircraft WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"rates",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM rates WHERE user_id=${u} ORDER BY registration,valid_from,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM rates WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"airports",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM airports WHERE user_id=${u} ORDER BY ident,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM airports WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"expiries",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM user_expiries WHERE user_id=${u} ORDER BY expiry_date,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM user_expiries WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"settings"},
  {name:"flight_tracks",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version,COALESCE(pg_column_size(coordinates_json),0)+COALESCE(pg_column_size(overview_coordinates_json),0) stored_bytes FROM flight_tracks WHERE user_id=${u} ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_tracks WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"audit_log",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version,COALESCE(pg_column_size(old_data),0)+COALESCE(pg_column_size(new_data),0) stored_bytes FROM flight_audit_log WHERE user_id=${u} ORDER BY changed_at,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_audit_log WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"fstd_sessions",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM fstd_sessions WHERE user_id=${u} ORDER BY session_date,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM fstd_sessions WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"flight_certified_revisions",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version,COALESCE(pg_column_size(snapshot_data),0) stored_bytes FROM flight_certified_revisions WHERE user_id=${u} ORDER BY flight_id,revision_number,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_certified_revisions WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"fstd_certified_revisions",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version,COALESCE(pg_column_size(snapshot_data),0) stored_bytes FROM fstd_certified_revisions WHERE user_id=${u} ORDER BY fstd_session_id,revision_number,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM fstd_certified_revisions WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"deleted_flights",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version,COALESCE(pg_column_size(flight_data),0)+COALESCE(pg_column_size(tracks_data),0)+COALESCE(pg_column_size(expenses_data),0) stored_bytes FROM deleted_flights WHERE user_id=${u} AND restored_at IS NULL AND purge_after>NOW() ORDER BY deleted_at,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM deleted_flights WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"pilot_connections",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM pilot_connections WHERE (requester_user_id=${u} OR recipient_user_id=${u}) ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM pilot_connections WHERE (requester_user_id=${u} OR recipient_user_id=${u}) AND id=ANY(${ids}::bigint[])`},
  {name:"flight_participations",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM flight_participations WHERE (source_user_id=${u} OR participant_user_id=${u}) ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_participations WHERE (source_user_id=${u} OR participant_user_id=${u}) AND id=ANY(${ids}::bigint[])`},
  {name:"instructor_flight_approvals",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM instructor_flight_approvals WHERE (student_user_id=${u} OR instructor_user_id=${u}) ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM instructor_flight_approvals WHERE (student_user_id=${u} OR instructor_user_id=${u}) AND id=ANY(${ids}::bigint[])`},
  {name:"pilot_licences",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM pilot_licences WHERE user_id=${u} ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM pilot_licences WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"pilot_qualifications",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM pilot_qualifications WHERE user_id=${u} ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM pilot_qualifications WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"user_notifications",mutable:true,
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM user_notifications WHERE user_id=${u} ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM user_notifications WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"flight_verifications",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM flight_verifications WHERE (flight_user_id=${u} OR signer_user_id=${u}) ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_verifications WHERE (flight_user_id=${u} OR signer_user_id=${u}) AND id=ANY(${ids}::bigint[])`},
  {name:"flight_verification_history",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM flight_verification_history WHERE (flight_user_id=${u} OR signer_user_id=${u}) ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_verification_history WHERE (flight_user_id=${u} OR signer_user_id=${u}) AND id=ANY(${ids}::bigint[])`},
  {name:"connection_audit_log",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM connection_audit_log WHERE (actor_user_id=${u} OR subject_user_id=${u}) ORDER BY id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM connection_audit_log WHERE (actor_user_id=${u} OR subject_user_id=${u}) AND id=ANY(${ids}::bigint[])`},
  {name:"flight_expenses",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM flight_expenses WHERE user_id=${u} ORDER BY flight_id,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_expenses WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"spl_recency_evidence",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM spl_recency_evidence WHERE user_id=${u} ORDER BY evidence_date,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM spl_recency_evidence WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"helicopter_recency_evidence",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM helicopter_recency_evidence WHERE user_id=${u} ORDER BY helicopter_type,evidence_date,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM helicopter_recency_evidence WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"bpl_recency_evidence",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM bpl_recency_evidence WHERE user_id=${u} ORDER BY balloon_class,balloon_group,evidence_date,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM bpl_recency_evidence WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"voided_certified_flights",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version,COALESCE(pg_column_size(flight_snapshot),0) stored_bytes FROM voided_certified_flights WHERE user_id=${u} ORDER BY voided_at,id`,
    page:(u,ids)=>sql`SELECT id,user_id,original_flight_id,record_revision,certification_hash,certification_version,certified_at,certified_by_user_id,flight_snapshot,flight_snapshot_sha256,archive_version,voided_at,voided_by_user_id,void_reason,operation_token,xmin::text backup_row_version FROM voided_certified_flights WHERE user_id=${u} AND id=ANY(${ids}::bigint[])`},
  {name:"voided_flight_certified_revisions",
    index:u=>sql`SELECT r.id::text row_id,r.xmin::text row_version,COALESCE(pg_column_size(r.snapshot_data),0) stored_bytes FROM voided_flight_certified_revisions r JOIN voided_certified_flights v ON v.id=r.voided_flight_id WHERE v.user_id=${u} ORDER BY r.voided_flight_id,r.revision_number,r.id`,
    page:(u,ids)=>sql`SELECT r.*,r.xmin::text backup_row_version FROM voided_flight_certified_revisions r JOIN voided_certified_flights v ON v.id=r.voided_flight_id WHERE v.user_id=${u} AND r.id=ANY(${ids}::bigint[])`},
  {name:"voided_flight_verifications",
    index:u=>sql`SELECT x.id::text row_id,x.xmin::text row_version,COALESCE(pg_column_size(x.credential_snapshot),0)+COALESCE(pg_column_size(x.source_data),0) stored_bytes FROM voided_flight_verifications x JOIN voided_certified_flights v ON v.id=x.voided_flight_id WHERE v.user_id=${u} ORDER BY x.voided_flight_id,x.record_revision,x.id`,
    page:(u,ids)=>sql`SELECT x.*,x.xmin::text backup_row_version FROM voided_flight_verifications x JOIN voided_certified_flights v ON v.id=x.voided_flight_id WHERE v.user_id=${u} AND x.id=ANY(${ids}::bigint[])`},
  {name:"voided_flight_archive_items",
    index:u=>sql`SELECT a.id::text row_id,a.xmin::text row_version,COALESCE(pg_column_size(a.source_data),0) stored_bytes FROM voided_flight_archive_items a JOIN voided_certified_flights v ON v.id=a.voided_flight_id WHERE v.user_id=${u} ORDER BY a.voided_flight_id,a.item_kind,a.id`,
    page:(u,ids)=>sql`SELECT a.*,a.xmin::text backup_row_version FROM voided_flight_archive_items a JOIN voided_certified_flights v ON v.id=a.voided_flight_id WHERE v.user_id=${u} AND a.id=ANY(${ids}::bigint[])`},
  {name:"flight_source_provenance",
    index:u=>sql`SELECT id::text row_id,xmin::text row_version FROM flight_source_provenance WHERE participant_user_id=${u} ORDER BY participant_flight_id,id`,
    page:(u,ids)=>sql`SELECT *,xmin::text backup_row_version FROM flight_source_provenance WHERE participant_user_id=${u} AND id=ANY(${ids}::bigint[])`},
];

/** The account changed while its backup was being read, so the file would not have been consistent. */
export class BackupChangedError extends Error{constructor(){super("Your account data changed while the backup was being created. Please try again.")}}

function pageSizes(rows:IndexRow[]):number[]{
  const sizes:number[]=[];let count=0,bytes=0;
  for(const row of rows){
    const size=ROW_BYTES+STORED_TO_TEXT*Number(row.stored_bytes??0);
    if(count&&(count===PAGE_ROWS||bytes+size>PAGE_BYTES)){sizes.push(count);count=0;bytes=0}
    count++;bytes+=size;
  }
  if(count)sizes.push(count);
  return sizes;
}

async function* readPages(userId:number,section:Section,rows:IndexRow[],signal?:AbortSignal):AsyncGenerator<BackupRow[]>{
  let start=0;
  for(const size of pageSizes(rows)){
    const wanted=rows.slice(start,start+=size);
    const found=new Map((await run(()=>section.page(userId,`{${wanted.map(row=>row.row_id).join(",")}}`),signal) as BackupRow[]).map(row=>[String(row.id),row]));
    yield wanted.map(({row_id,row_version})=>{
      const row=found.get(row_id);
      if(!row)throw new BackupChangedError();
      const{backup_row_version,...data}=row;
      if(!section.mutable&&backup_row_version!==row_version)throw new BackupChangedError();
      return data;
    });
  }
}

export type AccountBackup={version:number;exportedAt:string;counts:Record<string,number>;text:AsyncGenerator<string,string>};

/**
 * Opens the pilot's backup. One consistent snapshot fixes which rows it holds and in which version; `text`
 * then reads and yields them page by page, so memory does not grow with the size of the records. It throws
 * BackupChangedError if a row changed after the snapshot, and returns the payload digest at the end.
 */
export async function openAccountBackup(userId:number,signal?:AbortSignal):Promise<AccountBackup>{
  await Promise.all([ensureDatabaseOptimizations(),ensureV162Schema(),ensureV163Schema(),ensureV164Schema(),ensureV165Schema(),ensureV166Schema()]);
  const seal=(digest:string)=>({algorithm:"SHA-256",payload_sha256:digest,signature_version:1,server_signature:signPortableBackup(BACKUP_VERSION,userId,digest)});
  seal("0".repeat(64)); // A missing signing key must fail here, not at the end of a download.
  const [user,settings,...indexes]=await sql.transaction([
    sql`SELECT id,email,display_name,slug,role,created_at,updated_at FROM users WHERE id=${userId}`,
    sql`SELECT * FROM user_settings WHERE user_id=${userId}`,
    ...BACKUP_SECTIONS.flatMap(section=>"index" in section?[section.index(userId)]:[]),
  ],{isolationLevel:"RepeatableRead",readOnly:true,...(signal?{fetchOptions:{signal}}:{})}) as Array<BackupRow[]>;
  const sections=BACKUP_SECTIONS.map((section):BackupStreamSection=>{
    if(!("index" in section))return{name:section.name,count:settings.length,pages:async function*(){yield settings}};
    const rows=indexes.shift() as IndexRow[];
    return{name:section.name,count:rows.length,pages:()=>readPages(userId,section,rows,signal)};
  });
  const counts=Object.fromEntries(sections.map(section=>[section.name,section.count])),exportedAt=new Date().toISOString();
  const head={format:"pilot-logbook-portable",version:BACKUP_VERSION,schema_version:DATABASE_SCHEMA_VERSION,exported_at:exportedAt,profile:user[0]??{},counts};
  return{version:BACKUP_VERSION,exportedAt,counts,text:writePortableBackup(head,sections,seal)};
}
