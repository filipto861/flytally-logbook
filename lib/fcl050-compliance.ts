import { resolveRegulatoryAircraftCategory } from "./aircraft-category.ts";
import { allocatedFunctionTimes,formatEasaDuration,ULL_BLOCK_REQUIRED,ullBlockTimesMissing } from "./easa-logbook.ts";
import { landingsUnconfirmed,LANDINGS_REQUIRED_STORED,movementsUnconfirmed,MOVEMENTS_REQUIRED_STORED } from "./entry-counts.ts";
import { PILOT_FLYING_REQUIRED_STORED,pilotFlyingUnconfirmed,type PilotFlyingConfirmation } from "./pilot-flying.ts";
import { isAuxiliaryLogbookRole,pilotInCommandName } from "./logbook-print.ts";
import { roleRequiresMultiPilotOperation } from "./professional-context.ts";
import { isSelfPicRole,SAME_NAME_HINT,samePilotName } from "./role-crew.ts";
import { aircraftContextRepairable } from "./flight-aircraft-context-authority.ts";

export type ComplianceSeverity="error"|"warning";
export type ComplianceIssue={code:string;field:string;message:string;severity:ComplianceSeverity};

const text=(value:unknown)=>String(value??"").trim();
const upper=(value:unknown)=>text(value).toUpperCase();
const number=(value:unknown)=>Math.max(0,Math.round(Number(value)||0));
const validDate=(value:unknown)=>/^\d{4}-\d{2}-\d{2}$/.test(text(value));
const validTime=(value:unknown)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(text(value));
const duration=(start:unknown,end:unknown)=>{if(!validTime(start)||!validTime(end))return 0;const a=Number(text(start).slice(0,2))*60+Number(text(start).slice(3)),b=Number(text(end).slice(0,2))*60+Number(text(end).slice(3));return(b-a+1440)%1440};
const issue=(code:string,field:string,message:string,severity:ComplianceSeverity="error"):ComplianceIssue=>({code,field,message,severity});

/**
 * The pilot cannot be the PIC in a role such as CO-PILOT or DUAL. Sealed records are left alone.
 * A connected actual PIC (`connected_pic_user_id`) is identified by the account, so the name proves nothing there.
 */
function selfAsPicIssue(row:Record<string,unknown>,pilotName:string):ComplianceIssue[]{
  const role=upper(row.role),pic=pilotInCommandName(row,pilotName);
  if(row.certified_at||isSelfPicRole(role)||!pic||number(row.connected_pic_user_id)>0)return[];
  if(!samePilotName(pic,pilotName)&&upper(pic)!=="SELF")return[];
  return[issue("pic_is_self","commander",`Your own name is recorded as PIC, but you cannot be the PIC in the role ${role||"recorded here"}. Enter the name of the actual PIC. ${SAME_NAME_HINT}`)];
}

/** In the roles PIC and SOLO the pilot is the PIC, so the record cannot name somebody else as commander. */
function foreignCommanderIssue(row:Record<string,unknown>,pilotName:string):ComplianceIssue[]{
  const role=upper(row.role),commander=text(row.commander);
  if(row.certified_at||!["PIC","SOLO"].includes(role)||!commander||upper(commander)==="SELF"||samePilotName(commander,pilotName))return[];
  return[issue("commander_not_self","commander",`The role ${role} means that you were the PIC, but ${commander} is recorded as commander. Enter your name as it is in your profile, or choose the role you had on this flight.`)];
}

/**
 * Class OTHER has no category that FlyTally can apply rules for. A correction keeps the context its
 * original was certified with, because editing cannot change it, so only new certifications are refused.
 */
function unsupportedClassIssue(row:Record<string,unknown>):ComplianceIssue[]{
  if(!aircraftContextRepairable({aircraftClass:row.aircraft_class,certifiedAt:row.certified_at,recordRevision:row.record_revision}))return[];
  return[issue("aircraft_category","aircraft","A flight with aircraft class “Other” cannot be certified. Correct the class of this aircraft in the aircraft list, then open Logbook data and save this flight again.")];
}

