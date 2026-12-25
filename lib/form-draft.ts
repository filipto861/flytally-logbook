// Entries that were typed but not saved, kept in this browser until they are saved, discarded or the
// pilot signs out. Every entry belongs to one user id: it is written only while that user is the owner of
// the store, and it is removed as soon as somebody else signs in. Nothing here decides to fill a form in.

export type DraftField={
  name:string;
  value:string;
  /** Position among the controls with the same name, for repeated fields. */
  index:number;
  /** Checkboxes keep their state; a radio button is stored only while it is selected. */
  checked?:boolean;
  /** Repeated rows are kept together, because removing a row changes the others. */
  group?:string;
  /** Values that depend on each other, for example landings and pilot-flying counts. The name is shown. */
  set?:string;
  /** What the pilot sees next to the field. */
  label?:string;
  /** The text of the chosen option, where that is not the value itself. */
  shown?:string;
};
export type FormDraft={
  savedAt:number;
  /** The version of the record the form was opened with; "" for a new record. */
  version:string;
  fields:DraftField[];
  /** The fields as they were when the form was opened. They tell what the pilot changed. */
  before:DraftField[];
  /** The fields the pilot typed or chose, by fieldId(). The form may have changed others because of them. */
  own:string[];
  /** Values that are not form fields, for example where a GPS track was split. */
  extra?:unknown;
};
export type StoredDraft=FormDraft&{key:string};
export type DraftStorage=Pick<Storage,"getItem"|"setItem"|"removeItem"|"key"|"length">;

export const DRAFT_PREFIX="flytally:draft:v1:";
export const DRAFT_OWNER="flytally:draft-owner";
export const DRAFT_MAX_AGE=7*24*60*60*1000;

const userPrefix=(userId:number)=>`${DRAFT_PREFIX}${userId}:`;
const formPrefix=(userId:number,form:string)=>`${userPrefix(userId)}${encodeURIComponent(form)}:`;
export const draftKey=(userId:number,form:string,slot:string)=>`${formPrefix(userId,form)}${slot}`;
const keys=(storage:DraftStorage)=>Array.from({length:storage.length},(_,index)=>storage.key(index)).filter((key):key is string=>Boolean(key?.startsWith(DRAFT_PREFIX)));

export const draftOwner=(storage:DraftStorage)=>storage.getItem(DRAFT_OWNER);
const usable=(draft:FormDraft|null,now:number):draft is FormDraft=>draft!==null&&now-draft.savedAt<=DRAFT_MAX_AGE;
/** The signed-in user owns the store. Entries of anybody else are removed first, and so are old ones of any form. */
export function claimDrafts(storage:DraftStorage,userId:number,now:number){
  for(const key of keys(storage))if(!key.startsWith(userPrefix(userId))||!usable(parseDraft(storage.getItem(key)),now))storage.removeItem(key);
  storage.setItem(DRAFT_OWNER,String(userId));
}
export function clearAllDrafts(storage:DraftStorage){
  for(const key of keys(storage))storage.removeItem(key);
  storage.removeItem(DRAFT_OWNER);
}
export function saveDraft(storage:DraftStorage,key:string,userId:number,draft:FormDraft):"saved"|"not-owner"|"unavailable"{
  try{
    if(draftOwner(storage)!==String(userId)||!key.startsWith(userPrefix(userId)))return"not-owner";
    storage.setItem(key,JSON.stringify(draft));
    return"saved";
  }catch{return"unavailable"}
}

const isField=(value:unknown):value is DraftField=>{const field=value as DraftField|null;return typeof field?.name==="string"&&typeof field.value==="string"&&Number.isInteger(field.index)};
export function parseDraft(raw:string|null):FormDraft|null{
  try{
    const value=JSON.parse(raw??"") as FormDraft|null;
    return value&&typeof value.savedAt==="number"&&typeof value.version==="string"&&[value.fields,value.before].every(fields=>Array.isArray(fields)&&fields.every(isField))&&Array.isArray(value.own)?value:null;
  }catch{return null}
}
/** The kept entries of a user, newest first. Without `form`, of every form. Unusable and old ones are removed. */
export function listDrafts(storage:DraftStorage,userId:number,form:string|null,now:number):StoredDraft[]{
  const prefix=form===null?userPrefix(userId):formPrefix(userId,form),found:StoredDraft[]=[];
  for(const key of keys(storage)){
    if(!key.startsWith(prefix))continue;
    const draft=parseDraft(storage.getItem(key));
    if(!usable(draft,now))storage.removeItem(key);
    else found.push({...draft,key});
  }
  return found.sort((a,b)=>b.savedAt-a.savedAt);
}
/** The form an entry belongs to, as given to draftKey(). */
export const draftForm=(draft:StoredDraft)=>decodeURIComponent(draft.key.slice(DRAFT_PREFIX.length).split(":")[1]??"");

