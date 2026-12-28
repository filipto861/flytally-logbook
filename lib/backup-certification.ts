import { verifyFlightCertification,verifyFstdCertification } from "./certification-integrity.ts";
import { verificationCryptographicStatus } from "./authority-verification.ts";
import type { BackupRow,PortableBackup } from "./portable-backup.ts";
import { voidedRevisionSnapshot } from "./voided-revision.ts";

const text=(value:unknown)=>String(value??"").trim();
const number=(value:unknown)=>Number(value||0);
const object=(value:unknown):BackupRow=>{
  if(value&&typeof value==="object"&&!Array.isArray(value))return value as BackupRow;
  if(typeof value==="string")try{const parsed=JSON.parse(value);if(parsed&&typeof parsed==="object"&&!Array.isArray(parsed))return parsed as BackupRow}catch{}
  throw new Error("A certified revision contains an invalid snapshot.");
};

function assertCompleteRevisionChain(parent:BackupRow,revisions:BackupRow[],kind:"flight"|"FSTD"){
  const current=Math.max(1,number(parent.record_revision)||1),numbers=revisions.map(row=>number(row.revision_number)).sort((a,b)=>a-b),expected=Array.from({length:Math.max(0,current-1)},(_,index)=>index+1);
  if(numbers.length!==expected.length||numbers.some((value,index)=>value!==expected[index]))throw new Error(`${kind} record ${String(parent.id??"?")} has an incomplete certified revision chain.`);
}

function assertVerificationEvidence(backup:PortableBackup,sourceUserId:number){
  const flights=new Map(backup.flights.map(row=>[String(row.id??""),row]));
  const revisionHashes=new Map(backup.flight_certified_revisions.map(row=>[`${String(row.flight_id??"")}|${number(row.revision_number)}`,text(row.certification_hash)]));
  for(const verification of backup.flight_verifications??[]){
    const verificationId=String(verification.id??"?"),status=text(verification.status).toLowerCase(),signature=text(verification.server_signature);
    if((status==="signed"||status==="revoked")&&!signature)throw new Error(`Flight verification ${verificationId} is ${status} but has no server signature.`);
    if(signature){const result=verificationCryptographicStatus(verification);if(result!=="verified")throw new Error(`Flight verification ${verificationId} failed HMAC verification (${result}).`)}
    if(number(verification.flight_user_id)!==sourceUserId)continue;
    const flightId=String(verification.flight_id??""),flight=flights.get(flightId);if(!flight)throw new Error(`Flight verification ${verificationId} refers to a missing owned flight.`);
    const revision=Math.max(1,number(verification.record_revision)||1),currentRevision=Math.max(1,number(flight.record_revision)||1);
    const expectedHash=revision===currentRevision?text(flight.certification_hash):revisionHashes.get(`${flightId}|${revision}`)||"";
    if(!expectedHash||text(verification.flight_hash)!==expectedHash)throw new Error(`Flight verification ${verificationId} is not bound to the stored certification fingerprint for revision ${revision}.`);
  }
}

/** Entries outlive their flight, so each one is checked against its own server signature and not against the flight. */
function assertVerificationHistory(backup:PortableBackup){
  for(const entry of backup.flight_verification_history??[]){
    const id=String(entry.id??"?"),status=text(entry.status).toLowerCase(),signature=text(entry.server_signature);
    if((status==="signed"||status==="revoked")&&!signature)throw new Error(`Signature history entry ${id} is ${status} but has no server signature.`);
    if(signature){const result=verificationCryptographicStatus(entry);if(result!=="verified")throw new Error(`Signature history entry ${id} failed HMAC verification (${result}).`)}
  }
}

function assertVoidedCertificationEvidence(backup:PortableBackup,sourceUserId:number){
  if(Number(backup.version)<13)return;
  for(const tombstone of backup.voided_certified_flights??[]){
    const id=String(tombstone.id??"?"),snapshot=object(tombstone.flight_snapshot),revision=Math.max(1,number(tombstone.record_revision)||1);
    if(number(snapshot.id)!==number(tombstone.original_flight_id)||number(snapshot.user_id)!==sourceUserId||Math.max(1,number(snapshot.record_revision)||1)!==revision)throw new Error(`Voided certified flight ${id} does not match its protected snapshot identity.`);
    const candidate={...snapshot,certification_hash:text(tombstone.certification_hash),certification_version:number(tombstone.certification_version)||1};
    const result=verifyFlightCertification(candidate,sourceUserId);if(result.status!=="verified")throw new Error(`Voided certified flight ${id} failed fingerprint verification (${result.status}).`);
  }
  for(const revision of backup.voided_flight_certified_revisions??[]){
    const id=String(revision.id??"?"),snapshot=voidedRevisionSnapshot(revision,(backup.voided_certified_flights??[]).find(row=>String(row.id??"")===String(revision.voided_flight_id??"")));
    if(!snapshot||number(snapshot.user_id)!==sourceUserId)throw new Error(`Voided certified revision ${id} does not match its protected snapshot identity.`);
    const candidate={...snapshot,certification_hash:text(revision.certification_hash),certification_version:number(revision.certification_version)||1};
    const result=verifyFlightCertification(candidate,sourceUserId);if(result.status!=="verified")throw new Error(`Voided certified revision ${id} failed fingerprint verification (${result.status}).`);
  }
  for(const archived of backup.voided_flight_verifications??[]){
    const id=String(archived.id??"?"),source=object(archived.source_data);
    for(const [archiveField,sourceField] of [["source_verification_id","id"],["record_revision","record_revision"],["verification_role","verification_role"],["status","status"],["flight_hash","flight_hash"],["payload_hash","payload_hash"],["server_signature","server_signature"]] as const){
      if(String(archived[archiveField]??"")!==String(source[sourceField]??""))throw new Error(`Voided verification ${id} does not match its protected source evidence.`);
    }
    const status=text(archived.status).toLowerCase(),signature=text(archived.server_signature);
    if((status==="signed"||status==="revoked")&&!signature)throw new Error(`Voided verification ${id} is ${status} but has no server signature.`);
    if(signature){const result=verificationCryptographicStatus(source);if(result!=="verified")throw new Error(`Voided verification ${id} failed HMAC verification (${result}).`)}
  }
}

