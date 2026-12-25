// Loads real server modules (lib/*, app/*) inside an integration test process, against the
// disposable local PostgreSQL that the runner provides. "@/..." resolves to the repository,
// "server-only" is a no-op, and lib/db.ts talks to PostgreSQL through lib/local-postgres.ts.
//
// The full production-like schema comes from the same scripts the browser suite uses:
// tooling/bootstrap-browser-smoke-db.mjs (v1..v19 plus feature tables and fixture users)
// and tooling/apply-currency-v21-disposable.mjs (v20 and v21, schema-first).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync,readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root=path.resolve(import.meta.dirname,"../..");
let hooked=false;

// Server actions need a request: the signed-in pilot, cache revalidation and redirects.
// Outside Next.js these three are replaced by the smallest honest stand-ins. Everything
// else in an action (parsing, authority, SQL, certification) is the real module.
const js=(source:string)=>`data:text/javascript,${encodeURIComponent(source)}`;
const REQUEST_MODULES:Record<string,string>={
  "@/lib/auth/require-user":js(`export async function requireUser(){const userId=globalThis.__flytallyTestUserId;if(!userId)throw new Error("actAs(userId) was not called");return{userId,role:"user",exp:0,sessionId:"integration-test"}}`),
  "next/cache":js(`export function revalidatePath(){}export function revalidateTag(){}`),
  "next/navigation":js(`export function redirect(url){throw Object.assign(new Error("NEXT_REDIRECT"),{redirectTo:url})}export function notFound(){throw new Error("NEXT_NOT_FOUND")}`),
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

/** Installs the module replacements above; importServerModule() does this by itself. */
export function useServerModules(){
  if(hooked)return;
  hooked=true;
  registerHooks({
    resolve(specifier,context,next){
      if(specifier==="server-only")return{url:"data:text/javascript,export%20%7B%7D",shortCircuit:true};
      if(REQUEST_MODULES[specifier])return{url:REQUEST_MODULES[specifier],shortCircuit:true};
      if(specifier.startsWith("@/")){
        const base=path.join(root,specifier.slice(2));
        for(const candidate of [base+".ts",base+".tsx",path.join(base,"index.ts")]){
          if(existsSync(candidate))return next(pathToFileURL(candidate).href,context);
        }
      }
      // Bundler-style relative imports without an extension ("./track-processing").
      if(/^\.{1,2}\//.test(specifier)&&!path.extname(specifier)&&context.parentURL?.startsWith("file:")){
        const candidate=new URL(`${specifier}.ts`,context.parentURL);
        if(existsSync(candidate))return next(candidate.href,context);
      }
      return next(specifier,context);
    },
  });
}

/** Rebuilds the runner's disposable database as the full production-like schema (v21). */
export function bootstrapProductionSchema(){
  const env={...process.env,FLYTALLY_AUTH_BROWSER:"1",FLYTALLY_LOCAL_POSTGRES:"1",FLYTALLY_CURRENCY_V21_BROWSER:"1"};
  for(const script of ["bootstrap-browser-smoke-db.mjs","apply-currency-v21-disposable.mjs"]){
    const result=spawnSync(process.execPath,[path.join(root,"tooling",script)],{encoding:"utf8",env});
    assert.equal(result.status,0,`${script} failed:\n${result.stderr||result.stdout}`);
  }
}

/** Imports a repository module (for example "lib/account-backup.ts") with its real dependencies. */
export async function importServerModule<T=Record<string,unknown>>(file:string):Promise<T>{
  process.env.FLYTALLY_LOCAL_POSTGRES="1";
  useServerModules();
  return await import(pathToFileURL(path.join(root,file)).href) as T;
}

/** The real CREATE TABLE statement of a table the bootstrapped fixture leaves out, taken from its lib/ schema module. */
export function createTableStatement(table:string,file="lib/db-optimization.ts"):string{
  const statement=readFileSync(path.join(root,file),"utf8").match(new RegExp("sql`(CREATE TABLE IF NOT EXISTS "+table+" [\\s\\S]*?)`"))?.[1];
  assert.ok(statement,`${table} in ${file}`);
  return`${statement};`;
}
