// Child process for postgres-sign-in.test.ts: one wrong-password sign-in, started at a shared moment.
// Separate processes are needed because lib/local-postgres.ts runs queries synchronously, so
// statements only overlap in the database when they come from different processes.
import { importServerModule } from "./server-modules.ts";
import { form,requestFrom,runAction,useRequestStubs } from "./request-context.ts";

type Login=(state:object,data:FormData)=>Promise<{error?:string}>;
useRequestStubs();
const [email,address]=process.argv.slice(2);
const {login}=await importServerModule<{login:Login}>("app/login/actions.ts");
const {ensureDatabaseOptimizations}=await importServerModule<{ensureDatabaseOptimizations:()=>Promise<void>}>("lib/db-optimization.ts");
await ensureDatabaseOptimizations();
requestFrom(address);
process.stdout.write("ready\n");
process.stdin.once("data",async()=>{
  const outcome=await runAction(()=>login({},form({email,password:"not-the-password"})));
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
  process.exit(0);
});
