import assert from "node:assert/strict";
import { beforeEach,test } from "node:test";
import { changedFields,claimDrafts,clearAllDrafts,DRAFT_MAX_AGE,draftForm,draftKey,draftOwner,fieldId,differences,listDrafts,planRestore,saveDraft,type DraftField,type DraftStorage,type FormDraft } from "../lib/form-draft.ts";
import { draftPlace,fieldLabel,withFlight } from "../lib/form-draft-names.ts";
import { trackDigest } from "../lib/track-digest.ts";

const NOW=1_800_000_000_000;
let values:Map<string,string>,storage:DraftStorage;
beforeEach(()=>{
  values=new Map();
  storage={get length(){return values.size},key:index=>[...values.keys()][index]??null,getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)},removeItem:key=>{values.delete(key)}};
});
const text=(name:string,value:string,rest:Partial<DraftField>={}):DraftField=>({name,value,index:0,...rest});
const draft=(fields:DraftField[],before:DraftField[]=[],savedAt=NOW,version="",own=fields.map(fieldId)):FormDraft=>({savedAt,version,fields,before,own});
const keep=(userId:number,form:string,slot:string,savedAt=NOW)=>saveDraft(storage,draftKey(userId,form,slot),userId,draft([text("note",slot)],[],savedAt));

test("an entry is kept and offered only for the user who owns the store",()=>{
  assert.equal(keep(1,"flight-new","a"),"not-owner","nobody is signed in");
  claimDrafts(storage,1,NOW);
  assert.equal(keep(1,"flight-new","a"),"saved");
  assert.equal(keep(2,"flight-new","b"),"not-owner");
  assert.deepEqual(listDrafts(storage,2,null,NOW),[]);
  claimDrafts(storage,1,NOW);assert.equal(listDrafts(storage,1,"flight-new",NOW).length,1,"signing in again keeps it");
});

test("another user signing in, and signing out, remove every entry and nothing else",()=>{
  values.set("theme","dark");
  claimDrafts(storage,1,NOW);keep(1,"flight-new","a");keep(1,"flight:12","b");
  claimDrafts(storage,11,NOW);assert.deepEqual([...values.keys()],["theme","flytally:draft-owner"]);
  keep(11,"settings","c");clearAllDrafts(storage);
  assert.deepEqual([...values],[["theme","dark"]]);assert.equal(draftOwner(storage),null);
});

test("entries are listed per form, newest first, and unusable or old ones are dropped",()=>{
  claimDrafts(storage,1,NOW);
  keep(1,"flight:1","old",NOW-5);keep(1,"flight:1","new",NOW);keep(1,"flight:12","other",NOW);keep(1,"flight:1","expired",NOW-DRAFT_MAX_AGE-1);
  for(const broken of ["{","null",'{"savedAt":1}',JSON.stringify({savedAt:NOW,version:"",fields:[{name:1}],before:[],own:[]})])values.set(draftKey(1,"flight:1",`broken-${broken.length}`),broken);
  assert.deepEqual(listDrafts(storage,1,"flight:1",NOW).map(item=>item.fields[0].value),["new","old"]);
  assert.deepEqual(listDrafts(storage,1,null,NOW).map(draftForm).sort(),["flight:1","flight:1","flight:12"]);
  assert.equal([...values.keys()].filter(key=>key.includes(":1:")).length,3);
});

