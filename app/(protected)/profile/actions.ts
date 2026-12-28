"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/require-user";
import { hashPassword,verifyPassword } from "@/lib/auth/password";
import { newPasswordError } from "@/lib/auth/password-rules";
import { revokeOtherSessions,revokeSession } from "@/lib/auth/session";
import { clearLoginAttempts,passwordChangeHash,recordAuthEvent,reserveLoginAttempt } from "@/lib/auth/security";
import { sql } from "@/lib/db";
import { licenceProfileMap,parsePilotPreferences } from "@/lib/logbook-print";
import { saveAccountSettingsIfCurrent,updatePreferences } from "@/lib/data/user-preferences";
import { addOnce,alreadyListed,alreadySaved } from "@/lib/data/add-once";
import { formVersion,staleRecord,type FormResult } from "@/lib/form-result";
import { refreshRecencySnapshot } from "@/lib/recency-service";
import { normalizeSaveableTimeZone } from "@/lib/calendar-date";
import { supportedIsoCurrency } from "@/lib/iso4217-currency-registry";
import { validIsoDate } from "@/lib/rate-history";
import { eraseAccountForPrivacy,revokeAccountPublicShares } from "@/lib/privacy-account";
import { eraseTrainingDataForAccount,trainingErasureRequired } from "@/lib/training-privacy";

const s=(f:FormData,k:string)=>String(f.get(k)??"").trim();
const licenceScope=(value:string)=>["EASA","ULL","OTHER"].includes(value.toUpperCase())?value.toUpperCase():"EASA";

const refresh=()=>{revalidatePath("/profile");revalidatePath("/credentials");revalidatePath("/print");revalidatePath("/data");};
const validityMode=(f:FormData)=>{const mode=s(f,"validity_mode");return mode==="unlimited"||mode==="recency"?mode:"date"};
const licenceError=(f:FormData,type:string,number:string,mode:string)=>!type?"Enter the licence type.":!number?"Enter the licence number.":dateError(f,mode);
const ratingError=(f:FormData,type:string,mode:string)=>!type?"Enter the rating or certificate type.":dateError(f,mode);
const VALIDITY_NAMES:Record<string,string>={unlimited:"Unlimited",date:"Expiry date",recency:"Recency"};
/** A date that the chosen validity would not store is refused, never dropped. */
const contradictingDate=(f:FormData,mode:string)=>{for(const[name,label,owner]of[["valid_until","Valid until","date"],["recency_until","Recency until","recency"]])if(mode!==owner&&s(f,name))return`You entered a “${label}” date, but Validity is set to “${VALIDITY_NAMES[mode]}”. Set Validity to “${VALIDITY_NAMES[owner]}” to save the date, or clear it. Nothing was saved.`;return""};
const dateError=(f:FormData,mode:string)=>{const contradiction=contradictingDate(f,mode);if(contradiction)return contradiction;const name=mode==="date"?"valid_until":mode==="recency"?"recency_until":"",value=name?s(f,name):"";return value&&!validIsoDate(value)?"Enter a valid date.":""};
const pilotMarker=(id:number)=>`FLYTALLY-PILOT-LICENCE:${id}`;

async function syncPilotLicenceIdentity(userId:number,licenceId:number,input:{type:string;number:string;scope:string;address:string;mode:string;validUntil:string;recencyUntil:string}){
  const expiry=input.mode==="unlimited"?"9999-12-31":input.mode==="recency"?(input.recencyUntil||"9999-12-31"):(input.validUntil||"9999-12-31"),marker=pilotMarker(licenceId);
  const existing=await sql`SELECT id FROM user_expiries WHERE user_id=${userId} AND category='Licence' AND note=${marker} LIMIT 1` as Array<{id:number|string}>;
  let expiryId=Number(existing[0]?.id)||0;
  if(expiryId){await sql`UPDATE user_expiries SET label=${input.type},expiry_date=${expiry},warning_days=30,active=1,updated_at=NOW() WHERE id=${expiryId} AND user_id=${userId}`}
  else{const created=await sql`INSERT INTO user_expiries(user_id,category,label,expiry_date,warning_days,note,active,created_at,updated_at) VALUES(${userId},'Licence',${input.type},${expiry},30,${marker},1,NOW(),NOW()) RETURNING id` as Array<{id:number|string}>;expiryId=Number(created[0]?.id)||0}
  if(!expiryId)return;
  const profile={scope:licenceScope(input.scope),number:input.number,address:input.address};
  await updatePreferences(userId,preferences=>({...preferences,licence_profiles:{...licenceProfileMap(preferences),[String(expiryId)]:profile,[`pilot-${licenceId}`]:profile}}));
}

