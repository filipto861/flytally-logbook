import { serializeOptionalBilling } from "./billing.ts";
import { flightDateKey } from "./dashboard-math.ts";
import { allocatedFunctionTimes,defaultEngineType,EASA_ROLES,ENGINE_TYPES,OPERATION_TYPES,formatEasaDuration } from "./easa-logbook.ts";
import { parseDurationInput } from "./duration-input.ts";
import { manualFlightCandidate,type CandidateSemantic,type FlightDraftCandidate } from "./flight-draft-candidate.ts";
import { flightPurposeApplicable,flightPurposeTask,normalizeFlightPurposeCodes,primaryFlightPurposeCode,stripFlightPurposeTasks } from "./flight-purpose.ts";
import { regulatoryAircraftCategory,type RegulatoryAircraftCategory } from "./flight-entry-profile.ts";
import { aircraftCategoryCapabilities,EASA_AIRCRAFT_PROFILE_CLASSES,REGULATORY_AIRCRAFT_CATEGORIES } from "./aircraft-category.ts";
import { normalizeProfessionalOperationContext,supportsProfessionalContext } from "./professional-context.ts";
import { pilotFlyingAnswer,type PilotFlyingAnswer } from "./pilot-flying.ts";
import { roleCrewSaveError,roleCrewSpec } from "./role-crew.ts";

export const EVIDENCE = ["ULL", "EASA"] as const;
export const CLASSES = ["ULL",...EASA_AIRCRAFT_PROFILE_CLASSES] as const;
export const ROLES = [...EASA_ROLES,"PAX","OBSERVER"] as const;
export const BILLING = ["BLOCK", "AIR"] as const;
export const REGULATORY_CATEGORIES=REGULATORY_AIRCRAFT_CATEGORIES;
export const LAUNCH_METHODS=["WINCH","AEROTOW","SELF_LAUNCH","CAR","BUNGEE","OTHER"] as const;
export const BALLOON_CLASSES=["HOT_AIR_BALLOON","GAS_BALLOON","HOT_AIR_AIRSHIP","MIXED_BALLOON"] as const;
export const BALLOON_GROUPS=["A","B","C","D"] as const;
export const BALLOON_OPERATIONS=["FREE","TETHERED"] as const;
export type BalloonClass=(typeof BALLOON_CLASSES)[number];
export type BalloonGroup=(typeof BALLOON_GROUPS)[number]|"";
export type BalloonOperation=(typeof BALLOON_OPERATIONS)[number]|"";
export type FlightInput={date:string;registration:string;aircraftType:string;aircraftClass:string;regulatoryCategory:RegulatoryAircraftCategory;balloonClass:string;balloonGroup:string;balloonOperation:string;launchMethod:string;launches:number;evidence:string;departure:string;arrival:string;offBlock:string;takeoff:string;landing:string;onBlock:string;starts:number;operationType:string;engineType:string;operatorName:string;flightNumber:string;operationContext:string;landingsDay:number;landingsNight:number;/** The submitted answer; "" when it was not given or not asked. Not stored. */pilotFlying:PilotFlyingAnswer;movementEvidenceRecorded:boolean;takeoffsDay:number;takeoffsNight:number;approachesDay:number;approachesNight:number;nightMinutes:number;ifrMinutes:number;picMinutes:number;copilotMinutes:number;dualMinutes:number;instructorMinutes:number;verificationName:string;verificationReference:string;commander:string;instructor:string;role:string;task:string;purposeCode:string;billingBasis:string;note:string};

