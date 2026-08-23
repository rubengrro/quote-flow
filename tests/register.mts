/**
 * Lets `node --test` load the application's TypeScript modules directly, so the tests exercise
 * the real query code rather than a copy of it. No test framework is involved: Node 24 strips
 * types itself, and this only fills the two gaps that leaves.
 *
 *   1. Node's ESM resolver needs full specifiers, while the app (and TypeScript, and Turbopack)
 *      uses extensionless relative imports.
 *   2. `server-only` is provided by Next.js at build time and does not exist outside it.
 *
 * Loaded via `--import`, so it runs before any application module.
 */
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Set before anything imports lib/db, so a test can never open the real database file.
process.env.DATABASE_PATH = ":memory:";

// Likewise for uploaded documents: tests write real files, and they must land in a throwaway
// directory rather than the one a developer's own uploads live in.
process.env.CONTRACT_UPLOAD_PATH = join(tmpdir(), `quoteflow-test-uploads-${process.pid}`);
process.env.BRAND_LOGO_PATH = join(tmpdir(), `quoteflow-test-logos-${process.pid}`);

// Share unlocks are HMAC-signed with the app secret. Tests need one; a fixed throwaway keeps runs
// reproducible and never touches whatever a developer has in `.env.local`.
process.env.AUTH_SECRET ??= "test-secret-not-used-outside-tests";

const SERVER_ONLY_STUB = new URL("./stubs/server-only.ts", import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return { url: SERVER_ONLY_STUB, shortCircuit: true };
    }

    if (specifier.startsWith(".") && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(fileURLToPath(candidate))) {
        return { url: candidate.href, shortCircuit: true };
      }

      const asIndex = new URL(`${specifier}/index.ts`, context.parentURL);
      if (existsSync(fileURLToPath(asIndex))) {
        return { url: asIndex.href, shortCircuit: true };
      }
    }

    if (specifier.startsWith("@/")) {
      const fromRoot = new URL(`../${specifier.slice(2)}`, import.meta.url);
      for (const suffix of ["", ".ts", ".tsx", "/index.ts"]) {
        const candidate = pathToFileURL(`${fileURLToPath(fromRoot)}${suffix}`);
        if (existsSync(fileURLToPath(candidate))) {
          return { url: candidate.href, shortCircuit: true };
        }
      }
    }

    return nextResolve(specifier, context);
  },
});