export async function saveAccountSettings(f:FormData):Promise<FormResult>{
  const {userId}=await requireUser(),displayName=s(f,"display_name");if(!displayName)return{error:"Enter your name."};
  const timezone=normalizeSaveableTimeZone(s(f,"timezone"));if(!timezone)return{error:"Enter a valid named time zone, for example Europe/Prague or UTC. Numeric offsets such as +02:00 are not supported."};
  const currency=supportedIsoCurrency(s(f,"currency"))?.code;if(!currency)return{error:"Select a valid currency before saving. Existing prices are not converted."};
  const result=await saveAccountSettingsIfCurrent(userId,formVersion(f),{displayName,timezone,currency,homeAirport:s(f,"home_airport").toUpperCase(),defaultRole:s(f,"default_role")||"PIC",defaultEvidence:s(f,"default_evidence")||"ULL"});
  if(!result.saved)return staleRecord("settings page");
  refresh();revalidatePath("/dashboard");return{success:"Settings saved.",version:result.version};
}

export async function toggleExpiry(f:FormData){const {userId}=await requireUser();await sql`UPDATE user_expiries SET active=CASE WHEN active=1 THEN 0 ELSE 1 END,updated_at=NOW() WHERE id=${Number(s(f,"id"))} AND user_id=${userId}`;refresh();}
export async function deleteExpiry(f:FormData){const {userId}=await requireUser(),id=Number(s(f,"id"));if(!id)return;await sql`DELETE FROM user_expiries WHERE id=${id} AND user_id=${userId}`;await updatePreferences(userId,preferences=>{const profiles={...licenceProfileMap(preferences)};delete profiles[String(id)];return{...preferences,licence_profiles:profiles}});refresh();}

export async function addPilotLicence(f:FormData):Promise<FormResult>{
  const{userId}=await requireUser(),type=s(f,"licence_type").toUpperCase().slice(0,60),number=s(f,"licence_number").slice(0,100),mode=validityMode(f),invalid=licenceError(f,type,number,mode);if(invalid)return{error:invalid};
  const validUntil=mode==="date"?s(f,"valid_until")||"": "",recencyUntil=mode==="recency"?s(f,"recency_until")||"":"";
  const authority=s(f,"authority").slice(0,100),country=s(f,"country").toUpperCase().slice(0,3),scope=s(f,"logbook_scope")||(/ULL/.test(type)?"ULL":"EASA"),address=s(f,"holder_address").slice(0,500),identity={type,number,scope,address,mode,validUntil,recencyUntil};
  // Adding never changes a licence that is in the list. Only an archived one with this number comes back with the new values.
  const rows=await sql`INSERT INTO pilot_licences(user_id,licence_type,licence_number,authority,country,validity_mode,valid_until,recency_until) VALUES(${userId},${type},${number},${authority},${country},${mode},${validUntil||null},${recencyUntil||null}) ON CONFLICT(user_id,licence_type,licence_number) DO UPDATE SET authority=EXCLUDED.authority,country=EXCLUDED.country,validity_mode=EXCLUDED.validity_mode,valid_until=EXCLUDED.valid_until,recency_until=EXCLUDED.recency_until,active=TRUE,updated_at=NOW() WHERE pilot_licences.active IS NOT TRUE RETURNING id` as Array<{id:number|string}>;
  if(!rows[0]){
    const known=(await sql`SELECT l.id,(l.authority=${authority} AND l.country=${country} AND l.validity_mode=${mode} AND l.valid_until IS NOT DISTINCT FROM ${validUntil||null}::date AND l.recency_until IS NOT DISTINCT FROM ${recencyUntil||null}::date) same,s.preferences_json FROM pilot_licences l LEFT JOIN user_settings s ON s.user_id=l.user_id WHERE l.user_id=${userId} AND l.licence_type=${type} AND l.licence_number=${number}` as Array<{id:number|string;same:boolean;preferences_json:unknown}>)[0],profile=known?licenceProfileMap(parsePilotPreferences(known.preferences_json))[`pilot-${known.id}`]:undefined;
    if(!known?.same||profile&&(String(profile.scope??"")!==licenceScope(scope)||String(profile.address??"")!==address))return alreadyListed(`${type} ${number}`,"/credentials?view=licences","licences");
    // The first save may have stopped before it stored the holder details.
    if(!profile)await syncPilotLicenceIdentity(userId,Number(known.id),identity);
    refresh();return alreadySaved("/credentials?view=licences","licences");
  }
  await syncPilotLicenceIdentity(userId,Number(rows[0].id),identity);refresh();return{success:"Licence saved."};
}