function text(value:unknown,max:number){return String(value??"").trim().slice(0,max)}
function requiredOption<T extends readonly string[]>(value:string,values:T,label:string){if(!values.includes(value as T[number]))return{error:`Select a valid ${label}.`} as const;return{value:value as T[number]} as const}
function option<T extends readonly string[]>(value:string,values:T,fallback:T[number]){return values.includes(value as T[number])?value:fallback}
export const FLIGHT_TASK_MAX=160,FLIGHT_NOTE_MAX=2000;
const MAX_FLIGHT_MINUTES=18*60;
/** Browsers count a line break as one character but submit it as CRLF. */
const enteredLength=(value:string)=>value.replace(/\r\n/g,"\n").length;
function counter(value:unknown,label:string):{count:number;error?:undefined}|{count?:undefined;error:string}{
  const raw=String(value??"").trim();
  if(!raw)return{count:0};
  return /^\d{1,2}$/.test(raw)?{count:Number(raw)}:{error:`${label} must be a whole number from 0 to 99.`};
}
const LEGACY_REFRESHER=/\bFCL[.]140[.]A\s+refresher\s+training\b\s*(?:[·|\-]\s*)?/i;

type ResolvedCandidateValue={value:unknown;error?:undefined}|{value?:undefined;error:string};

function candidateValue(value:unknown,label:string):ResolvedCandidateValue{
  if(value&&typeof value==="object"&&"state" in value){
    const semantic=value as {state?:unknown;value?:unknown;reason?:unknown};
    if(semantic.state==="unresolved")return{error:text(semantic.reason,300)||`${label} needs configuration.`};
    if(semantic.state==="provided")return{value:semantic.value};
  }
  return{value};
}

function semanticValue(value:CandidateSemantic,label:string):ResolvedCandidateValue{
  if(value.state==="unresolved")return{error:text(value.reason,300)||`${label} needs configuration.`};
  return{value:value.value};
}

export type FlightTimeline={offBlock:string;takeoff:string;landing:string;onBlock:string};
type TimelineMinutes={block:number|null;air:number|null};

/** Validates the four UTC times together. null means the interval was not recorded. */
function timelineMinutes(times:FlightTimeline):TimelineMinutes&{error?:undefined}|{error:string}{
  const values=[times.offBlock,times.takeoff,times.landing,times.onBlock];
  if(values.some(value=>value&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)))return{error:"Times must use HH:MM format."};
  const minute=(value:string)=>value?Number(value.slice(0,2))*60+Number(value.slice(3)):null,delta=(a:string,b:string)=>{const start=minute(a),end=minute(b);return start===null||end===null?null:(end-start+1440)%1440};
  const block=delta(times.offBlock,times.onBlock),air=delta(times.takeoff,times.landing),taxiOut=delta(times.offBlock,times.takeoff),taxiIn=delta(times.landing,times.onBlock);
  if(block!==null&&block>MAX_FLIGHT_MINUTES)return{error:"On-block is earlier than Off-block, or BLOCK time exceeds 18 hours. Check Off-block and On-block."};
  if(air!==null&&air>MAX_FLIGHT_MINUTES)return{error:"Landing is earlier than Takeoff, or AIR time exceeds 18 hours. Check Takeoff and Landing."};
  // Only clock times are known, so a gap of more than half a day between neighbours means they are in the wrong order.
  if(taxiOut!==null&&taxiOut>720)return{error:`Takeoff (${times.takeoff}) is earlier than Off-block (${times.offBlock}). Check the time order.`};
  if(taxiIn!==null&&taxiIn>720)return{error:`On-block (${times.onBlock}) is earlier than Landing (${times.landing}). Check the time order.`};
  if(air!==null&&block!==null&&air>block+5)return{error:"AIR time cannot exceed BLOCK time. Check the time order."};
  if((taxiOut!==null&&taxiOut>180)||(taxiIn!==null&&taxiIn>180))return{error:"Taxi time exceeds 3 hours. Check Off-block, takeoff, landing and On-block."};
  return{block,air};
}

