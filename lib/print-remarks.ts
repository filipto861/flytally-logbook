import { isLaplRefresherPurpose } from "./flight-purpose.ts";
import { isAuxiliaryLogbookRole } from "./logbook-print.ts";

/** Markers are printed as their own element, so remarks of any length can never push them off the page. */
export type PrintRemarks={markers:string[];text:string;fullText:string;continued:boolean};

const text=(value:unknown)=>{const result=String(value??"").trim();return["nan","null","undefined"].includes(result.toLowerCase())?"":result};

function excerpt(full:string,limit:number):Pick<PrintRemarks,"text"|"fullText"|"continued">{
  const characters=[...full];
  if(characters.length<=limit)return{text:full,fullText:full,continued:false};
  const cut=characters.slice(0,limit).join(""),space=cut.search(/\s\S*$/);
  // Cut between words, unless the text has no usable space.
  return{text:(space>cut.length/2?cut.slice(0,space):cut).trimEnd(),fullText:full,continued:true};
}

/** `limit` is the number of characters that fit the row; longer remarks continue in full below the table. */
export function flightPrintRemarks(row:Record<string,unknown>,limit:number):PrintRemarks{
  const role=text(row.role).toUpperCase(),verification=[text(row.verification_name),text(row.verification_reference)].filter(Boolean).join(" · "),task=text(row.task),parts:string[]=[],markers:string[]=[];
  if(["SPIC","PICUS"].includes(role)&&verification)parts.push(`${role==="PICUS"?"PIC(US)":role}: ${verification}`);
  if(role==="CRUISE-RELIEF CO-PILOT")parts.push("CRCP");
  if(isLaplRefresherPurpose(row.purpose_code)){
    parts.push("FCL.140.A REFRESHER");
    const detail=task.replace(/^FCL[.]140[.]A refresher training\s*(?:·\s*)?/i,"").trim();if(detail)parts.push(detail);
  }else if(task)parts.push(task);
  if(text(row.note))parts.push(text(row.note));
  if(!row.certified_at)markers.push("DRAFT");
  if(text(row.instructor_approval_name))markers.push(`FI SIGNED: ${text(row.instructor_approval_name)}`);
  // The newest revocation of this certified revision, also when it has been signed again since.
  if(text(row.signature_revoked_on))markers.push(`SIGNATURE REVOKED ${text(row.signature_revoked_on)}: ${text(row.revoked_signature_name)||"—"}`);
  if(isAuxiliaryLogbookRole(role))markers.push(`${role} · NON-CREDITABLE`);
  return{markers,...excerpt(parts.join(" · "),limit)};
}

export function fstdPrintRemarks(row:Record<string,unknown>,limit:number):PrintRemarks{
  return{markers:row.certified_at?[]:["DRAFT"],...excerpt([text(row.instruction),text(row.remarks)].filter(Boolean).join(" · "),limit)};
}
