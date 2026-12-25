// Lets the real repository modules load outside Next.js: resolves "@/..." and extensionless imports
// and stubs "server-only". Import this file before importing anything from lib/.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const REPO = resolve(import.meta.dirname, "../..");
export const INVOCATION_CWD = process.cwd();

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return { url: "data:text/javascript,export%20%7B%7D", shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const base = join(REPO, specifier.slice(2));
      for (const file of [`${base}.ts`, `${base}.tsx`])
        if (existsSync(file)) return next(pathToFileURL(file).href, context);
    }
    if (
      specifier.startsWith(".") &&
      context.parentURL?.startsWith("file:") &&
      !/\.[mc]?[jt]sx?(\?|$)/.test(specifier)
    ) {
      const url = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
});

process.chdir(REPO); // lib/airport-catalog.ts reads data/airports.csv relative to the working directory