export type BackupCertificationSummary={certifiedFlights:number;flightRevisions:number;certifiedFstd:number;fstdRevisions:number};

export function validateBackupCertificationHistory(backup:PortableBackup,currentUserId:number):BackupCertificationSummary{
  const sourceUserId=number(backup.profile?.id);
  if(!Number.isSafeInteger(sourceUserId)||sourceUserId<=0)throw new Error("Backup profile has no valid source account identifier.");
  if(sourceUserId!==currentUserId)throw new Error("Version 6 backups with certification history are account-bound and can only be restored to the original FlyTally account.");
  const flightRevisionMap=new Map<string,BackupRow[]>();for(const revision of backup.flight_certified_revisions){const key=String(revision.flight_id??""),items=flightRevisionMap.get(key)??[];items.push(revision);flightRevisionMap.set(key,items)}
  const fstdRevisionMap=new Map<string,BackupRow[]>();for(const revision of backup.fstd_certified_revisions){const key=String(revision.fstd_session_id??""),items=fstdRevisionMap.get(key)??[];items.push(revision);fstdRevisionMap.set(key,items)}
  let certifiedFlights=0,certifiedFstd=0;
  for(const flight of backup.flights){const revisions=flightRevisionMap.get(String(flight.id??""))??[];assertCompleteRevisionChain(flight,revisions,"flight");const certified=Boolean(text(flight.certified_at)),hash=text(flight.certification_hash);if(certified){certifiedFlights++;const result=verifyFlightCertification(flight,sourceUserId);if(result.status!=="verified")throw new Error(`Certified flight ${String(flight.id??"?")} failed fingerprint verification (${result.status}).`)}else if(hash)throw new Error(`Flight ${String(flight.id??"?")} is not certified but still contains a certification fingerprint.`);for(const revision of revisions){const snapshot=object(revision.snapshot_data),revisionNumber=number(revision.revision_number);if(number(snapshot.id)!==number(flight.id)||number(snapshot.user_id)!==sourceUserId||number(snapshot.record_revision||1)!==revisionNumber)throw new Error(`Flight ${String(flight.id??"?")} revision ${revisionNumber} does not match its archived snapshot identity.`);const candidate={...snapshot,certification_hash:text(revision.certification_hash),certification_version:number(revision.certification_version)||1};const result=verifyFlightCertification(candidate,sourceUserId);if(result.status!=="verified")throw new Error(`Flight ${String(flight.id??"?")} revision ${revisionNumber} failed fingerprint verification (${result.status}).`)}}
  for(const session of backup.fstd_sessions){const revisions=fstdRevisionMap.get(String(session.id??""))??[];assertCompleteRevisionChain(session,revisions,"FSTD");const certified=Boolean(text(session.certified_at)),hash=text(session.certification_hash);if(certified){certifiedFstd++;const result=verifyFstdCertification(session,sourceUserId);if(result.status!=="verified")throw new Error(`Certified FSTD session ${String(session.id??"?")} failed fingerprint verification (${result.status}).`)}else if(hash)throw new Error(`FSTD session ${String(session.id??"?")} is not certified but still contains a certification fingerprint.`);for(const revision of revisions){const snapshot=object(revision.snapshot_data),revisionNumber=number(revision.revision_number);if(number(snapshot.id)!==number(session.id)||number(snapshot.user_id)!==sourceUserId||number(snapshot.record_revision||1)!==revisionNumber)throw new Error(`FSTD session ${String(session.id??"?")} revision ${revisionNumber} does not match its archived snapshot identity.`);const candidate={...snapshot,certification_hash:text(revision.certification_hash),certification_version:number(revision.certification_version)||1};const result=verifyFstdCertification(candidate,sourceUserId);if(result.status!=="verified")throw new Error(`FSTD session ${String(session.id??"?")} revision ${revisionNumber} failed fingerprint verification (${result.status}).`)}}
  assertVerificationEvidence(backup,sourceUserId);assertVerificationHistory(backup);assertVoidedCertificationEvidence(backup,sourceUserId);
  return{certifiedFlights,flightRevisions:backup.flight_certified_revisions.length,certifiedFstd,fstdRevisions:backup.fstd_certified_revisions.length};
}
