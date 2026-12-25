import assert from "node:assert/strict";
import { beforeEach,test } from "node:test";
import { changedFields,claimDrafts,clearAllDrafts,DRAFT_MAX_AGE,draftForm,draftKey,draftOwner,listDrafts,planRestore,saveDraft,type DraftField,type DraftStorage,type FormDraft } from "../lib/form-draft.ts";

const NOW=1_800_000_000_000;
let values:Map<string,string>,storage:DraftStorage;
beforeEach(()=>{
  values=new Map();
  storage={get length(){return values.size},key:index=>[...values.keys()][index]??null,getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)},removeItem:key=>{values.delete(key)}};
});
const text=(name:string,value:string,rest:Partial<DraftField>={}):DraftField=>({name,value,index:0,...rest});
const draft=(fields:DraftField[],before:DraftField[]=[],savedAt=NOW,version=""):FormDraft=>({savedAt,version,fields,before});
const keep=(userId:number,form:string,slot:string,savedAt=NOW)=>saveDraft(storage,draftKey(userId,form,slot),userId,draft([text("note",slot)],[],savedAt));

test("an entry is kept and offered only for the user who owns the store",()=>{
  assert.equal(keep(1,"flight-new","a"),"not-owner","nobody is signed in");
  claimDrafts(storage,1);
  assert.equal(keep(1,"flight-new","a"),"saved");
  assert.equal(keep(2,"flight-new","b"),"not-owner");
  assert.deepEqual(listDrafts(storage,2,null,NOW),[]);
  claimDrafts(storage,1);assert.equal(listDrafts(storage,1,"flight-new",NOW).length,1,"signing in again keeps it");
});

test("another user signing in, and signing out, remove every entry and nothing else",()=>{
  values.set("theme","dark");
  claimDrafts(storage,1);keep(1,"flight-new","a");keep(1,"flight:12","b");
  claimDrafts(storage,11);assert.deepEqual([...values.keys()],["theme","flytally:draft-owner"]);
  keep(11,"settings","c");clearAllDrafts(storage);
  assert.deepEqual([...values],[["theme","dark"]]);assert.equal(draftOwner(storage),null);
});

test("entries are listed per form, newest first, and unusable or old ones are dropped",()=>{
  claimDrafts(storage,1);
  keep(1,"flight:1","old",NOW-5);keep(1,"flight:1","new",NOW);keep(1,"flight:12","other",NOW);keep(1,"flight:1","expired",NOW-DRAFT_MAX_AGE-1);
  for(const broken of ["{","null",'{"savedAt":1}',JSON.stringify({savedAt:NOW,version:"",fields:[{name:1}],before:[]})])values.set(draftKey(1,"flight:1",`broken-${broken.length}`),broken);
  assert.deepEqual(listDrafts(storage,1,"flight:1",NOW).map(item=>item.fields[0].value),["new","old"]);
  assert.deepEqual(listDrafts(storage,1,null,NOW).map(draftForm).sort(),["flight:1","flight:1","flight:12"]);
  assert.equal([...values.keys()].filter(key=>key.includes(":1:")).length,3);
});

test("a full or missing storage is reported and never throws",()=>{
  claimDrafts(storage,1);storage.setItem=()=>{throw new Error("QuotaExceededError")};
  assert.equal(keep(1,"flight-new","a"),"unavailable");
});

const row=(label:string,amount:string,index:number)=>[text("expenseLabel",label,{group:"expenses",index}),text("expenseAmount",amount,{group:"expenses",index})];
test("changes are found per field, and repeated rows count as one value",()=>{
  const before=[text("note",""),text("role","PIC"),text("night","yes",{checked:false}),...row("Fuel","10",0),...row("Landing","5",1)];
  assert.deepEqual(changedFields(before,before),{groups:[],fields:[]});
  const now=[text("note","Wind"),text("role","PIC"),text("night","yes",{checked:true}),...row("Landing","5",0)];
  assert.deepEqual(changedFields(before,now),{groups:["expenses"],fields:[now[0],now[2],now[3],now[4]]});
  assert.deepEqual(changedFields(before,before.slice(0,3)),{groups:["expenses"],fields:[]},"all rows removed");
});

test("on the same record the whole entry comes back, including values the pilot set back",()=>{
  const before=[text("aircraft","A"),text("billing","BLOCK")],entry=draft([text("aircraft","B"),text("billing","BLOCK")],before,NOW,"1");
  assert.deepEqual(planRestore(entry,before,false).fields,entry.fields,"the form may suggest another billing for B");
});

test("on a newer record only the pilot's changes are put in, and double changes are named",()=>{
  const before=[text("note",""),text("arrival","LKLT"),text("landing","10:00")],entry=draft([text("note","Mine"),text("arrival","LKPR"),text("landing","10:00")],before,NOW,"1");
  const current=[text("note","Theirs"),text("arrival","LKLT"),text("landing","10:30")],plan=planRestore(entry,current,true);
  assert.deepEqual(plan.fields.map(field=>field.name),["note","arrival"],"the newer landing time stays");
  assert.deepEqual(plan.replaced.map(({field,current:saved})=>[field.value,saved.value]),[["Mine","Theirs"]]);
});

test("rows changed on both sides are never replaced; they are handed back to the pilot",()=>{
  const before=row("Fuel","10",0),entry=draft([...row("Fuel","12",0)],before,NOW,"1");
  const plan=planRestore(entry,[...before,...row("Handling","20",1)],true);
  assert.deepEqual([plan.groups,plan.fields],[[],[]]);assert.deepEqual(plan.held.map(field=>field.value),["Fuel","12"]);
  assert.deepEqual(planRestore(entry,before,true).groups,["expenses"],"untouched rows take the pilot's change");
});