/** Function time credited for a validated timeline, with Night / IFR checked against the flight time. */
function creditFlightTime(input:TimelineMinutes&{regulatoryCategory:string;role:string;nightMinutes:number;ifrMinutes:number}){
  const{block,air}=input,limit=block??air;
  for(const [label,value] of [["Night time",input.nightMinutes],["IFR time",input.ifrMinutes]] as const){
    if(limit!==null&&value>limit)return{error:`${label} (${formatEasaDuration(value)}) cannot exceed ${block!==null?"BLOCK":"AIR"} time (${formatEasaDuration(limit)}).`} as const;
    if(value>MAX_FLIGHT_MINUTES)return{error:`${label} cannot exceed 18 hours.`} as const;
  }
  const credited=["SAILPLANE","BALLOON"].includes(input.regulatoryCategory)?(air||block||0):block??0;
  return{allocation:allocatedFunctionTimes(input.role,credited)} as const;
}

/**
 * Function time for a stored flight whose times are about to change outside the form (GPS).
 * Uses the same rules as normalizeFlightDraft(), so the result equals an ordinary save.
 */
export function reallocateStoredFlight(row:Record<string,unknown>,times:FlightTimeline){
  const timeline=timelineMinutes(times);if(timeline.error!==undefined)return{error:timeline.error} as const;
  const role=text(row.role,24).toUpperCase();if(!ROLES.includes(role as (typeof ROLES)[number]))return{error:role?`The stored pilot role “${role}” is no longer supported and needs correcting.`:"The flight has no pilot role."} as const;
  const regulatoryCategory=regulatoryAircraftCategory({regulatoryCategory:row.regulatory_category,aircraftClass:row.aircraft_class,evidence:row.evidence});
  return creditFlightTime({...timeline,regulatoryCategory,role,nightMinutes:Number(row.night_minutes)||0,ifrMinutes:Number(row.ifr_minutes)||0});
}

/**
 * Source-agnostic flight semantic normalization.
 *
 * This function is intentionally pure: it accepts explicit candidate state,
 * performs no FormData/DB/account lookup, and returns only canonical flight
 * semantics or a domain error. Source adapters own extraction/provenance.
 * Values are stored exactly as entered or refused; they are never clamped or cut.
 */