const EASA_FUNCTIONS=["PIC","SOLO","SPIC","PICUS","CO-PILOT","CRUISE-RELIEF CO-PILOT","DUAL","FI","INSTRUCTOR","EXAMINER"];
const TEST_PATTERN=/\b(skill test|proficiency check|assessment of competence)\b/i;
const REVALIDATION_PATTERN=/\b(revalidation|lapl recency|fcl\.140\.a|recency flight|recency training|refresher training)\b/i;
const INSTRUMENT_TRAINING_PATTERN=/\b(instrument training|ir training|instrument rating training)\b/i;

export function fcl050FlightCompliance(row:Record<string,unknown>,pilotName=""):ComplianceIssue[]{
  if(upper(row.evidence)!=="EASA")return[];
  const issues:ComplianceIssue[]=[],role=upper(row.role),auxiliary=isAuxiliaryLogbookRole(role),block=number(row.block_minutes)||duration(row.off_block,row.on_block),task=text(row.task),note=text(row.note),remarks=[task,note].filter(Boolean).join(" · ");
  if(!validDate(row.date))issues.push(issue("date","date","A valid flight date is required."));
  if(!text(row.departure))issues.push(issue("departure","departure","Departure place is required."));
  if(!text(row.arrival))issues.push(issue("arrival","arrival","Arrival place is required."));
  if(!validTime(row.off_block))issues.push(issue("off_block","off_block","Departure time must be recorded in UTC."));
  if(!validTime(row.on_block))issues.push(issue("on_block","on_block","Arrival time must be recorded in UTC."));
  if(block<=0)issues.push(issue("flight_time","on_block","Total flight time must be greater than zero."));
  if(!text(row.registration))issues.push(issue("registration","registration","Aircraft registration is required."));
  if(!text(row.aircraft_make))issues.push(issue("aircraft_make","aircraft","Aircraft make is required for the FCL.050 aircraft identity."));
  if(!text(row.aircraft_model)&&!text(row.aircraft_type))issues.push(issue("aircraft_model","aircraft","Aircraft model is required for the FCL.050 aircraft identity."));
  if(!["SE","ME"].includes(upper(row.engine_type)))issues.push(issue("engine_type","engine_type","Select SE or ME."));
  if(!["SP","MP"].includes(upper(row.operation_type)))issues.push(issue("operation_type","operation_type","Select single-pilot or multi-pilot operation."));
  if(roleRequiresMultiPilotOperation(role)&&upper(row.operation_type)!=="MP")issues.push(issue("copilot_requires_mp","operation_type",`${role} time requires an explicitly recorded multi-pilot operation.`));
  if(auxiliary)issues.push(issue("non_creditable_role","role",`${role} is retained as a certified reference record but is excluded from creditable FCL.050 flight-time totals.`,"warning"));
  else if(!EASA_FUNCTIONS.includes(role))issues.push(issue("pilot_function","role","Select a creditable AMC1 FCL.050 pilot function before certification."));
  if(!pilotInCommandName(row,pilotName))issues.push(issue("pic_name","commander","Name of PIC is required."));
  if(role==="DUAL"&&!text(row.instructor))issues.push(issue("dual_instructor","instructor","A DUAL flight requires the instructor/PIC name."));
  if(["SPIC","PICUS"].includes(role)){
    if(!text(row.verification_name))issues.push(issue("supervising_pilot","verification_name",`${role} time requires the supervising PIC/FI name.`));
    if(!text(row.verification_reference))issues.push(issue("supervising_signature","verification_reference",`${role} time must be countersigned; add the countersignature reference.`));
  }
  const functionTotal=number(row.pic_minutes)+number(row.copilot_minutes)+number(row.dual_minutes)+number(row.instructor_minutes);
  if(auxiliary&&functionTotal>0)issues.push(issue("auxiliary_function_time","role",`${role} must not contain PIC, co-pilot, DUAL or instructor time because it is a non-creditable reference record.`));
  if(!auxiliary&&block>0&&functionTotal<=0)issues.push(issue("function_time","role","Pilot-function time is missing."));
  if(!auxiliary&&block>0&&functionTotal>block*2)issues.push(issue("function_time_excess","role","Pilot-function allocation is inconsistent with total flight time."));
  if(!auxiliary&&block>0&&EASA_FUNCTIONS.includes(role)){
    const expected=allocatedFunctionTimes(role,block),actual={picMinutes:number(row.pic_minutes),copilotMinutes:number(row.copilot_minutes),dualMinutes:number(row.dual_minutes),instructorMinutes:number(row.instructor_minutes)};
    if(actual.picMinutes!==expected.picMinutes||actual.copilotMinutes!==expected.copilotMinutes||actual.dualMinutes!==expected.dualMinutes||actual.instructorMinutes!==expected.instructorMinutes){
      issues.push(issue("function_time_allocation","role",`${role} time is allocated to the wrong FCL.050 pilot-function column. Re-save the role or correct the flight-time allocation.`));
    }
  }
  if(number(row.night_minutes)>block)issues.push(issue("night_time","night_minutes","Night time cannot exceed total flight time."));
  if(number(row.ifr_minutes)>block)issues.push(issue("ifr_time","ifr_minutes","IFR time cannot exceed total flight time."));
  if(number(row.landings_day)+number(row.landings_night)!==number(row.starts))issues.push(issue("landing_total","landings_day","Day and night landings must add up to the recorded landing total."));

  const testOrCheck=TEST_PATTERN.test(remarks),revalidation=REVALIDATION_PATTERN.test(remarks),instrumentTraining=INSTRUMENT_TRAINING_PATTERN.test(remarks)||(role==="DUAL"&&number(row.ifr_minutes)>0),verificationMissing=!text(row.verification_name)||!text(row.verification_reference);
  if(testOrCheck)issues.push(issue("test_endorsement","note",verificationMissing?"Skill/proficiency check detected. Record the applicable examiner/instructor name and signed endorsement reference with the record.":"Skill/proficiency check detected. Keep the applicable examiner/instructor endorsement and signed evidence with the record.","warning"));
  if(revalidation)issues.push(issue("revalidation_endorsement","note",verificationMissing?"Revalidation/recency activity detected. Record the applicable instructor name and signed endorsement reference with the record.":"Revalidation/recency activity detected. Keep the applicable instructor endorsement and signed evidence with the record.","warning"));
  if(instrumentTraining&&!remarks)issues.push(issue("instrument_training_remarks","note","Instrument flight time used for licence/rating training must be described in Remarks."));
  if(!task&&!note)issues.push(issue("remarks_recommended","note","Add a concise task or remark so the purpose of the flight is traceable.","warning"));
  return issues;
}

