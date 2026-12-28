// Child process that runs one real server action as one pilot, so that two actions can overlap in the
// database. lib/local-postgres.ts runs queries synchronously, so one process cannot do that by itself.
// Arguments: pilot id, module, export, JSON array of arguments. {"form":{...}} becomes FormData.
import { actAs,actionResult,importServerModule } from "./server-modules.ts";
import { useComponentModules } from "./render-page.ts";

const [pilot,file,name,input]=process.argv.slice(2);
const argumentsOf=(JSON.parse(input) as unknown[]).map(value=>{
  const fields=(value as {form?:Record<string,string>}|null)?.form;
  if(!fields)return value;
  const form=new FormData();for(const [key,item] of Object.entries(fields))form.set(key,item);
  return form;
});
useComponentModules();
const module=await importServerModule<Record<string,(...args:unknown[])=>Promise<object|undefined>>>(file);
const {ensureRuntimeSchema}=await importServerModule<{ensureRuntimeSchema:()=>Promise<void>}>("lib/runtime-schema.ts");
await ensureRuntimeSchema();
actAs(Number(pilot));
process.stdout.write("ready\n");
process.stdin.once("data",async()=>{
  const outcome=await actionResult(module[name](...argumentsOf).then(state=>state??{}));
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
  process.exit(0);
});