export function normalizeFlightDraft(candidate:FlightDraftCandidate,options:{now?:Date}={}):{data?:FlightInput;error?:string}{
  const date=text(candidate.date,10);if(flightDateKey(date)!==date)return{error:"Enter a valid date."};
  // Tomorrow is allowed because the pilot's local date can be ahead of UTC.
  if(date>new Date((options.now??new Date()).getTime()+86_400_000).toISOString().slice(0,10))return{error:"The flight date is in the future. Enter the date the flight took place."};
  const times:FlightTimeline={offBlock:text(candidate.offBlock,5),takeoff:text(candidate.takeoff,5),landing:text(candidate.landing,5),onBlock:text(candidate.onBlock,5)},timeline=timelineMinutes(times);if(timeline.error!==undefined)return{error:timeline.error};

  const registration=text(candidate.registration,32).toUpperCase();if(!registration)return{error:"Select or enter an aircraft registration."};
  if(candidate.aircraftContext.state==="unresolved")return{error:text(candidate.aircraftContext.reason,300)||"Selected aircraft profile needs configuration."};
  const context=candidate.aircraftContext;
  const evidenceResult=requiredOption(text(context.evidence,8).toUpperCase(),EVIDENCE,"logbook");if("error" in evidenceResult)return evidenceResult;
  const classResult=requiredOption(text(context.aircraftClass,16).toUpperCase(),CLASSES,"aircraft class or category");if("error" in classResult)return classResult;
  const roleResult=requiredOption(text(candidate.role,24).toUpperCase(),ROLES,"pilot role");if("error" in roleResult)return roleResult;
  const billingResult=serializeOptionalBilling(candidate.billingBasis,candidate.billingShare);if(billingResult.error)return{error:billingResult.error};

  const evidence=evidenceResult.value,aircraftClass=classResult.value,role=roleResult.value,billingBasis=billingResult.value,requestedRegulatory=text(context.regulatoryCategory,16).toUpperCase(),regulatoryCategory=regulatoryAircraftCategory({regulatoryCategory:requestedRegulatory,aircraftClass,evidence});
  if(evidence==="ULL"&&regulatoryCategory!=="ULL")return{error:"ULL flights must use the ULL regulatory category."};
  if(aircraftClass==="GLIDER"&&regulatoryCategory!=="SAILPLANE")return{error:"A non-TMG glider must use the Sailplane / Part-SFCL regulatory category."};
  if(aircraftClass==="HELICOPTER"&&regulatoryCategory!=="HELICOPTER")return{error:"A helicopter must use the Helicopter / Part-FCL regulatory category."};
  if(aircraftClass==="BALLOON"&&regulatoryCategory!=="BALLOON")return{error:"A balloon must use the Balloon / Part-BFCL regulatory category."};
  if(["SEP","MEP","SET"].includes(aircraftClass)&&regulatoryCategory!=="AEROPLANE")return{error:"This aircraft class must use the Aeroplane / Part-FCL regulatory category."};
  if(aircraftClass==="TMG"&&!["AEROPLANE","SAILPLANE"].includes(regulatoryCategory))return{error:"Select whether this TMG flight belongs to the Part-FCL aeroplane or SPL sailplane context."};

  const capabilities=aircraftCategoryCapabilities({regulatoryCategory,aircraftClass,evidence});
  const balloonClassRaw=text(context.balloonClass,24).toUpperCase(),balloonGroupRaw=text(context.balloonGroup,1).toUpperCase(),balloonOperationRaw=text(candidate.balloonOperation,12).toUpperCase(),balloonClass=regulatoryCategory==="BALLOON"&&BALLOON_CLASSES.includes(balloonClassRaw as BalloonClass)?balloonClassRaw:"",balloonGroup=balloonClass==="HOT_AIR_BALLOON"&&BALLOON_GROUPS.includes(balloonGroupRaw as Exclude<BalloonGroup,"">)?balloonGroupRaw:"",balloonOperation=regulatoryCategory==="BALLOON"&&BALLOON_OPERATIONS.includes(balloonOperationRaw as Exclude<BalloonOperation,"">)?balloonOperationRaw:"";
  if(regulatoryCategory==="BALLOON"&&!balloonClass)return{error:"Select the balloon class used for this Part-BFCL flight."};
  if(balloonClass==="HOT_AIR_BALLOON"&&!balloonGroup)return{error:"Select hot-air balloon group A, B, C or D."};
  if(regulatoryCategory==="BALLOON"&&!balloonOperation)return{error:"Select whether this was a free or tethered balloon flight."};

  const hasLandings=candidate.hasStructuredLandings,legacyStarts=hasLandings?{count:0}:counter(candidate.starts,"Landings / starts");if(legacyStarts.error!==undefined)return{error:legacyStarts.error};
  let landingsDay=0,landingsNight=0;
  if(hasLandings){
    const day=candidateValue(candidate.landingsDay,"Day landing evidence"),night=candidateValue(candidate.landingsNight,"Night landing evidence");
    if(day.error)return{error:day.error};if(night.error)return{error:night.error};
    const dayCount=counter(day.value,"Day landings"),nightCount=counter(night.value,"Night landings");
    if(dayCount.error!==undefined)return{error:dayCount.error};if(nightCount.error!==undefined)return{error:nightCount.error};
    landingsDay=dayCount.count;landingsNight=nightCount.count;
  }

  const sailplaneLaunch=capabilities.movementEvidenceMode==="SFCL_LAUNCH",hasLaunches=candidate.hasLaunches;
  const launchValue=candidateValue(candidate.launches,"Sailplane launch count"),methodValue=candidateValue(candidate.launchMethod,"Sailplane launch method");
  if(launchValue.error)return{error:launchValue.error};if(methodValue.error)return{error:methodValue.error};
  const launchCount=sailplaneLaunch&&hasLaunches?counter(launchValue.value,"Launches"):{count:0};if(launchCount.error!==undefined)return{error:launchCount.error};
  const launches=launchCount.count,launchRaw=text(methodValue.value,20).toUpperCase(),launchMethod=LAUNCH_METHODS.includes(launchRaw as typeof LAUNCH_METHODS[number])?launchRaw:"";
  if(sailplaneLaunch&&hasLaunches&&launches<1)return{error:"Enter at least one sailplane launch for this flight."};
  if(launches>0&&!launchMethod)return{error:"Select the launch method used for this sailplane flight."};
  const starts=sailplaneLaunch?launches:hasLandings?landingsDay+landingsNight:legacyStarts.count;

  const instructor=text(candidate.instructor,100);
  const operationRaw=semanticValue(candidate.operationType,"Operation"),engineRaw=semanticValue(candidate.engineType,"Engine");
  if(operationRaw.error)return{error:operationRaw.error};if(engineRaw.error)return{error:engineRaw.error};
  const operationValue=text(operationRaw.value,2).toUpperCase();
  if(operationValue&&!OPERATION_TYPES.includes(operationValue as (typeof OPERATION_TYPES)[number]))return{error:"Select a valid operation type."};
  const operationType=operationValue,engineType=option(text(engineRaw.value,2).toUpperCase(),ENGINE_TYPES,defaultEngineType(aircraftClass)),professional=supportsProfessionalContext({evidence,regulatoryCategory}),operationContextRaw=text(candidate.operationContext,24).toUpperCase(),operationContext=professional?normalizeProfessionalOperationContext(operationContextRaw):"",operatorName=professional?text(candidate.operatorName,120):"",flightNumber=professional?text(candidate.flightNumber,40).toUpperCase():"";

  const nightRaw=candidateValue(candidate.nightTime,"Night time"),ifrRaw=candidateValue(candidate.ifrTime,"IFR time");
  if(nightRaw.error)return{error:nightRaw.error};if(ifrRaw.error)return{error:ifrRaw.error};
  const night=parseDurationInput(nightRaw.value,"Night time"),ifr=parseDurationInput(ifrRaw.value,"IFR time");
  if(night.error!==undefined)return{error:night.error};if(ifr.error!==undefined)return{error:ifr.error};
  const nightMinutes=night.minutes,ifrMinutes=ifr.minutes;
  if(operationContextRaw&&professional&&!operationContext)return{error:"Select a valid professional operation context."};
  const credit=creditFlightTime({...timeline,regulatoryCategory,role,nightMinutes,ifrMinutes});if(credit.error!==undefined)return{error:credit.error};

  const splTmg=capabilities.movementEvidenceMode==="SFCL_TMG",balloonFlight=capabilities.movementEvidenceMode==="BFCL_TAKEOFF_LANDING",partFclMovements=capabilities.supportsFcl060MovementEvidence;
  let pilotFlying:PilotFlyingAnswer="",movementEvidenceRecorded=false,takeoffsDay=0,takeoffsNight=0,approachesDay=0,approachesNight=0;
  if(partFclMovements){
    const movement=candidateValue(candidate.movementEvidenceRecorded,"Part-FCL movement evidence");if(movement.error)return{error:movement.error};
    const parsed=pilotFlyingAnswer(movement.value);if(parsed.error!==undefined)return{error:parsed.error};
    pilotFlying=parsed.answer;movementEvidenceRecorded=pilotFlying==="yes";
  }
  if(splTmg||balloonFlight||movementEvidenceRecorded){
    const day=candidateValue(candidate.takeoffsDay,"Day take-off evidence"),night=candidateValue(candidate.takeoffsNight,"Night take-off evidence");
    if(day.error)return{error:day.error};if(night.error)return{error:night.error};
    const dayCount=counter(day.value,"Day take-offs"),nightCount=counter(night.value,"Night take-offs");
    if(dayCount.error!==undefined)return{error:dayCount.error};if(nightCount.error!==undefined)return{error:nightCount.error};
    takeoffsDay=dayCount.count;takeoffsNight=nightCount.count;
  }
  if(movementEvidenceRecorded){
    const day=candidateValue(candidate.approachesDay,"Day approach evidence"),night=candidateValue(candidate.approachesNight,"Night approach evidence");
    if(day.error)return{error:day.error};if(night.error)return{error:night.error};
    const dayCount=counter(day.value,"Day approaches"),nightCount=counter(night.value,"Night approaches");
    if(dayCount.error!==undefined)return{error:dayCount.error};if(nightCount.error!==undefined)return{error:nightCount.error};
    approachesDay=dayCount.count;approachesNight=nightCount.count;
  }

  const verificationName=text(candidate.verificationName,160),verificationReference=text(candidate.verificationReference,160),crewSpec=roleCrewSpec(role,evidence);if(!crewSpec)return{error:"Select a valid pilot role."};const crewError=roleCrewSaveError(crewSpec,{instructor,verificationName,verificationReference});if(crewError)return{error:crewError};
  const rawTask=String(candidate.task??"").trim(),hasPurposeField=candidate.purposeSelectionPresent,selectedPurposes=normalizeFlightPurposeCodes(candidate.purposeCodes),existingPurposes=new Set(normalizeFlightPurposeCodes(candidate.existingPurposeCodes)),purposeContext={regulatoryCategory,role,instructor},legacyPurposes=!hasPurposeField&&LEGACY_REFRESHER.test(rawTask)&&flightPurposeApplicable("LAPL_FCL140A_REFRESHER",purposeContext)?["LAPL_FCL140A_REFRESHER"] as const:[],allowedPurposes=selectedPurposes.filter(code=>existingPurposes.has(code)||flightPurposeApplicable(code,purposeContext)),purposes=allowedPurposes.length?allowedPurposes:legacyPurposes,purposeCode=primaryFlightPurposeCode(purposes),cleanTask=hasPurposeField?stripFlightPurposeTasks(rawTask):rawTask,purposeTask=flightPurposeTask(purposes),task=purposeTask?`${purposeTask}${cleanTask?` · ${cleanTask}`:""}`:cleanTask,note=String(candidate.note??"").trim();
  if(enteredLength(cleanTask)>FLIGHT_TASK_MAX)return{error:`Task / exercise is too long: ${enteredLength(cleanTask)} of ${FLIGHT_TASK_MAX} characters. Shorten it before saving.`};
  // The purpose text is stored in front of the task and shares its limit.
  if(enteredLength(task)>FLIGHT_TASK_MAX)return{error:`Task / exercise is too long together with the selected training purpose, which is stored with it. Shorten it from ${enteredLength(cleanTask)} to ${Math.max(0,FLIGHT_TASK_MAX-(enteredLength(task)-enteredLength(cleanTask)))} characters or clear a purpose.`};
  if(enteredLength(note)>FLIGHT_NOTE_MAX)return{error:`Notes are too long: ${enteredLength(note)} of ${FLIGHT_NOTE_MAX} characters. Shorten them before saving.`};

  return{data:{date,registration,aircraftType:text(candidate.aircraftType,80),aircraftClass,regulatoryCategory,balloonClass,balloonGroup,balloonOperation,launchMethod,launches,evidence,departure:text(candidate.departure,16).toUpperCase(),arrival:text(candidate.arrival,16).toUpperCase(),...times,starts,operationType,engineType,operatorName,flightNumber,operationContext,landingsDay:hasLandings?landingsDay:starts,landingsNight:hasLandings?landingsNight:0,pilotFlying,movementEvidenceRecorded,takeoffsDay,takeoffsNight,approachesDay,approachesNight,nightMinutes,ifrMinutes,...credit.allocation,verificationName,verificationReference,commander:text(candidate.commander,100),instructor,role,task,purposeCode,billingBasis,note}};
}

export function parseFlightInput(form:FormData,options:{existingPurposeCodes?:unknown[];now?:Date}={}):{data?:FlightInput;error?:string}{
  return normalizeFlightDraft(manualFlightCandidate(form,options.existingPurposeCodes??[]),{now:options.now});
}
