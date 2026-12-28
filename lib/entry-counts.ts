import { aircraftCategoryCapabilities } from "./aircraft-category.ts";
import type { PilotFlyingAnswer } from "./pilot-flying.ts";
import { commanderForRole } from "./role-crew.ts";

/**
 * Landing, launch, take-off and approach counts have no default. The columns are NOT NULL, so a draft
 * stores a blank as 0 and a stored 0 can mean "none" or "not entered". Day and night of one count form a
 * group: beside a positive number a blank is 0, but a total of 0 is certified only if every field says 0.
 */
export type EntryCount=number|"";
export const LANDINGS_REQUIRED="Enter the landings before certifying this flight. If there were none, enter 0 in every landing field.";
export const LANDINGS_REQUIRED_STORED="No landings are recorded. Enter the number in Logbook data (0 if there were none), then use Save & certify.";
export const MOVEMENTS_REQUIRED="Enter the take-offs and approaches before certifying this flight. If there were none, enter 0 for both day and night.";
export const MOVEMENTS_REQUIRED_STORED="Take-offs or approaches are recorded as 0. Enter the counts in Logbook data (0 if there were none), then use Save & certify.";

type AircraftContext={evidence?:unknown;regulatoryCategory?:unknown;aircraftClass?:unknown};
const TAKEOFFS=["takeoffsDay","takeoffsNight"],APPROACHES=["approachesDay","approachesNight"];
const blank=(value:unknown)=>String(value??"").trim()==="";

/** The day / night groups of take-offs and approaches the pilot states for this aircraft. */
function movementGroups(context:AircraftContext,pilotFlying:PilotFlyingAnswer):string[][]{
  const mode=aircraftCategoryCapabilities(context).movementEvidenceMode;
  return mode==="FCL060_PF"?pilotFlying==="yes"?[TAKEOFFS,APPROACHES]:[]:mode==="SFCL_TMG"||mode==="BFCL_TAKEOFF_LANDING"?[TAKEOFFS]:[];
}

/**
 * Names of the counts that are still missing. Used by the form and again on the server. `value` returns
 * null for a field that was not submitted. A sailplane has one landing field, which always needs an
 * answer; its night field exists only for an old record that already has night landings.
 */
export function missingEntryCounts(context:AircraftContext,pilotFlying:PilotFlyingAnswer,value:(name:string)=>unknown){
  const missing=(group:string[])=>group.some(name=>Number(value(name))>0)?[]:group.filter(name=>blank(value(name)));
  const sailplane=aircraftCategoryCapabilities(context).movementEvidenceMode==="SFCL_LAUNCH",dayOnly=sailplane&&(blank(value("landingsDay"))||value("landingsNight")===null);
  return{
    landings:missing(dayOnly?["landingsDay"]:["landingsDay","landingsNight"]),
    movements:movementGroups(context,pilotFlying).flatMap(missing),
  };
}

/** A stored zero total, which may only be certified together with a submission that states it. */
export function landingsUnconfirmed(row:Record<string,unknown>,confirmed:boolean){
  return!confirmed&&(Number(row.landings_day)||0)+(Number(row.landings_night)||0)===0;
}
export function movementsUnconfirmed(row:Record<string,unknown>,confirmed:boolean){
  const total=(name:string)=>(Number(row[`${name}_day`])||0)+(Number(row[`${name}_night`])||0),groups=movementGroups({evidence:row.evidence,regulatoryCategory:row.regulatory_category,aircraftClass:row.aircraft_class},["true","1","t","yes"].includes(String(row.movement_evidence_recorded??"").toLowerCase())?"yes":"");
  return!confirmed&&(groups.includes(TAKEOFFS)&&total("takeoffs")===0||groups.includes(APPROACHES)&&total("approaches")===0);
}

/** A new flight, or another aircraft, starts without a launch count. */
export const NEW_LAUNCH_COUNT:EntryCount="";
/** Counts the form starts with. A pair stored as 0 / 0 is shown blank, because the pilot may never have entered it. */
export function initialEntryCounts(field:(name:string,fallback?:string)=>string,editing:boolean){
  const stored=(name:string,fallback?:string)=>Number(field(name,fallback))||0;
  const pair=(day:number,night:number):[EntryCount,EntryCount]=>day+night>0?[day,night]:["",""];
  const[landingsDay,landingsNight]=pair(stored("landings_day",field("starts")),stored("landings_night"));
  const[takeoffsDay,takeoffsNight]=editing?pair(stored("takeoffs_day"),stored("takeoffs_night")):[landingsDay,landingsNight],[approachesDay,approachesNight]=editing?pair(stored("approaches_day"),stored("approaches_night")):[landingsDay,landingsNight];
  return{landingsDay,landingsNight,takeoffsDay,takeoffsNight,approachesDay,approachesNight,launches:stored("launches")||NEW_LAUNCH_COUNT};
}

/** What the manual form is told about a new flight. It states nothing about the flight itself. */
export function manualEntryDefaults(input:{role:string;pilotName:string}){
  const role=(input.role||"PIC").toUpperCase(),{pilotName}=input;
  return{registration:"",departure:"",arrival:"",evidence:"",regulatory_category:"",role,commander:commanderForRole({role,commander:"",pilotName,typed:false}),pilotName};
}
