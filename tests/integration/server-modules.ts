// Loads real server modules (lib/*, app/*) inside an integration test process, against the
// disposable local PostgreSQL that the runner provides. "@/..." resolves to the repository,
// "server-only" is a no-op, and lib/db.ts talks to PostgreSQL through lib/local-postgres.ts.
//
// The full production-like schema comes from the same scripts the browser suite uses:
// tooling/bootstrap-browser-smoke-db.mjs (the real v1..v20 migrations and feature gates on a
// reconstructed pre-v1 base, plus fixture users) and tooling/apply-currency-v21-disposable.mjs
// (v21 and v22, schema-first).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { useServerModules as installServerModules } from "../../tooling/server-module-hooks.mjs";

const root=path.resolve(import.meta.dirname,"../..");

// Server actions need a request: the signed-in pilot, cache revalidation and redirects.
// Outside Next.js these three are replaced by the smallest honest stand-ins. Everything
// else in an action (parsing, authority, SQL, certification) is the real module.
const js=(source:string)=>`data:text/javascript,${encodeURIComponent(source)}`;
const REQUEST_MODULES:Record<string,string>={
  "@/lib/auth/require-user":js(`export async function requireUser(){const userId=globalThis.__flytallyTestUserId;if(!userId)throw new Error("actAs(userId) was not called");return{userId,role:"user",exp:0,sessionId:"integration-test"}}`),
  // Plain Node.js needs the file name; actions that only import it never read the request here.
  "next/headers":import.meta.resolve("next/headers.js"),
  "next/cache":js(`export function revalidatePath(){}export function revalidateTag(){}`),
  "next/navigation":js(`export function redirect(url){throw Object.assign(new Error("NEXT_REDIRECT"),{redirectTo:url})}export const unstable_rethrow=error=>{if(error?.redirectTo)throw error};export const unstable_isUnrecognizedActionError=()=>false;export function notFound(){throw new Error("NEXT_NOT_FOUND")}export const useRouter=()=>({push(){},replace(){},refresh(){},prefetch(){},back(){}}),usePathname=()=>"/",useSearchParams=()=>new URLSearchParams();`),
};

/** Sets the pilot that server actions imported through importServerModule() run as. */
export function actAs(userId:number){(globalThis as {__flytallyTestUserId?:number}).__flytallyTestUserId=userId}

/** Runs an action that redirects after success and returns the redirect target, or its returned state. */
export async function actionResult<T extends object>(run:Promise<T>):Promise<T&{redirectTo?:string}>{
  try{return await run}catch(error){
    const redirectTo=(error as {redirectTo?:unknown}).redirectTo;
    if(typeof redirectTo!=="string")throw error;
    return{redirectTo} as T&{redirectTo?:string};
  }
}

/** Installs the shared module loading with the replacements above; importServerModule() does this by itself. */
export function useServerModules(){installServerModules(REQUEST_MODULES)}

/** Rebuilds the runner's disposable database as the full production-like schema (v22). */
export function bootstrapProductionSchema(){
  const env={...process.env,FLYTALLY_AUTH_BROWSER:"1",FLYTALLY_LOCAL_POSTGRES:"1",FLYTALLY_CURRENCY_V21_BROWSER:"1"};
  for(const script of ["bootstrap-browser-smoke-db.mjs","apply-currency-v21-disposable.mjs"]){
    const result=spawnSync(process.execPath,["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",path.join(root,"tooling",script)],{encoding:"utf8",env});
    assert.equal(result.status,0,`${script} failed:\n${result.stderr||result.stdout}`);
  }
}

/** Imports a repository module (for example "lib/account-backup.ts") with its real dependencies. */
export async function importServerModule<T=Record<string,unknown>>(file:string):Promise<T>{
  process.env.FLYTALLY_LOCAL_POSTGRES="1";
  useServerModules();
  return await import(pathToFileURL(path.join(root,file)).href) as T;
}
