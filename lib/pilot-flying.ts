import { aircraftCategoryCapabilities } from "./aircraft-category.ts";
import type { CivilTwilightMovementSuggestion } from "./civil-twilight.ts";

/**
 * "Were you the pilot flying?" has no default. The database column is NOT NULL, so a stored `false`
 * can mean either "No" or "not answered yet". Certification therefore needs the pilot's answer from
 * the form being submitted whenever the stored value is `false`.
 */
export type PilotFlyingAnswer="yes"|"no"|"";
export type PilotFlyingConfirmation=PilotFlyingAnswer|"not-asked";

export const PILOT_FLYING_INVALID="Pilot flying must be answered with Yes or No.";
export const PILOT_FLYING_REQUIRED="Answer “Were you the pilot flying?” with Yes or No before certifying this flight.";
export const PILOT_FLYING_REQUIRED_STORED="“Were you the pilot flying?” has to be answered when you certify, even if you saved No before. Answer it in Logbook data, then use Save & certify.";

export function pilotFlyingAnswer(value:unknown):{answer:PilotFlyingAnswer;error?:undefined}|{answer?:undefined;error:string}{
  const answer=String(value??"").trim().toLowerCase();
  return answer==="yes"||answer==="no"||answer===""?{answer}:{error:PILOT_FLYING_INVALID};
}

export function pilotFlyingApplies(input:{evidence?:unknown;regulatoryCategory?:unknown;aircraftClass?:unknown}){
  return aircraftCategoryCapabilities(input).supportsFcl060MovementEvidence;
}

const recorded=(value:unknown)=>value===true||["1","true","t","yes"].includes(String(value??"").trim().toLowerCase());

/** The answer a form starts with. Only a stored Yes is known to be the pilot's answer; nothing else is preselected. */
export function initialPilotFlyingAnswer(input:{editing:boolean;stored?:unknown}):PilotFlyingAnswer{
  return input.editing&&recorded(input.stored)?"yes":"";
}

type LandingReview={starts:string;landingsDay:string;landingsNight:string;landingSplitSource:string;pfMovement:PilotFlyingAnswer;takeoffsDay:string;takeoffsNight:string;approachesDay:string;approachesNight:string};
/**
 * Applies a new landing total to a GPS flight under review. Movement counts and a Yes were given for
 * the previous total, so they are cleared. No stays, because it does not depend on the total.
 */
export function reviewWithLandingTotal<T extends LandingReview>(review:T,starts:string):T{
  const split=review.landingSplitSource==="SUGGESTED"?{landingsDay:"",landingsNight:"",landingSplitSource:"UNSET"}:{};
  return{...review,...split,starts,pfMovement:review.pfMovement==="no"?"no":"",takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:""};
}

type PilotFlyingCounts={takeoffsDay:unknown;takeoffsNight:unknown;approachesDay:unknown;approachesNight:unknown};
/** PF movements are part of the reviewed flight, so neither count can be higher than its landing total. */
export function pilotFlyingCountError(counts:PilotFlyingCounts,landingTotal:number){
  const total=`${landingTotal} landing${landingTotal===1?"":"s"}`,takeoffs=Number(counts.takeoffsDay)+Number(counts.takeoffsNight),approaches=Number(counts.approachesDay)+Number(counts.approachesNight);
  if(takeoffs>landingTotal)return`PF take-offs (${takeoffs}) cannot exceed the reviewed total of ${total}.`;
  if(approaches>landingTotal)return`PF approaches (${approaches}) cannot exceed the reviewed total of ${total}. If you also flew a go-around, save a draft and add that approach in Logbook data.`;
  return"";
}

/** PF counts to offer after a Yes: the GPS suggestion while it fits the reviewed landing total, otherwise blank for the pilot to fill in. */
export function suggestedPilotFlyingCounts(suggestion:CivilTwilightMovementSuggestion|null,landingTotal:string){
  if(suggestion?.status!=="AVAILABLE"||suggestion.approachesDay+suggestion.approachesNight!==Number(landingTotal)||landingTotal.trim()==="")return{takeoffsDay:"",takeoffsNight:"",approachesDay:"",approachesNight:""};
  return{takeoffsDay:String(suggestion.takeoffsDay),takeoffsNight:String(suggestion.takeoffsNight),approachesDay:String(suggestion.approachesDay),approachesNight:String(suggestion.approachesNight)};
}

/**
 * True when a stored flight may not be certified because the pilot has not said who was flying.
 * GPS import does not ask the question for ordinary ULL aircraft; it passes "not-asked", which is
 * accepted for ULL only.
 */
export function pilotFlyingUnconfirmed(row:Record<string,unknown>,confirmation:PilotFlyingConfirmation=""){
  if(!pilotFlyingApplies({evidence:row.evidence,regulatoryCategory:row.regulatory_category,aircraftClass:row.aircraft_class}))return false;
  if(recorded(row.movement_evidence_recorded))return confirmation==="no";
  if(confirmation==="not-asked")return String(row.evidence??"").trim().toUpperCase()!=="ULL";
  return confirmation!=="no";
}
