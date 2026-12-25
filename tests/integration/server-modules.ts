// Loads real server modules (lib/*, app/*) inside an integration test process, against the
// disposable local PostgreSQL that the runner provides. "@/..." resolves to the repository,
// "server-only" is a no-op, and lib/db.ts talks to PostgreSQL through lib/local-postgres.ts.
//
// The full production-like schema comes from the same scripts the browser suite uses:
// tooling/bootstrap-browser-smoke-db.mjs (the real v1..v20 migrations and feature gates on a
// reconstructed pre-v1 base, plus fixture users) and tooling/apply-currency-v21-disposable.mjs
// (v21, schema-first).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { useServerModules } from "../../tooling/server-module-hooks.mjs";

const root=path.resolve(import.meta.dirname,"../..");

/** Rebuilds the runner's disposable database as the full production-like schema (v21). */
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
