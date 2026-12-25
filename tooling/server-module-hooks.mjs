// Lets a plain Node process import the real server modules (lib/*, app/*): "@/..." resolves to
// the repository and "server-only" is a no-op. Used by the schema bootstrap and by
// tests/integration/server-modules.ts. Never part of the runtime.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root=fileURLToPath(new URL("../",import.meta.url));
let hooked=false;

export function useServerModules(){
  if(hooked)return;
  hooked=true;
  registerHooks({
    resolve(specifier,context,next){
      if(specifier==="server-only")return{url:"data:text/javascript,export%20%7B%7D",shortCircuit:true};
      if(specifier.startsWith("@/")){
        const base=path.join(root,specifier.slice(2));
        for(const candidate of [base+".ts",base+".tsx",path.join(base,"index.ts")]){
          if(existsSync(candidate))return next(pathToFileURL(candidate).href,context);
        }
      }
      return next(specifier,context);
    },
  });
}
