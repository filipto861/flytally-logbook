export const OPERATION_TYPES=["SP","MP"] as const;
export const ENGINE_TYPES=["SE","ME"] as const;
export const EASA_ROLES=["PIC","SOLO","CO-PILOT","CRUISE-RELIEF CO-PILOT","DUAL","SPIC","PICUS","FI","INSTRUCTOR","EXAMINER","SAFETY PILOT"] as const;

export function formatEasaDuration(minutes:unknown){const value=Math.max(0,Math.round(Number(minutes)||0));return `${Math.floor(value/60)}:${String(value%60).padStart(2,"0")}`}
/**
 * The one rule for which flight time is credited as function time. Saving, GPS times, the ULL
 * certification gate and the ULL form hints all use it. ULL is credited from BLOCK only: to credit
 * AIR when BLOCK is missing, change it here (the SQL "logged minutes" totals in lib/data follow separately).
 */
export function creditedFlightMinutes(category:string,blockMinutes:number|null,airMinutes:number|null){
  const block=blockMinutes??0,air=airMinutes??0;
  return ["SAILPLANE","BALLOON"].includes(category)?air||block:block;
}
export const ULL_BLOCK_REQUIRED="ULL function time is credited from Off-block and On-block. This flight has only take-off and landing times, so no time is credited. Enter Off-block and On-block to certify it.";
/** True when a ULL flight was flown (AIR is known) but nothing is credited because BLOCK is missing. */
export function ullBlockRequired(evidence:unknown,blockMinutes:number|null,airMinutes:number|null){
  return String(evidence??"").trim().toUpperCase()==="ULL"&&(airMinutes??0)>0&&creditedFlightMinutes("ULL",blockMinutes,airMinutes)===0;
}
export function allocatedFunctionTimes(role:string,blockMinutes:number){
  const minutes=Math.max(0,Math.round(blockMinutes)),normalized=role.trim().toUpperCase();
  return{picMinutes:["PIC","SOLO","SPIC","PICUS","FI","INSTRUCTOR","EXAMINER"].includes(normalized)?minutes:0,copilotMinutes:["CO-PILOT","CRUISE-RELIEF CO-PILOT"].includes(normalized)?minutes:0,dualMinutes:normalized==="DUAL"?minutes:0,instructorMinutes:["FI","INSTRUCTOR","EXAMINER"].includes(normalized)?minutes:0};
}
export function defaultEngineType(aircraftClass:string){return aircraftClass.trim().toUpperCase()==="MEP"?"ME":"SE"}