export async function savePilotLicence(f:FormData):Promise<FormResult>{
  const{userId}=await requireUser(),licenceId=Number(s(f,"id")),type=s(f,"licence_type").toUpperCase().slice(0,60),number=s(f,"licence_number").slice(0,100),mode=validityMode(f),invalid=!licenceId?"Invalid licence.":licenceError(f,type,number,mode),version=formVersion(f);if(invalid)return{error:invalid};
  const validUntil=mode==="date"?s(f,"valid_until")||"":"",recencyUntil=mode==="recency"?s(f,"recency_until")||"":"";
  const rows=await sql`UPDATE pilot_licences SET licence_type=${type},licence_number=${number},authority=${s(f,"authority").slice(0,100)},country=${s(f,"country").toUpperCase().slice(0,3)},validity_mode=${mode},valid_until=${validUntil||null},recency_until=${recencyUntil||null},active=TRUE,updated_at=NOW() WHERE id=${licenceId} AND user_id=${userId} AND xmin::text=${version} RETURNING id,xmin::text row_xmin` as Array<{id:number|string;row_xmin:string}>;
  if(!rows[0])return staleRecord("licence");
  await syncPilotLicenceIdentity(userId,licenceId,{type,number,scope:s(f,"logbook_scope")||(/ULL/.test(type)?"ULL":"EASA"),address:s(f,"holder_address").slice(0,500),mode,validUntil,recencyUntil});refresh();return{success:"Licence saved.",version:rows[0].row_xmin};
}