function categorySpecificFlightCompliance(row:Record<string,unknown>,pilotName:string,category:"SAILPLANE"|"BALLOON"):ComplianceIssue[]{
  const issues:ComplianceIssue[]=[],role=upper(row.role),auxiliary=isAuxiliaryLogbookRole(role),block=number(row.block_minutes)||duration(row.off_block,row.on_block),air=number(row.air_minutes)||duration(row.takeoff,row.landing),credited=air||block;
  if(!validDate(row.date))issues.push(issue("date","date","A valid flight date is required."));
  if(!text(row.registration))issues.push(issue("registration","registration","Aircraft registration is required."));
  if(!text(row.departure))issues.push(issue("departure","departure","Departure place is required."));
  if(!text(row.arrival))issues.push(issue("arrival","arrival","Arrival place is required."));
  if(credited<=0)issues.push(issue("flight_time",air?"landing":"on_block","Creditable flight time must be greater than zero."));
  if(auxiliary)issues.push(issue("non_creditable_role","role",`${role} is retained as a certified reference record but is excluded from creditable flight-time totals.`,"warning"));
  else if(!EASA_FUNCTIONS.includes(role))issues.push(issue("pilot_function","role","Select a creditable pilot function before certification."));
  if(!pilotInCommandName(row,pilotName))issues.push(issue("pic_name","commander","Name of PIC is required."));
  if(role==="DUAL"&&!text(row.instructor))issues.push(issue("dual_instructor","instructor","A DUAL flight requires the instructor/PIC name."));
  if(["SPIC","PICUS"].includes(role)){
    if(!text(row.verification_name))issues.push(issue("supervising_pilot","verification_name",`${role} time requires the supervising PIC/FI name.`));
    if(!text(row.verification_reference))issues.push(issue("supervising_signature","verification_reference",`${role} time must be countersigned; add the countersignature reference.`));
  }
  const functionTotal=number(row.pic_minutes)+number(row.copilot_minutes)+number(row.dual_minutes)+number(row.instructor_minutes);
  if(auxiliary&&functionTotal>0)issues.push(issue("auxiliary_function_time","role",`${role} must not contain creditable pilot-function time.`));
  if(!auxiliary&&credited>0&&functionTotal<=0)issues.push(issue("function_time","role","Pilot-function time is missing."));
  if(!auxiliary&&credited>0&&functionTotal>credited*2)issues.push(issue("function_time_excess","role","Pilot-function allocation is inconsistent with credited flight time."));
  if(!auxiliary&&credited>0&&EASA_FUNCTIONS.includes(role)){
    const expected=allocatedFunctionTimes(role,credited),actual={picMinutes:number(row.pic_minutes),copilotMinutes:number(row.copilot_minutes),dualMinutes:number(row.dual_minutes),instructorMinutes:number(row.instructor_minutes)};
    if(actual.picMinutes!==expected.picMinutes||actual.copilotMinutes!==expected.copilotMinutes||actual.dualMinutes!==expected.dualMinutes||actual.instructorMinutes!==expected.instructorMinutes)issues.push(issue("function_time_allocation","role",`${role} time is allocated inconsistently with the category-aware credited flight time.`));
  }
  if(block>0&&number(row.night_minutes)>block)issues.push(issue("night_time","night_minutes","Night time cannot exceed BLOCK time."));
  if(block>0&&number(row.ifr_minutes)>block)issues.push(issue("ifr_time","ifr_minutes","IFR time cannot exceed BLOCK time."));
  if(category==="SAILPLANE"&&upper(row.aircraft_class)!=="TMG"){
    if(number(row.launches)<1)issues.push(issue("launches","launches","Record at least one sailplane launch before certification."));
    if(number(row.launches)>0&&!text(row.launch_method))issues.push(issue("launch_method","launch_method","Record the sailplane launch method before certification."));
  }
  if(category==="BALLOON"){
    const balloonClass=upper(row.balloon_class),balloonGroup=upper(row.balloon_group),operation=upper(row.balloon_operation);
    if(!["HOT_AIR_BALLOON","GAS_BALLOON","HOT_AIR_AIRSHIP","MIXED_BALLOON"].includes(balloonClass))issues.push(issue("balloon_class","balloon_class","Record the Part-BFCL balloon class before certification."));
    if(balloonClass==="HOT_AIR_BALLOON"&&!["A","B","C","D"].includes(balloonGroup))issues.push(issue("balloon_group","balloon_group","Record hot-air balloon group A, B, C or D before certification."));
    if(!["FREE","TETHERED"].includes(operation))issues.push(issue("balloon_operation","balloon_operation","Record whether the balloon flight was free or tethered before certification."));
  }
  return issues;
}

