import { spawnSync } from "node:child_process";

function read(statement:string){
  const result=spawnSync("psql",["-d",process.env.DATABASE_URL??"","-X","-v","ON_ERROR_STOP=1","-qAt"],{input:statement,encoding:"utf8"});
  if(result.status!==0)throw new Error(result.stderr);
  return result.stdout.trim();
}
const filled=(form:FormData,values:Record<string,string>)=>{for(const [name,value] of Object.entries(values))if(!form.has(name))form.set(name,value);return form};
/** Sends a flight edit the way a page that was opened just now does: with the versions of the stored record. */
export const editOpenedNow=<State>(update:(id:number,state:State,form:FormData)=>Promise<State>)=>(id:number,state:State,form:FormData)=>update(id,state,filled(form,{
  rowVersion:read(`SELECT xmin::text FROM flights WHERE id=${Number(id)}`),
  expensesVersion:read(`SELECT COALESCE(string_agg(id::text,',' ORDER BY id),'') FROM flight_expenses WHERE flight_id=${Number(id)}`),
}));
/** Opens a correction of the revision that is certified now. */
export const correctOpenedNow=<Result>(correct:(id:number,form:FormData)=>Promise<Result>)=>(id:number,form:FormData)=>correct(id,filled(form,{recordRevision:read(`SELECT COALESCE(record_revision,1) FROM flights WHERE id=${Number(id)}`)}));
/** Sends an FSTD session edit with the version of the stored session. */
export const sessionOpenedNow=<State>(update:(state:State,form:FormData)=>Promise<State>)=>(state:State,form:FormData)=>update(state,filled(form,{rowVersion:read(`SELECT xmin::text FROM fstd_sessions WHERE id=${Number(form.get("id"))}`)}));
/** Certifies the flight as it is stored now. */
export const certifyOpenedNow=<Result>(certify:(id:number,form:FormData)=>Promise<Result>)=>(id:number,form:FormData)=>certify(id,filled(form,{rowVersion:read(`SELECT xmin::text FROM flights WHERE id=${Number(id)}`)}));
