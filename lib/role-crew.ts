import { EASA_ROLES } from "./easa-logbook.ts";

export const ROLE_CREW_ROLES=[...EASA_ROLES,"PAX","OBSERVER"] as const;
export type RoleCrewRole=(typeof ROLE_CREW_ROLES)[number];
export type CrewFieldPolicy="required_save"|"optional"|"not_applicable"|"external_resolver";
export type RolePicIdentitySource="SELF"|"COMMANDER"|"INSTRUCTOR"|"VERIFIER";
export type PicDisplaySource="SELF"|"COMMANDER"|"INSTRUCTOR"|"VERIFIER";

export type RoleCrewSpec={
  role:RoleCrewRole;
  evidence:string;
  commander:CrewFieldPolicy;
  instructor:CrewFieldPolicy;
  verificationName:CrewFieldPolicy;
  verificationReference:CrewFieldPolicy;
  connectedActualPic:"allowed"|"not_applicable";
  selfIsPic:boolean;
  rolePicIdentitySource:RolePicIdentitySource;
  picDisplayPrecedence:readonly PicDisplaySource[];
};

const SELF_PIC_ROLES=new Set<RoleCrewRole>(["PIC","SOLO","FI","INSTRUCTOR","EXAMINER"]);
const SUPERVISED_ROLES=new Set<RoleCrewRole>(["SPIC","PICUS"]);

function normalizedRole(value:string):RoleCrewRole|null{
  const role=value.trim().toUpperCase();
  return ROLE_CREW_ROLES.includes(role as RoleCrewRole)?role as RoleCrewRole:null;
}

function picDisplayPrecedence(role:RoleCrewRole):readonly PicDisplaySource[]{
  if(role==="DUAL")return["INSTRUCTOR","COMMANDER"];
  if(SUPERVISED_ROLES.has(role))return["VERIFIER","COMMANDER"];
  if(SELF_PIC_ROLES.has(role))return["COMMANDER","SELF"];
  return["COMMANDER"];
}

export function roleCrewSpec(roleValue:string,evidenceValue:string):RoleCrewSpec|null{
  const role=normalizedRole(roleValue);if(!role)return null;
  const evidence=evidenceValue.trim().toUpperCase(),easa=evidence==="EASA",selfIsPic=SELF_PIC_ROLES.has(role);

  let commander:CrewFieldPolicy="optional";
  let instructor:CrewFieldPolicy="optional";
  let verificationName:CrewFieldPolicy="optional";
  let verificationReference:CrewFieldPolicy="optional";
  let connectedActualPic:"allowed"|"not_applicable"="not_applicable";
  let rolePicIdentitySource:RolePicIdentitySource="COMMANDER";

  if(selfIsPic){
    rolePicIdentitySource="SELF";
  }else if(role==="DUAL"){
    instructor=easa?"required_save":"optional";
    rolePicIdentitySource="INSTRUCTOR";
  }else if(SUPERVISED_ROLES.has(role)){
    verificationName=easa?"required_save":"optional";
    verificationReference=easa?"required_save":"optional";
    rolePicIdentitySource="VERIFIER";
  }else if(role==="SAFETY PILOT"){
    commander=easa?"external_resolver":"optional";
    connectedActualPic="allowed";
  }

  return{
    role,
    evidence,
    commander,
    instructor,
    verificationName,
    verificationReference,
    connectedActualPic,
    selfIsPic,
    rolePicIdentitySource,
    picDisplayPrecedence:picDisplayPrecedence(role),
  };
}

type RoleCrewValues={
  instructor:unknown;
  verificationName:unknown;
  verificationReference:unknown;
};

export type RoleCrewPicNameValues={
  role:unknown;
  evidence?:unknown;
  commander?:unknown;
  instructor?:unknown;
  verificationName?:unknown;
  selfName?:unknown;
};

const present=(value:unknown)=>String(value??"").trim().length>0;
const clean=(value:unknown)=>String(value??"").trim();

export function roleCrewSaveError(spec:RoleCrewSpec,values:RoleCrewValues):string|null{
  if(spec.instructor==="required_save"&&!present(values.instructor))return"DUAL entries require the instructor/PIC name.";
  if(
    (spec.verificationName==="required_save"&&!present(values.verificationName))||
    (spec.verificationReference==="required_save"&&!present(values.verificationReference))
  )return"SPIC and PICUS entries require the supervising pilot's name and countersignature reference.";
  return null;
}

/** Roles in which the logbook owner is the pilot-in-command. */
export function isSelfPicRole(role:unknown){
  const normalized=normalizedRole(clean(role));
  return normalized!==null&&SELF_PIC_ROLES.has(normalized);
}

/** For a pilot whose own name is refused as PIC although the PIC is a namesake. */
export const SAME_NAME_HINT="If the PIC has the same name as you, add something that tells you apart.";

/** Compares names ignoring case, spacing and accents, so "jan novak" is recognised as "Jan Novák". */
export function samePilotName(left:unknown,right:unknown){
  const key=(value:unknown)=>clean(value).normalize("NFD").replace(/\p{M}/gu,"").replace(/\s+/g," ").toLowerCase();
  return key(left)!==""&&key(left)===key(right);
}

/**
 * The commander a form shows for a role. The pilot's own name is offered only where the pilot is the
 * PIC, and is taken back when the role changes. A name the pilot typed is never changed.
 */
export function commanderForRole(input:{role:unknown;commander:unknown;pilotName:unknown;typed:boolean}):string{
  const commander=String(input.commander??"");
  if(input.typed)return commander;
  if(isSelfPicRole(input.role))return clean(commander)?commander:clean(input.pilotName);
  return samePilotName(commander,input.pilotName)?"":commander;
}

export function resolveRoleCrewPicName(values:RoleCrewPicNameValues):string{
  const commander=clean(values.commander),instructor=clean(values.instructor),verifier=clean(values.verificationName),selfName=clean(values.selfName);
  const spec=roleCrewSpec(clean(values.role),clean(values.evidence));
  const precedence=spec?.picDisplayPrecedence??(["COMMANDER"] as const);
  for(const source of precedence){
    if(source==="COMMANDER"&&commander)return commander;
    if(source==="INSTRUCTOR"&&instructor)return instructor;
    if(source==="VERIFIER"&&verifier)return verifier;
    if(source==="SELF"&&selfName)return selfName;
  }
  return"";
}
