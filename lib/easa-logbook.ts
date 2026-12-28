export const OPERATION_TYPES=["SP","MP"] as const;
export const ENGINE_TYPES=["SE","ME"] as const;
export const EASA_ROLES=["PIC","SOLO","CO-PILOT","CRUISE-RELIEF CO-PILOT","DUAL","SPIC","PICUS","FI","INSTRUCTOR","EXAMINER","SAFETY PILOT"] as const;

export function formatEasaDuration(minutes:unknown){const value=Math.max(0,Math.round(Number(minutes)||0));return `${Math.floor(value/60)}:${String(value%60).padStart(2,"0")}`}
/** Owner rule: every ULL flight must have block time. AIR is never credited in its place. */
export const ULL_BLOCK_REQUIRED="ULL flights need Off-block and On-block before they can be certified.";
export function ullBlockTimesMissing(evidence:unknown,offBlock:unknown,onBlock:unknown){
  return String(evidence??"").trim().toUpperCase()==="ULL"&&[offBlock,onBlock].some(value=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value??"").trim()));
}
export function allocatedFunctionTimes(role:string,blockMinutes:number){
  const minutes=Math.max(0,Math.round(blockMinutes)),normalized=role.trim().toUpperCase();
  return{picMinutes:["PIC","SOLO","SPIC","PICUS","FI","INSTRUCTOR","EXAMINER"].includes(normalized)?minutes:0,copilotMinutes:["CO-PILOT","CRUISE-RELIEF CO-PILOT"].includes(normalized)?minutes:0,dualMinutes:normalized==="DUAL"?minutes:0,instructorMinutes:["FI","INSTRUCTOR","EXAMINER"].includes(normalized)?minutes:0};
}
export function defaultEngineType(aircraftClass:string){return aircraftClass.trim().toUpperCase()==="MEP"?"ME":"SE"}
