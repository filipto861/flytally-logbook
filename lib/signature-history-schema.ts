export const SIGNATURE_HISTORY_MIGRATION_NAME="instructor signature history and removable shared copies";

/** Every trigger that schema v23 relies on, with the md5 of its function body (white space reduced to one space). */
const TRIGGERS:Readonly<Record<string,string>>={
  "flight_verifications.trg_flytally_record_verification_history":"fc0c2a0f506da593c11cacc191770c2e",
  "flight_verification_history.trg_flytally_protect_verification_history":"674d2eb7ddac7df75bdc27d8212e6a02",
  "deleted_flights.trg_flytally_guard_shared_copy_restore":"da51c23b122b231a13efeb3a3f060316",
  "flight_source_provenance.trg_logbook_protect_source_provenance":"93f12c4c9b80ddb9b0ed71ee3f636736",
};
export const SIGNATURE_HISTORY_TRIGGERS=Object.keys(TRIGGERS).map(name=>name.split(".")[1]);

/**
 * Migration 23 exists only as sql/migrations/v23-migrate.sql; the runtime never creates it. A registry row
 * alone is no evidence: without these triggers a signature or a revocation could be lost unnoticed.
 */
export function assertSignatureHistorySchema(migrationName:string,installed:ReadonlyArray<{name:string;fingerprint:string}>):void{
  const found=new Map(installed.map(row=>[row.name,row.fingerprint])),wrong=Object.entries(TRIGGERS).filter(([name,fingerprint])=>found.get(name)!==fingerprint).map(([name])=>name);
  if(migrationName!==SIGNATURE_HISTORY_MIGRATION_NAME||wrong.length)throw new Error(`Signature history schema v23 is registered but does not match the application${wrong.length?`: ${wrong.join(", ")}`:""}.`);
}