/**
 * The only gate for ULL records: Off-block and On-block must be recorded, and the stored function
 * time must match the BLOCK time. FCL.050 content rules do not apply to ULL.
 */
function ullCertificationCompliance(row:Record<string,unknown>):ComplianceIssue[]{
  if(row.certified_at)return[];
  if(ullBlockTimesMissing(row.evidence,row.off_block,row.on_block))return[issue("block_times","off_block",ULL_BLOCK_REQUIRED)];
  const role=upper(row.role),block=duration(row.off_block,row.on_block),expected=allocatedFunctionTimes(role,block);
  if(block===0)return[issue("flight_time","on_block","Off-block and On-block are the same, so the flight has no BLOCK time. Correct them before certification.")];
  const allocated=Object.values(expected).some(Boolean);
  if(!allocated&&!isAuxiliaryLogbookRole(role))return[issue("function_time_allocation","role","The pilot role is missing or no longer supported. Select a valid role in Logbook data and save the flight again.")];
  if(number(row.pic_minutes)===expected.picMinutes&&number(row.copilot_minutes)===expected.copilotMinutes&&number(row.dual_minutes)===expected.dualMinutes&&number(row.instructor_minutes)===expected.instructorMinutes)return[];
  return[issue("function_time_allocation","role",`${role} function time does not match the BLOCK time of ${formatEasaDuration(block)}. Open Logbook data, check the times and role, and save the flight again.`)];
}