export async function addQualification(f:FormData):Promise<FormResult>{
  const{userId}=await requireUser(),licenceId=Number(s(f,"licence_id")),type=s(f,"qualification_type").toUpperCase().slice(0,60),mode=validityMode(f),invalid=!licenceId?"Choose the licence this rating belongs to.":ratingError(f,type,mode);if(invalid)return{error:invalid};
  const reference=s(f,"certificate_reference").slice(0,100),validUntil=mode==="date"?s(f,"valid_until")||null:null,recencyUntil=mode==="recency"?s(f,"recency_until")||null:null;
  // Adding never changes a rating that is in the list. Only an archived one comes back with the new values.
  const rows=await sql`INSERT INTO pilot_qualifications(licence_id,user_id,qualification_type,certificate_reference,validity_mode,valid_until,recency_until) SELECT id,${userId}::bigint,${type}::text,${reference}::text,${mode}::text,${validUntil}::date,${recencyUntil}::date FROM pilot_licences WHERE id=${licenceId} AND user_id=${userId} ON CONFLICT(licence_id,qualification_type,certificate_reference) DO UPDATE SET validity_mode=EXCLUDED.validity_mode,valid_until=EXCLUDED.valid_until,recency_until=EXCLUDED.recency_until,active=TRUE,updated_at=NOW() WHERE pilot_qualifications.active IS NOT TRUE RETURNING id` as Array<{id:number|string}>;
  if(!rows[0]){
    const known=(await sql`SELECT (validity_mode=${mode} AND valid_until IS NOT DISTINCT FROM ${validUntil}::date AND recency_until IS NOT DISTINCT FROM ${recencyUntil}::date) same FROM pilot_qualifications WHERE licence_id=${licenceId} AND user_id=${userId} AND qualification_type=${type} AND certificate_reference=${reference}` as Array<{same:boolean}>)[0];
    if(!known)return{error:"The licence for this rating was not found. Nothing was saved."};
    if(!known.same)return alreadyListed(`${type}${reference?` ${reference}`:""}`,"/credentials?view=licences","ratings");
  }
  await refreshRecencySnapshot(userId);refresh();return rows[0]?{success:"Rating saved."}:alreadySaved("/credentials?view=licences","ratings");
}
export async function saveQualification(f:FormData):Promise<FormResult>{const{userId}=await requireUser(),qualificationId=Number(s(f,"id")),type=s(f,"qualification_type").toUpperCase().slice(0,60),mode=validityMode(f),invalid=!qualificationId?"Invalid rating.":ratingError(f,type,mode),version=formVersion(f);if(invalid)return{error:invalid};const rows=await sql`UPDATE pilot_qualifications SET qualification_type=${type},certificate_reference=${s(f,"certificate_reference").slice(0,100)},validity_mode=${mode},valid_until=${mode==="date"?s(f,"valid_until")||null:null},recency_until=${mode==="recency"?s(f,"recency_until")||null:null},active=TRUE,updated_at=NOW() WHERE id=${qualificationId} AND user_id=${userId} AND COALESCE(record_kind,'')<>'aircraft_training' AND xmin::text=${version} RETURNING xmin::text row_xmin` as Array<{row_xmin:string}>;if(!rows[0])return staleRecord("rating");await refreshRecencySnapshot(userId);refresh();return{success:"Rating saved.",version:rows[0].row_xmin}}
export async function archivePilotCredential(f:FormData){const{userId}=await requireUser(),id=Number(s(f,"id")),kind=s(f,"kind");if(!id)return;if(kind==="licence"){await sql`UPDATE pilot_licences SET active=FALSE,updated_at=NOW() WHERE id=${id} AND user_id=${userId}`;await sql`UPDATE user_expiries SET active=0,updated_at=NOW() WHERE user_id=${userId} AND category='Licence' AND note=${pilotMarker(id)}`}else await sql`UPDATE pilot_qualifications SET active=FALSE,updated_at=NOW() WHERE id=${id} AND user_id=${userId}`;await refreshRecencySnapshot(userId);refresh()}

function documentPayload(f:FormData,mode:string){return JSON.stringify({kind:"flytally_document",number:s(f,"document_number").slice(0,100),authority:s(f,"authority").slice(0,120),issuedDate:s(f,"issued_date").slice(0,10),detail:s(f,"detail").slice(0,120),validityMode:mode,note:s(f,"document_note").slice(0,1000)})}
export async function addDocumentCredential(f:FormData):Promise<FormResult>{
  const{userId}=await requireUser(),preset=s(f,"document_type").slice(0,100),custom=s(f,"custom_label").slice(0,100),label=(custom||preset||"Document"),mode=validityMode(f),expiry=mode==="unlimited"?"9999-12-31":s(f,"valid_until"),contradiction=contradictingDate(f,mode);if(contradiction)return{error:contradiction};if(!expiry)return{error:"Enter the date this document is valid until, or mark it as unlimited."};
  const warningDays=Math.max(1,Number(s(f,"warning_days"))||30),note=documentPayload(f,mode);
  const added=await addOnce(userId,sql`WITH added AS(
      INSERT INTO user_expiries(user_id,category,label,expiry_date,warning_days,note,active,created_at,updated_at)
      SELECT ${userId}::bigint,'Document',${label}::text,${expiry}::date,${warningDays}::integer,${note}::text,1,NOW(),NOW()
      WHERE NOT EXISTS(SELECT 1 FROM user_expiries e WHERE e.user_id=${userId} AND e.category='Document' AND e.active=1 AND e.label=${label} AND e.expiry_date=${expiry}::date AND e.warning_days=${warningDays} AND e.note=${note})
      RETURNING id
    ) SELECT COUNT(*)::int added FROM added`);
  refresh();return added?{success:"Document saved."}:alreadySaved("/credentials?view=documents","documents");
}
export async function saveDocumentCredential(f:FormData):Promise<FormResult>{
  const{userId}=await requireUser(),id=Number(s(f,"id")),label=s(f,"label").slice(0,100),mode=validityMode(f),expiry=mode==="unlimited"?"9999-12-31":s(f,"valid_until"),version=formVersion(f);if(!id)return{error:"Invalid document."};if(!label)return{error:"Enter the document name."};const contradiction=contradictingDate(f,mode);if(contradiction)return{error:contradiction};if(!expiry)return{error:"Enter the date this document is valid until, or mark it as unlimited."};
  const rows=await sql`UPDATE user_expiries SET category='Document',label=${label},expiry_date=${expiry||"9999-12-31"},warning_days=${Math.max(1,Number(s(f,"warning_days"))||30)},note=${documentPayload(f,mode)},active=1,updated_at=NOW() WHERE id=${id} AND user_id=${userId} AND xmin::text=${version} RETURNING xmin::text row_xmin` as Array<{row_xmin:string}>;if(!rows[0])return staleRecord("document");refresh();return{success:"Document saved.",version:rows[0].row_xmin};
}

