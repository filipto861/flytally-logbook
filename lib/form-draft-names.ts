/** What a kept entry belongs to, and the page where its form is. `form` is the key given to useFormDraft(). */
export function draftPlace(form:string):{title:string;href:string}{
  const[kind,id=""]=form.split(":"),credentials=(title:string,view:string)=>({title,href:`/credentials?view=${view}`});
  if(kind==="flight-new")return{title:"New flight",href:"/flights/new"};
  if(kind==="gps-import")return{title:"GPS import",href:"/flights/new"};
  if(kind==="flight")return{title:"Changes to a flight",href:`/flights/${id}`};
  if(kind==="flight-expenses")return{title:"Expenses of a flight",href:`/flights/${id}`};
  if(kind==="correction")return{title:"Correction of a flight",href:`/flights/${id}`};
  if(kind==="aircraft-new"||kind==="aircraft-quick")return{title:"New aircraft",href:kind==="aircraft-new"?"/database":"/flights/new"};
  if(kind==="aircraft")return{title:"Changes to an aircraft",href:"/database"};
  if(kind==="aircraft-rate")return{title:`Aircraft rate ${id}`.trim(),href:"/database"};
  if(kind.startsWith("fstd"))return{title:kind==="fstd-new"?"New FSTD session":"FSTD session",href:"/fstd"};
  if(kind.startsWith("licence"))return credentials("Licence","licences");
  if(kind.startsWith("rating"))return credentials("Rating","licences");
  if(kind.startsWith("document"))return credentials("Document","documents");
  if(kind.startsWith("training"))return credentials("Aircraft training","training");
  if(kind.startsWith("recency"))return credentials("Recency","recency&detail=1");
  return{title:kind==="settings"?"Settings":"Unsaved entry",href:"/profile"};
}

const NAMES:Record<string,string>={
  registration:"Registration",aircraftType:"Aircraft type",aircraftClass:"Aircraft class",evidence:"Logbook",regulatoryCategory:"Regulatory context",operationType:"Operation",engineType:"Engine",
  verificationName:"Supervisor name",verificationReference:"Supervisor reference",connectedPicUserId:"Connected PIC",actualPicMode:"Actual PIC source",purposeCodes:"Flight purpose",purposeCode:"Flight purpose",
  blockTimesConfirmed:"Block times confirmed",expenseEncoding:"Expense amount format",differences:"Aircraft endorsements",movementEvidenceRecorded:"Pilot flying (PF)",
};
/** A readable name for a field that shows no label of its own. An internal name never reaches the pilot. */
export function fieldLabel(name:string){
  const plain=name.replace(/^part_\d+_/,"").replace(/^roleCrew_/,"");
  return NAMES[plain]??plain.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").replace(/\b(user )?id\b/gi,"").trim().toLowerCase().replace(/^./,letter=>letter.toUpperCase());
}
/** Fields of a split import repeat, so they say which flight they belong to. */
export const withFlight=(name:string,label:string)=>{const part=/^part_(\d+)_/.exec(name);return part?`Flight ${Number(part[1])+1} · ${label}`:label};
