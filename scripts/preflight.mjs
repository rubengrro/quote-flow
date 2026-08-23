/**
 * The gate `npm start` runs before the server does.
 *
 * QuoteFlow v1 is one process on one persistent disk, and everything that makes that safe is
 * environment: the secret, three absolute paths, directories that exist and can be written, and a
 * database whose migrations are already applied. Each of those failing at the first request would
 * be a 500 with a stack trace in a log nobody is watching. Checked here, it is a refusal to start,
 * with a sentence saying what to fix.
 *
 * This is a preflight, not a migration step and not a repair. It applies nothing, creates no
 * database, and fixes nothing — `npm run db:migrate` is a separate, explicit deployment step, and
 * running migrations from the thing that starts the server is how two replicas end up migrating at
 * once. One replica is the contract; it is still not this script's job.
 *
 * The application enforces the same path rule for itself at runtime, because `next start` sets
 * NODE_ENV=production whether or not an operator did. This runs first so the message arrives
 * before the port opens.
 */
import { existsSync } from "node:fs";
import { access, constants, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import {
  brandLogoRoot,
  contractDocumentRoot,
  databasePath,
  enforcesProductionPaths,
} from "../lib/persistence-paths.ts";
import { migrationState, openDatabase } from "./persistence-set.mjs";

const strict = enforcesProductionPaths();
const problems = [];
const warnings = [];

console.log(
  strict
    ? "Preflight (production: paths must be absolute and persistent)"
    : "Preflight (development: reporting only, production rules not enforced)",
);

// --- the secret ----------------------------------------------------------------------------
// Auth.js accepts any non-empty string, which would mean forgeable sessions and forgeable share
// unlocks. `lib/auth/secret.ts` owns the rule; it is restated as a check rather than imported,
// because that module is server-only and this script is plain Node.
const secret = process.env.AUTH_SECRET;
if (!secret) {
  problems.push("AUTH_SECRET is not set. It signs session cookies and share unlock proofs.");
} else if (secret.length < 32) {
  problems.push("AUTH_SECRET is shorter than 32 characters. Generate a real one; see .env.example.");
}

if (strict && !process.env.AUTH_TRUST_HOST && !process.env.AUTH_URL) {
  problems.push(
    "Neither AUTH_TRUST_HOST nor AUTH_URL is set. Auth.js refuses requests from an untrusted " +
      "Host in production and sign-in will fail. See .env.example.",
  );
}

// --- the three paths -----------------------------------------------------------------------
// Each resolved on its own, so three misconfigured variables are three messages rather than a
// queue of one-at-a-time restarts.
const resolved = {};
for (const [key, label, resolveOne] of [
  ["database", "database        ", databasePath],
  ["contractDocuments", "signed copies   ", contractDocumentRoot],
  ["brandLogos", "brand logos     ", brandLogoRoot],
]) {
  try {
    resolved[key] = resolveOne();
    console.log(`  ${label} ${resolved[key]}`);
  } catch (error) {
    problems.push(error.message);
  }
}

const paths =
  resolved.database && resolved.contractDocuments && resolved.brandLogos ? resolved : null;

if (paths) {
  // The stores are created on first upload, so their absence is normal. What is not normal is a
  // parent directory that does not exist or cannot be written — that is an unmounted volume, and
  // it is far better discovered now than when a client returns a signed contract.
  for (const [label, directory] of [
    ["signed copies", paths.contractDocuments],
    ["brand logos", paths.brandLogos],
  ]) {
    try {
      await mkdir(directory, { recursive: true });
      await access(directory, constants.W_OK);
    } catch (error) {
      problems.push(`Cannot write the ${label} directory ${directory}: ${error.message}`);
    }
  }

  if (!existsSync(paths.database)) {
    problems.push(
      `No database at ${paths.database}. Run "npm run db:migrate" as a deployment step before ` +
        "starting the application.",
    );
  } else {
    try {
      await access(paths.database, constants.R_OK | constants.W_OK);
      await access(dirname(paths.database), constants.W_OK);
    } catch (error) {
      // SQLite needs to write the -wal and -shm files beside the database, not just the database.
      problems.push(`The database and its directory must both be writable: ${error.message}`);
    }

    try {
      const db = openDatabase(paths.database);
      try {
        const migrations = await migrationState(db);
        if (!migrations.current) {
          problems.push(
            `Migrations are at ${migrations.applied} of ${migrations.expected}. Run ` +
              '"npm run db:migrate" before starting the application.',
          );
        } else {
          console.log(`  migrations       ${migrations.applied}/${migrations.expected}`);
        }
      } finally {
        db.close();
      }
    } catch (error) {
      problems.push(`Cannot open the database at ${paths.database}: ${error.message}`);
    }
  }
}

// --- a last word about topology --------------------------------------------------------------
if (strict) {
  warnings.push(
    "One replica only. A second process on this database or these directories is not supported; " +
      "see OPERATIONS.md.",
  );
}

for (const warning of warnings) console.log(`  note: ${warning}`);

if (problems.length > 0) {
  console.error("\nPreflight failed:");
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error("");
  process.exit(1);
}

console.log("  OK\n");
