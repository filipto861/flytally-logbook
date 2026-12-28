import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { before,test } from "node:test";
import { actAs,bootstrapProductionSchema,importServerModule } from "./server-modules.ts";
import { useComponentModules } from "./render-page.ts";

// A date typed into a credential form is either stored or refused. It is never dropped while the page
// says that the record was saved.
const enabled=process.env.FLYTALLY_POSTGRES_INTEGRATION==="1",databaseUrl=process.env.DATABASE_URL??"",PILOT=9001;
type Fields=Record<string,string>;
type Result={error?:string;success?:string};
type Actions=Record<"addPilotLicence"|"savePilotLicence"|"addQualification"|"saveQualification"|"addDocumentCredential"|"saveDocumentCredential",(form:FormData)=>Promise<Result>>;
let actions:Actions;

function psql(statement:string){
  const result=spawnSync("psql",["-d",databaseUrl,"-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}
const form=(values:Fields)=>{const data=new FormData();for(const[key,value]of Object.entries(values))data.set(key,value);return data};
const table=(name:string)=>psql(`SELECT COALESCE(json_agg(t ORDER BY id),'[]')::text FROM ${name} t WHERE user_id=${PILOT}`);
const newest=(name:string)=>psql(`SELECT MAX(id) FROM ${name} WHERE user_id=${PILOT}`);

const LICENCE:Fields={licence_type:"PPL(A)",licence_number:"VAL-1",authority:"CAA",country:"CZ",logbook_scope:"EASA",holder_address:""};
const RATING:Fields={qualification_type:"SEP(LAND)",certificate_reference:"VAL-R"};
const DOCUMENT:Fields={document_type:"Medical Class 2",label:"Medical Class 2",warning_days:"30"};
const CONTRADICTIONS:Array<[Fields,RegExp]>=[
  [{validity_mode:"unlimited",valid_until:"2027-05-31"},/“Valid until” date, but Validity is set to “Unlimited”/],
  [{validity_mode:"unlimited",recency_until:"2027-05-31"},/“Recency until” date, but Validity is set to “Unlimited”/],
  [{validity_mode:"recency",recency_until:"2027-05-31",valid_until:"2027-05-31"},/“Valid until” date, but Validity is set to “Recency”/],
  [{validity_mode:"date",valid_until:"2027-05-31",recency_until:"2027-05-31"},/“Recency until” date, but Validity is set to “Expiry date”/],
];

before(async()=>{
  if(!enabled)return;
  bootstrapProductionSchema();
  useComponentModules();
  actions=await importServerModule<Actions>("app/(protected)/profile/actions.ts");
  actAs(PILOT);
});

test("a date that contradicts the chosen validity is refused on add and on edit, and nothing changes",{skip:!enabled},async()=>{
  assert.equal((await actions.addPilotLicence(form({...LICENCE,validity_mode:"date",valid_until:"2027-01-31"}))).success,"Licence saved.");
  const licence=newest("pilot_licences"),rating={...RATING,licence_id:licence};
  assert.equal((await actions.addQualification(form({...rating,validity_mode:"date",valid_until:"2027-02-28"}))).success,"Rating saved.");
  assert.equal((await actions.addDocumentCredential(form({...DOCUMENT,validity_mode:"date",valid_until:"2027-03-31"}))).success,"Document saved.");
  const forms:Array<[keyof Actions,string,Fields]>=[
    ["addPilotLicence","pilot_licences",{...LICENCE,licence_number:"VAL-2"}],["savePilotLicence","pilot_licences",{...LICENCE,id:licence}],
    ["addQualification","pilot_qualifications",{...rating,certificate_reference:"VAL-R2"}],["saveQualification","pilot_qualifications",{...rating,id:newest("pilot_qualifications")}],
    ["addDocumentCredential","user_expiries",{...DOCUMENT,document_type:"LAPL Medical"}],["saveDocumentCredential","user_expiries",{...DOCUMENT,id:newest("user_expiries")}],
  ];
  for(const[name,source,values]of forms){
    const version:Fields=values.id?{rowVersion:psql(`SELECT xmin::text FROM ${source} WHERE id=${values.id}`)}:{},before=[table(source),table("user_expiries")];
    for(const[validity,message]of CONTRADICTIONS){
      const refused=await actions[name](form({...values,...version,...validity}));
      assert.match(refused.error??"",message,`${name} ${JSON.stringify(validity)}`);
      assert.equal(refused.success,undefined);
    }
    assert.deepEqual([table(source),table("user_expiries")],before,name);
  }
});

test("the date of the chosen validity is stored, and an unlimited record needs none",{skip:!enabled},async()=>{
  const stored=(number:string)=>psql(`SELECT validity_mode||'|'||COALESCE(valid_until::text,'')||'|'||COALESCE(recency_until::text,'') FROM pilot_licences WHERE user_id=${PILOT} AND licence_number='${number}'`);
  for(const[number,validity,expected]of [
    ["OK-1",{validity_mode:"unlimited",valid_until:"",recency_until:""},"unlimited||"],["OK-2",{validity_mode:"date",valid_until:"2027-05-31"},"date|2027-05-31|"],["OK-3",{validity_mode:"recency",recency_until:"2027-05-31"},"recency||2027-05-31"],
  ] as Array<[string,Fields,string]>){
    assert.equal((await actions.addPilotLicence(form({...LICENCE,licence_number:number,...validity}))).error,undefined,number);
    assert.equal(stored(number),expected);
  }
});
