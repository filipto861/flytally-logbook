import { credentialValidity } from "./credential-validity.ts";
import { confirmedQualificationMatches,hasConfirmedQualificationStructure,qualificationLogicScope } from "./qualification-record.ts";
import { evaluateClassRevalidation,evaluatePassengerCurrencyMode,type RecencyEvaluation,type RecencyEvidence,type RecencyFlight } from "./recency-engine.ts";

// Which SEP / TMG class privileges the saved licences and ratings support today, and what that
// allows the FCL.060 and FCL.740.A evaluations to say. The rows must come from active licences.

export type PassengerClass="SEP"|"TMG";
export type ClassRatingPrivilege={
  aircraftClass:PassengerClass;
  sea:boolean;
  label:string;
  validity:"valid"|"expired"|"incomplete";
  /** Last valid day, or "" when the privilege has no date. */
  validUntil:string;
  /** The rating with the latest saved expiry date, which FCL.740.A revalidation is planned against. */
  dated?:{qualificationId:number;validUntil:string};
  /** False when SEP(land) and SEP(sea) are both saved: a flight does not record which one it was. */
  flightsAttributable:boolean;
};
type Row=Record<string,unknown>;
type Candidate=Pick<ClassRatingPrivilege,"validity"|"validUntil">;

const text=(value:unknown)=>String(value??"").trim();
const upper=(value:unknown)=>text(value).toUpperCase();
const validDay=(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!value.startsWith("0000")&&new Date(`${value}T00:00:00Z`).toJSON()?.slice(0,10)===value;
const nextDay=(value:string)=>new Date(Date.parse(`${value}T00:00:00Z`)+86400000).toISOString().slice(0,10);

/** A TMG extension of an SPL is a Part-SFCL privilege; only aeroplane licences carry these class ratings. */
const otherCategoryLicence=(value:unknown)=>/^(SPL|BPL|GPL|.*\([BGHS]\))$/.test(upper(value).replace(/\s+/g,""));

function classOf(row:Row):PassengerClass|""{
  if(otherCategoryLicence(row.licence_type))return"";
  const name=upper(!hasConfirmedQualificationStructure(row)?row.qualification_type:confirmedQualificationMatches(row,"CLASS_TYPE","AEROPLANE","PILOT")?qualificationLogicScope(row):"");
  return name.startsWith("SEP")?"SEP":name.startsWith("TMG")?"TMG":"";
}

function savedValidity(row:Row,today:string):Candidate{
  const state=credentialValidity({mode:row.validity_mode,validUntil:row.valid_until,recencyUntil:row.recency_until},today);
  if(state.mode==="unlimited")return{validity:"valid",validUntil:""};
  if(!validDay(state.until))return{validity:"incomplete",validUntil:""};
  return{validity:state.status==="expired"?"expired":"valid",validUntil:state.until};
}

const strength=(item:Candidate)=>item.validity==="valid"?(item.validUntil||"9999-12-31"):item.validity==="incomplete"?"1":"0";

/** qualifications: active rows of active licences, each with the licence_type of its licence. */
export function classRatingPrivileges(licenceTypes:readonly unknown[],qualifications:readonly Row[],today:string):ClassRatingPrivilege[]{
  const groups=new Map<string,{aircraftClass:PassengerClass;sea:boolean;land:boolean;candidates:Candidate[];dated?:ClassRatingPrivilege["dated"]}>();
  const group=(aircraftClass:PassengerClass,sea:boolean)=>{
    const key=`${aircraftClass}${sea?"-SEA":""}`,found=groups.get(key)??{aircraftClass,sea,land:false,candidates:[]};
    groups.set(key,found);return found;
  };
  let laplHasSep=false;
  for(const row of qualifications){
    const aircraftClass=classOf(row);if(!aircraftClass)continue;
    const name=`${qualificationLogicScope(row)} ${text(row.qualification_type)}`,lapl=upper(row.licence_type)==="LAPL(A)";
    const target=group(aircraftClass,aircraftClass==="SEP"&&/\bSEA\b/i.test(name));
    if(/\bLAND\b/i.test(name))target.land=true;
    if(lapl&&aircraftClass==="SEP")laplHasSep=true;
    // Classes on a LAPL(A) have no expiry of their own; FCL.140.A is evaluated separately.
    target.candidates.push(lapl?{validity:"valid",validUntil:""}:savedValidity(row,today));
    const validUntil=text(row.valid_until).slice(0,10);
    if(validDay(validUntil)&&validUntil>(target.dated?.validUntil??""))target.dated={qualificationId:Number(row.id)||0,validUntil};
  }
  if(!laplHasSep&&licenceTypes.some(type=>upper(type)==="LAPL(A)"))group("SEP",false).candidates.push({validity:"valid",validUntil:""});
  const bothSep=groups.has("SEP")&&groups.has("SEP-SEA");
  return[...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([,item])=>({
    aircraftClass:item.aircraftClass,sea:item.sea,dated:item.dated,
    label:item.sea?"SEP(sea)":item.aircraftClass==="SEP"&&(item.land||bothSep)?"SEP(land)":item.aircraftClass,
    ...[...item.candidates].sort((a,b)=>strength(b).localeCompare(strength(a)))[0],
    flightsAttributable:!(bothSep&&item.aircraftClass==="SEP"),
  }));
}

const LAND_SEA_SUMMARY=(label:string)=>`Flights do not record land or sea, so this evidence cannot be credited to ${label}`;
const LAND_SEA_NOTE="SEP(land) and SEP(sea) are both saved. FlyTally evaluates them separately and credits unattributed SEP flights to neither. Archive a rating you no longer hold, or check your own records for this class.";
const RATING_NOTE="Passenger carriage needs a valid class rating. FlyTally reads the validity saved in your licences and never extends it.";
const withNote=(item:RecencyEvaluation,note:string)=>`${note} ${item.note??""}`.trim();
/** Titles and identifiers stay as they were for a pilot with a single SEP rating. */
const named=(item:RecencyEvaluation,privilege:ClassRatingPrivilege):RecencyEvaluation=>({...item,
  id:privilege.sea?item.id.replace(/^(fcl\w+-sep)/,"$1-sea"):item.id,
  title:privilege.sea||!privilege.flightsAttributable?item.title.replace(/^SEP\b/,privilege.label):item.title,
});

export function evaluatePassengerPrivilege(flights:RecencyFlight[],privilege:ClassRatingPrivilege,hasIr:boolean,today:string,mode:"day"|"night"):RecencyEvaluation{
  const item=named(evaluatePassengerCurrencyMode(flights,privilege.aircraftClass,hasIr,today,mode),privilege),{label,validity,validUntil}=privilege;
  if(validity==="expired")return{...item,status:"not-current",badge:"RATING EXPIRED",summary:`Not available: the saved ${label} rating validity ended ${validUntil}`,forecastDate:undefined,note:withNote(item,RATING_NOTE),meta:{...item.meta,ratingIssue:"expired"}};
  if(item.status==="not-current")return item;
  if(validity==="incomplete")return{...item,status:"attention",badge:"DATE NEEDED",summary:`Not available: add the ${label} rating expiry date`,forecastDate:undefined,note:withNote(item,RATING_NOTE),meta:{...item.meta,ratingIssue:"date-missing"}};
  if(item.status!=="current")return item;
  if(!privilege.flightsAttributable)return{...item,status:"attention",badge:"LIMITED DATA",summary:LAND_SEA_SUMMARY(label),forecastDate:undefined,note:withNote(item,LAND_SEA_NOTE),meta:{...item.meta,ratingIssue:"land-sea"}};
  const ratingEnds=validUntil?nextDay(validUntil):"";
  return ratingEnds&&(!item.forecastDate||ratingEnds<item.forecastDate)?{...item,forecastDate:ratingEnds}:item;
}

export function evaluateRevalidationPrivilege(privilege:ClassRatingPrivilege,privileges:readonly ClassRatingPrivilege[],flights:RecencyFlight[],evidence:RecencyEvidence[],today:string):RecencyEvaluation|null{
  if(!privilege.dated)return null;
  // SEP and TMG experience is pooled only when the SEP flights are certainly those of a single SEP class other than sea.
  const combineSepTmg=privileges.every(item=>item.flightsAttributable&&!item.sea)&&(["SEP","TMG"] as const).every(aircraftClass=>privileges.some(item=>item.aircraftClass===aircraftClass&&item.dated));
  const item=named(evaluateClassRevalidation({aircraftClass:privilege.aircraftClass,validUntil:privilege.dated.validUntil,qualificationId:privilege.dated.qualificationId,flights,evidence,today,combineSepTmg}),privilege);
  if(privilege.flightsAttributable||item.badge!=="READY")return item;
  return{...item,status:"attention",badge:"LIMITED DATA",summary:LAND_SEA_SUMMARY(privilege.label),note:withNote(item,LAND_SEA_NOTE),meta:{...item.meta,ratingIssue:"land-sea"}};
}
