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
  /** What the pilot sees next to the field. */
  label?:string;
};
export type FormDraft={
  savedAt:number;
  /** The version of the record the form was opened with; "" for a new record. */
  version:string;
  fields:DraftField[];
  /** The fields as they were when the form was opened. They tell what the pilot changed. */
  before:DraftField[];
  /** Values that are not form fields, for example where a GPS track was split. */
  extra?:unknown;
};
export type StoredDraft=FormDraft&{key:string};
export type DraftStorage=Pick<Storage,"getItem"|"setItem"|"removeItem"|"key"|"length">;

export const DRAFT_PREFIX="flytally:draft:v1:";
export const DRAFT_OWNER="flytally:draft-owner";
export const DRAFT_MAX_AGE=14*24*60*60*1000;

const userPrefix=(userId:number)=>`${DRAFT_PREFIX}${userId}:`;
const formPrefix=(userId:number,form:string)=>`${userPrefix(userId)}${encodeURIComponent(form)}:`;
export const draftKey=(userId:number,form:string,slot:string)=>`${formPrefix(userId,form)}${slot}`;
const keys=(storage:DraftStorage)=>Array.from({length:storage.length},(_,index)=>storage.key(index)).filter((key):key is string=>Boolean(key?.startsWith(DRAFT_PREFIX)));

export const draftOwner=(storage:DraftStorage)=>storage.getItem(DRAFT_OWNER);
/** The signed-in user owns the store. Entries of anybody else are removed first. */
export function claimDrafts(storage:DraftStorage,userId:number){
  for(const key of keys(storage))if(!key.startsWith(userPrefix(userId)))storage.removeItem(key);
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
    return value&&typeof value.savedAt==="number"&&typeof value.version==="string"&&[value.fields,value.before].every(fields=>Array.isArray(fields)&&fields.every(isField))?value:null;
  }catch{return null}
}
/** The kept entries of a user, newest first. Without `form`, of every form. Unusable and old ones are removed. */
export function listDrafts(storage:DraftStorage,userId:number,form:string|null,now:number):StoredDraft[]{
  const prefix=form===null?userPrefix(userId):formPrefix(userId,form),found:StoredDraft[]=[];
  for(const key of keys(storage)){
    if(!key.startsWith(prefix))continue;
    const draft=parseDraft(storage.getItem(key));
    if(!draft||now-draft.savedAt>DRAFT_MAX_AGE)storage.removeItem(key);
    else found.push({...draft,key});
  }
  return found.sort((a,b)=>b.savedAt-a.savedAt);
}
/** The form an entry belongs to, as given to draftKey(). */
export const draftForm=(draft:StoredDraft)=>decodeURIComponent(draft.key.slice(DRAFT_PREFIX.length).split(":")[1]??"");

const sameField=(a:DraftField,b:DraftField)=>a.name===b.name&&a.index===b.index&&(a.checked===undefined||a.value===b.value);
const equalField=(a:DraftField,b:DraftField|undefined)=>b!==undefined&&a.value===b.value&&a.checked===b.checked;
const groupText=(fields:DraftField[],group:string)=>JSON.stringify(fields.filter(field=>field.group===group).map(({name,value,index,checked})=>[name,value,index,checked]));
/** The fields that differ from the ones the form was opened with. A changed group is returned whole. */
export function changedFields(before:DraftField[],now:DraftField[]){
  const groups=[...new Set([...before,...now].flatMap(field=>field.group??[]))].filter(group=>groupText(before,group)!==groupText(now,group));
  return{groups,fields:now.filter(field=>field.group!==undefined?groups.includes(field.group):!equalField(field,before.find(item=>sameField(item,field))))};
}

export type DraftPlan={
  /** What to fill in. */
  fields:DraftField[];
  /** Groups whose rows are replaced by those in `fields`, even when there are none left. */
  groups:string[];
  /** Fields that were also changed elsewhere, with the value that is saved now. */
  replaced:Array<{field:DraftField;current:DraftField}>;
  /** Rows that are not filled in, because the saved rows were changed elsewhere too. */
  held:DraftField[];
};
/**
 * How to put a kept entry back. On the record it was made from, the form becomes what it was. On a newer
 * record only the pilot's own changes are put in, and everything changed on both sides is named.
 */
export function planRestore(draft:FormDraft,current:DraftField[],newer:boolean):DraftPlan{
  if(!newer)return{fields:draft.fields,groups:[...new Set([...draft.before,...draft.fields].flatMap(field=>field.group??[]))],replaced:[],held:[]};
  const mine=changedFields(draft.before,draft.fields),clashing=mine.groups.filter(group=>groupText(draft.before,group)!==groupText(current,group)&&groupText(draft.fields,group)!==groupText(current,group));
  const fields=mine.fields.filter(field=>field.group===undefined||!clashing.includes(field.group)),replaced:DraftPlan["replaced"]=[];
  for(const field of fields){
    const saved=field.group===undefined?current.find(item=>sameField(item,field)):undefined;
    if(saved&&!equalField(saved,draft.before.find(item=>sameField(item,field)))&&!equalField(saved,field))replaced.push({field,current:saved});
  }
  return{fields,groups:mine.groups.filter(group=>!clashing.includes(group)),replaced,held:mine.fields.filter(field=>field.group!==undefined&&clashing.includes(field.group))};
}