test("a full or missing storage is reported and never throws",()=>{
  claimDrafts(storage,1,NOW);storage.setItem=()=>{throw new Error("QuotaExceededError")};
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

test("old and unusable entries of every form are removed when the page is opened",()=>{
  claimDrafts(storage,1,NOW);keep(1,"flight:99999","gone",NOW-DRAFT_MAX_AGE-1);keep(1,"fstd-new","kept",NOW-DRAFT_MAX_AGE);values.set(draftKey(1,"settings","x"),"{");
  claimDrafts(storage,1,NOW);
  assert.deepEqual(listDrafts(storage,1,null,NOW).map(draftForm),["fstd-new"]);assert.equal([...values.keys()].length,2);
  assert.equal(DRAFT_MAX_AGE,7*86_400_000);
});

test("on a newer record only what the pilot chose is put in, and every difference is named",()=>{
  const before=[text("aircraft","A"),text("note",""),text("operation","SP"),text("landing","10:00")];
  // Choosing aircraft B made the form set the operation to MP.
  const entry=draft([text("aircraft","B"),text("note","Mine"),text("operation","MP"),text("landing","10:00")],before,NOW,"1",[fieldId(text("aircraft","B")),fieldId(text("note","Mine"))]);
  const record=[text("aircraft","A"),text("note","Theirs"),text("operation","SP"),text("landing","10:30")],plan=planRestore(entry,record,true);
  assert.deepEqual(plan.fields.map(field=>field.name),["aircraft","note"],"the derived operation is not the pilot's choice, and the newer landing time stays");
  assert.deepEqual(plan.derived.map(field=>field.name),["operation"]);
  const after=[text("aircraft","B"),text("note","Mine"),text("operation","MP"),text("landing","10:30"),text("hint","")];
  assert.deepEqual(differences(record,after).map(({now,saved})=>[now?.name,now?.value,saved?.value]),[["aircraft","B","A"],["note","Mine","Theirs"],["operation","MP","SP"]]);
  assert.deepEqual(differences([text("pf","yes")],[]).map(({now,saved})=>[now,saved?.value]),[[undefined,"yes"]],"a value that disappeared is a difference");
});

test("values that belong together are never mixed from two versions",()=>{
  const set=(landings:string,takeoffs:string)=>[text("landings",landings,{set:"Movements"}),text("takeoffs",takeoffs,{set:"Movements"})];
  for(const [mine,record] of [[set("1","1"),set("5","0")],[set("3","3"),set("1","0")]]){
    const plan=planRestore(draft([...mine,text("note","Mine")],[...set("1","0"),text("note","")],NOW,"1"),[...record,text("note","")],true);
    assert.deepEqual(plan.fields.map(field=>field.name),["note"]);
    assert.deepEqual(plan.held.map(({name,mine:yours,saved})=>[name,yours.length,saved.length]),[["Movements",2,2]]);
  }
  const untouched=planRestore(draft([...set("1","0"),text("note","Mine")],[...set("1","0"),text("note","")],NOW,"1"),[...set("5","5"),text("note","")],true);
  assert.deepEqual([untouched.held,untouched.fields.map(field=>field.name)],[[],["note"]],"the newer values stay without a question");
});

test("rows changed on both sides are never replaced; they are handed back to the pilot",()=>{
  const before=row("Fuel","10",0),entry=draft([...row("Fuel","12",0)],before,NOW,"1");
  const plan=planRestore(entry,[...before,...row("Handling","20",1)],true);
  assert.deepEqual([plan.groups,plan.fields],[[],[]]);assert.deepEqual(plan.held.map(item=>[item.name,item.mine.length,item.saved.length]),[["Expenses",2,4]]);
  assert.deepEqual(planRestore(entry,before,true).groups,["expenses"],"untouched rows take the pilot's change");
});

test("internal field names never reach the pilot, and every kept entry has a page",()=>{
  assert.equal(withFlight("part_0_blockTimesConfirmed",fieldLabel("part_0_blockTimesConfirmed")),"Flight 1 · Block times confirmed");
  for(const name of ["part_1_roleCrew_actualPicMode","connectedPicUserId","aircraft_make","billingBasis"])assert.doesNotMatch(fieldLabel(name),/_|[a-z][A-Z]|part|user id/,name);
  for(const form of ["flight:7","gps-import","fstd:3","licence:1","rating-new:2","document-new","training-candidate:FLYTALLY-FLIGHT:4","recency-evidence-spl","settings","aircraft-rate:OK-ABC"])assert.match(draftPlace(form).href,/^\//,form);
  assert.equal(draftPlace("flight:7").href,"/flights/7");
});

test("two recordings of the same length have different digests",()=>{
  const track=(date:string)=>[1,2,3].map(minute=>({lat:50.1,lon:14.1+minute/100,alt:300,time:`${date}T16:0${minute}:00Z`}));
  assert.equal(trackDigest(track("2026-11-05")),trackDigest(track("2026-11-05")));
  assert.notEqual(trackDigest(track("2026-11-05")),trackDigest(track("2026-11-20")));
});
