import { aircraftCategoryCapabilities } from "./aircraft-category.ts";

/**
 * "Were you the pilot flying?" has no default. The database column is NOT NULL, so a stored `false`
 * can mean either "No" or "not answered yet". Certification therefore needs the pilot's answer from
 * the form being submitted whenever the stored value is `false`.
 */
export type PilotFlyingAnswer="yes"|"no"|"";
export type PilotFlyingConfirmation=PilotFlyingAnswer|"not-asked";

export const PILOT_FLYING_INVALID="Pilot flying must be answered with Yes or No.";
export const PILOT_FLYING_REQUIRED="Answer “Were you the pilot flying?” with Yes or No before certifying this flight.";
export const PILOT_FLYING_REQUIRED_STORED="“Were you the pilot flying?” has no confirmed answer. Answer it in Logbook data, then use Save & certify.";

export function pilotFlyingAnswer(value:unknown):{answer:PilotFlyingAnswer;error?:undefined}|{answer?:undefined;error:string}{
  const answer=String(value??"").trim().toLowerCase();
  return answer==="yes"||answer==="no"||answer===""?{answer}:{error:PILOT_FLYING_INVALID};
}

export function pilotFlyingApplies(input:{evidence?:unknown;regulatoryCategory?:unknown;aircraftClass?:unknown}){
  return aircraftCategoryCapabilities(input).supportsFcl060MovementEvidence;
}

const recorded=(value:unknown)=>value===true||["1","true","t","yes"].includes(String(value??"").trim().toLowerCase());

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
