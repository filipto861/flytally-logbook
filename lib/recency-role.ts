// One reading of the stored pilot role for every recency engine and its evidence view.
// lib/easa-logbook.ts stores an instructor as FI or INSTRUCTOR, and old rows hold INSTRUKTOR.
const ALIASES:Readonly<Record<string,string>>={FI:"INSTRUCTOR",INSTRUKTOR:"INSTRUCTOR",COPILOT:"CO-PILOT"};

export function recencyRole(value:unknown):string{
  const role=String(value??"").trim().toUpperCase();
  return ALIASES[role]??role;
}

/** Instructing and examining pilots fly as PIC. */
const INSTRUCTING=["INSTRUCTOR","EXAMINER"];
const PILOT_FLYING=new Set(["PIC","DUAL","SOLO","CO-PILOT","SPIC","PICUS",...INSTRUCTING]);
const AEROPLANE_PIC=new Set(["PIC","SOLO",...INSTRUCTING]);
const COMMAND=new Set(["PIC",...INSTRUCTING]);

/** Roles whose recorded PF movements count. A cruise-relief co-pilot, safety pilot, passenger or observer never does. */
export const isPilotFlyingRole=(role:unknown)=>PILOT_FLYING.has(recencyRole(role));
/** Roles counted as PIC time in the FCL.740.A experience route and in custom PIC-hour rules. */
export const isAeroplanePicRole=(role:unknown)=>AEROPLANE_PIC.has(recencyRole(role));
/** PIC, instructor or examiner: Part-SFCL experience and the BFCL.200 tethered flight. */
export const isCommandRole=(role:unknown)=>COMMAND.has(recencyRole(role));
/** DUAL or SOLO: counts only with a current instructor signature. */
export const isSupervisedRole=(role:unknown)=>["DUAL","SOLO"].includes(recencyRole(role));
/**
 * Whether the signatures on the current certified revision are the instructor signature that supervised
 * experience needs. An instructor who signs a DUAL flight is stored as INSTRUCTOR, and one who signs any other
 * flight as SUPERVISING PIC. So on a SOLO flight both are the signature of the supervising instructor, and on
 * every other flight only INSTRUCTOR is.
 */
export function instructorSignatureCounts(flightRole:unknown,signedRoles:unknown):boolean{
  const roles=Array.isArray(signedRoles)?signedRoles.map(recencyRole):[];
  return roles.includes("INSTRUCTOR")||(recencyRole(flightRole)==="SOLO"&&roles.includes("SUPERVISING PIC"));
}
