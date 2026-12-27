import fs from "node:fs";

/** The reviewed DDL of flight_verification_history from v23-migrate.sql, for suites that build their own schema. */
export function signatureHistoryTable({withTrigger=false}={}){
  const source=fs.readFileSync(new URL("../../sql/migrations/v23-migrate.sql",import.meta.url),"utf8");
  const start=source.indexOf("CREATE TABLE IF NOT EXISTS public.flight_verification_history"),end=source.indexOf(withTrigger?"CREATE OR REPLACE FUNCTION public.flytally_protect_verification_history":"CREATE OR REPLACE FUNCTION public.flytally_record_verification_history");
  if(start<0||end<start)throw new Error("The history table was not found in v23-migrate.sql");
  return source.slice(start,end).replaceAll("public.","");
}
/** Scale data: every signature is in the history, and every tenth was revoked once before it was given again. */
export const SIGNATURE_HISTORY_ROWS=`INSERT INTO flight_verification_history(verification_id,flight_id,flight_user_id,signer_user_id,verification_role,record_revision,flight_hash,payload_hash,credential_snapshot,server_signature,status,signed_at,revoked_at,revocation_reason,decision_note,origin)
  SELECT v.id,v.flight_id,v.flight_user_id,v.signer_user_id,v.verification_role,v.record_revision,v.flight_hash,v.flight_hash,v.credential_snapshot,'',state,v.signed_at,CASE WHEN state='revoked' THEN NOW() END,'','','recorded'
  FROM flight_verifications v CROSS JOIN unnest(ARRAY['revoked','signed']) state WHERE state='signed' OR v.id%10=0`;
