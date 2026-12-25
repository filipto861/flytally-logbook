// Does a type rating, as the pilot wrote it, name this helicopter? Only the helicopter's own saved
// names and codes are compared; nothing is looked up or guessed. No match means "not confirmed".

export type HelicopterIdentity={
  /** Manufacturer and model, for example "ROBINSON R-44 Raven". */
  names:string[];
  /** ICAO code or short type designator, for example "R44" or "EC35". Compared as a whole. */
  codes:string[];
};
type SavedType={make?:unknown;model?:unknown;type?:unknown;icao?:unknown};

const upper=(value:unknown)=>String(value??"").trim().toUpperCase().replace(/\s+/g," ");

export function helicopterIdentity(saved:readonly SavedType[]):HelicopterIdentity{
  const names=new Set<string>(),codes=new Set<string>();
  for(const row of saved){
    const model=upper(row.model),type=upper(row.type),icao=upper(row.icao);
    if(model)names.add(`${upper(row.make)} ${model}`.trim());
    if(/^[A-Z0-9]{2,4}$/.test(type))codes.add(type);else if(type)names.add(type);
    if(icao)codes.add(icao);
  }
  return{names:[...names],codes:[...codes]};
}

/** "EC135/635" is EC135 or EC635. A shortened later part such as the "B2" of "AS350B/B2" names no type by itself. */
function alternatives(rating:string):string[]{
  const parts=upper(rating).replace(/\(H\)$/,"").split("/").map(part=>part.trim()),letters=/^[A-Z]+[ -]*(?=\d)/.exec(parts[0])?.[0]??"";
  return parts.map((part,index)=>index&&/^\d/.test(part)?letters+part:part).filter((part,index)=>part.replace(/[^A-Z0-9]/g,"").length>=(index?3:2));
}

/** Words of a rating name; "R 44" and "R-44" are the one word R44. */
const words=(name:string)=>name.replace(/\b([A-Z]{1,3})[ -]+(?=\d)/g,"$1").split(/[^A-Z0-9]+/).filter(Boolean);

function wordPattern(word:string){
  const start=/^\d/.test(word)?"(?<![A-Z0-9])(?<![A-Z]-)":"(?<![A-Z0-9])";
  // One variant letter and number may follow a type number (206 -> 206B, 206L-4), but 206LT and 206L-ST are other types.
  const end=/^[A-Z]+$/.test(word)?"":/\d$/.test(word)?"(?:[A-Z](?:-?\\d+)?|-\\d+)?":"(?:-?\\d+)?";
  return new RegExp(`${start}${word.match(/[A-Z]+|\d+/g)!.join("[ -]*")}${end}(?![A-Z0-9-])`);
}

export function typeRatingNames(rating:string,helicopter:HelicopterIdentity):boolean{
  return alternatives(rating).some(name=>{
    if(helicopter.codes.includes(name.replace(/[^A-Z0-9]/g,"")))return true;
    const parts=words(name);
    return parts.length>0&&parts.every(word=>helicopter.codes.includes(word)||helicopter.names.some(text=>wordPattern(word).test(text)));
  });
}