/** Category-aware certification gate. Part-FCL behavior remains delegated to the established FCL.050 engine. */
export function flightCertificationCompliance(row:Record<string,unknown>,pilotName=""):ComplianceIssue[]{
  if(upper(row.evidence)==="ULL")return ullCertificationCompliance(row);
  if(upper(row.evidence)!=="EASA")return[];
  const category=resolveRegulatoryAircraftCategory({regulatoryCategory:row.regulatory_category,aircraftClass:row.aircraft_class,evidence:row.evidence});
  const issues=category==="SAILPLANE"||category==="BALLOON"?categorySpecificFlightCompliance(row,pilotName,category):fcl050FlightCompliance(row,pilotName);
  return[...unsupportedClassIssue(row),...selfAsPicIssue(row,pilotName),...foreignCommanderIssue(row,pilotName),...issues];
}

/** Kept apart from the record's own content rules: only the pilot's current answer can clear it. */
export function pilotFlyingCompliance(row:Record<string,unknown>,confirmation:PilotFlyingConfirmation=""):ComplianceIssue[]{
  return!row.certified_at&&pilotFlyingUnconfirmed(row,confirmation)?[issue("pilot_flying","movement_evidence_recorded",PILOT_FLYING_REQUIRED_STORED)]:[];
}

/** Kept apart for the same reason: a stored zero does not say whether the pilot entered it. */
export function entryCountCompliance(row:Record<string,unknown>,confirmed=false):ComplianceIssue[]{
  if(row.certified_at)return[];
  return[...(landingsUnconfirmed(row,confirmed)?[issue("landings","landings_day",LANDINGS_REQUIRED_STORED)]:[]),...(movementsUnconfirmed(row,confirmed)?[issue("movements","takeoffs_day",MOVEMENTS_REQUIRED_STORED)]:[])];
}

export function fstdCompliance(row:Record<string,unknown>):ComplianceIssue[]{
  const issues:ComplianceIssue[]=[];
  if(!validDate(row.session_date))issues.push(issue("fstd_date","session_date","FSTD session date is required."));
  if(!text(row.device_type))issues.push(issue("fstd_type","device_type","FSTD type is required."));
  if(!text(row.qualification_number))issues.push(issue("fstd_qualification","qualification_number","FSTD qualification number is required."));
  if(!text(row.instruction))issues.push(issue("fstd_instruction","instruction","FSTD instruction/exercise is required."));
  if(number(row.total_minutes)<=0)issues.push(issue("fstd_time","total_minutes","FSTD total session time must be greater than zero."));
  return issues;
}

export function blockingComplianceIssues(issues:ComplianceIssue[]){return issues.filter(item=>item.severity==="error")}
export function complianceReady(issues:ComplianceIssue[]){return blockingComplianceIssues(issues).length===0}