export const fieldId=(field:DraftField)=>[field.name,field.index,field.checked===undefined?"":field.value].join("|");
const same=(a:DraftField|undefined,b:DraftField|undefined)=>a?.value===b?.value&&a?.checked===b?.checked;
const textOf=(fields:DraftField[],belongs:(field:DraftField)=>boolean)=>JSON.stringify(fields.filter(belongs).map(({name,value,index,checked})=>[name,value,index,checked]).sort());
const inGroup=(group:string)=>(field:DraftField)=>field.group===group,inSet=(set:string)=>(field:DraftField)=>field.set===set;
const names=(fields:DraftField[],kind:"group"|"set")=>[...new Set(fields.flatMap(field=>field[kind]??[]))];
/** The fields that differ from the ones the form was opened with. A changed group is returned whole. */
export function changedFields(before:DraftField[],now:DraftField[]){
  const groups=names([...before,...now],"group").filter(group=>textOf(before,inGroup(group))!==textOf(now,inGroup(group))),opened=new Map(before.map(field=>[fieldId(field),field]));
  return{groups,fields:now.filter(field=>field.group!==undefined?groups.includes(field.group):!same(field,opened.get(fieldId(field))))};
}

export type DraftPlan={
  /** What to fill in. */
  fields:DraftField[];
  /** Groups whose rows are replaced by those in `fields`, even when there are none left. */
  groups:string[];
  /** Values the form derived itself last time. It normally derives them again; the pilot hears of it when not. */
  derived:DraftField[];
  /** Values that belong together and are left as saved. The pilot sees both and decides. */
  held:Array<{name:string;mine:DraftField[];saved:DraftField[]}>;
};
/**
 * How to put a kept entry back. On the record it was made from, the form becomes what it was. On a newer
 * record only what the pilot typed or chose is put in. Values that depend on each other are not mixed
 * from two versions: a set that either side changed, and rows that both sides changed, stay as saved.
 */
export function planRestore(draft:FormDraft,record:DraftField[],newer:boolean):DraftPlan{
  if(!newer)return{fields:draft.fields,groups:names([...draft.before,...draft.fields],"group"),derived:[],held:[]};
  const own=new Set(draft.own),mine=changedFields(draft.before,draft.fields),differs=(belongs:(field:DraftField)=>boolean)=>({mine:textOf(draft.before,belongs)!==textOf(draft.fields,belongs),theirs:textOf(draft.before,belongs)!==textOf(record,belongs)});
  const heldGroups=mine.groups.filter(group=>differs(inGroup(group)).theirs&&textOf(draft.fields,inGroup(group))!==textOf(record,inGroup(group)));
  const sets=names([...draft.before,...draft.fields,...record],"set"),heldSets=sets.filter(set=>differs(inSet(set)).mine&&textOf(draft.fields,inSet(set))!==textOf(record,inSet(set)));
  const held=[...heldSets.map(name=>({name,belongs:inSet(name)})),...heldGroups.map(name=>({name:name.replace(/^./,letter=>letter.toUpperCase()),belongs:inGroup(name)}))];
  return{
    fields:mine.fields.filter(field=>field.group!==undefined?!heldGroups.includes(field.group):field.set===undefined&&own.has(fieldId(field))),
    groups:mine.groups.filter(group=>!heldGroups.includes(group)),
    derived:mine.fields.filter(field=>field.group===undefined&&field.set===undefined&&!own.has(fieldId(field))),
    held:held.map(({name,belongs})=>({name,mine:draft.fields.filter(belongs),saved:record.filter(belongs)})),
  };
}

export type DraftDifference={now?:DraftField;saved?:DraftField};
const blank=(field:DraftField|undefined)=>!field||(field.checked===undefined?!field.value.trim():!field.checked);
/** Every value in which the form differs from the saved record, whoever or whatever changed it. */
export function differences(record:DraftField[],now:DraftField[]):DraftDifference[]{
  const saved=new Map(record.map(field=>[fieldId(field),field])),current=new Map(now.map(field=>[fieldId(field),field]));
  return[...new Set([...current.keys(),...saved.keys()])].map(id=>({now:current.get(id),saved:saved.get(id)})).filter(item=>!same(item.now,item.saved)&&!(blank(item.now)&&blank(item.saved)));
}