export type ChangePasswordState={error?:string;success?:string};
export async function changePassword(_:ChangePasswordState,f:FormData):Promise<ChangePasswordState>{
  const session=await requireUser(),raw=(key:string)=>String(f.get(key)??""),next=raw("new_password"),invalid=newPasswordError(next,raw("confirm_password"));
  if(invalid)return{error:invalid};
  const attempts=passwordChangeHash(session.userId,session.sessionId);
  if(!await reserveLoginAttempt(attempts,attempts))return{error:"Too many incorrect attempts. Wait 15 minutes, then try again."};
  const rows=await sql`SELECT password_hash FROM user_credentials WHERE user_id=${session.userId}` as Array<{password_hash:string}>;
  if(!rows[0]||!await verifyPassword(raw("current_password"),rows[0].password_hash))return{error:"Current password is incorrect."};
  const hash=await hashPassword(next);
  await sql`UPDATE user_credentials SET password_hash=${hash},updated_at=NOW() WHERE user_id=${session.userId}`;await clearLoginAttempts(attempts);
  await revokeOtherSessions(session.userId,session.sessionId);await recordAuthEvent(session.userId,"password_changed");revalidatePath("/profile");
  return{success:"Password changed. Your other devices have been signed out."};
}
export async function revokeDevice(f:FormData){const session=await requireUser();const id=s(f,"session_id");if(!id||id===session.sessionId)return;await revokeSession(session.userId,id);await recordAuthEvent(session.userId,"session_revoked");revalidatePath("/profile");}
export async function logoutOtherDevices(){const session=await requireUser();await revokeOtherSessions(session.userId,session.sessionId);await recordAuthEvent(session.userId,"other_sessions_revoked");revalidatePath("/profile");}
export async function disconnectGoogle(){const session=await requireUser();const credentials=await sql`SELECT 1 FROM user_credentials WHERE user_id=${session.userId} LIMIT 1`;if(!credentials[0])return;await sql`DELETE FROM auth_identities WHERE user_id=${session.userId} AND provider='google'`;await recordAuthEvent(session.userId,"google_disconnected");revalidatePath("/profile");}
export async function revokeAllPublicShares(){const session=await requireUser();await revokeAccountPublicShares(session.userId);revalidatePath("/profile");}
export async function deleteAccount(f:FormData){const session=await requireUser();if(s(f,"confirm")!=="DELETE MY ACCOUNT")return;try{if(await trainingErasureRequired(session.userId))await eraseTrainingDataForAccount(String(session.userId))}catch{redirect("/profile?view=privacy&privacyError=training-erasure")}await eraseAccountForPrivacy(session.userId);redirect("/login?signedOut=1")}
