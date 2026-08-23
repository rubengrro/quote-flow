/**
 * Checks a persistence set and reports what is wrong with it. Never changes anything.
 *
 *   node scripts/verify-persistence.mjs              # the live set
 *   node scripts/verify-persistence.mjs --from DIR   # a backup directory
 *
 * What it checks: SQLite `integrity_check`, `foreign_key_check`, whether the migration journal
 * matches the migrations committed to this repository, and whether every stored file the database
 * names is actually on disk. Unreferenced files are reported as a note rather than a failure —
 * they cost disk, not correctness — and nothing is ever deleted or repaired. Deciding what to do
 * about a missing signed contract needs knowledge this script does not have.
 *
 * Exits non-zero when something is wrong, so it can gate a deploy step.
 */
import { join, resolve } from "node:path";

import { persistencePaths } from "../lib/persistence-paths.ts";
import { BACKUP_LAYOUT, inspectPersistenceSet, report } from "./persistence-set.mjs";

const fromIndex = process.argv.indexOf("--from");
const backupDir = fromIndex === -1 ? null : process.argv[fromIndex + 1];

if (fromIndex !== -1 && !backupDir) {
  console.error("Usage: node scripts/verify-persistence.mjs [--from <backup-directory>]");
  process.exit(2);
}

const paths = backupDir
  ? {
      database: join(resolve(backupDir), BACKUP_LAYOUT.database),
      contractDocuments: join(resolve(backupDir), BACKUP_LAYOUT.contractDocuments),
      brandLogos: join(resolve(backupDir), BACKUP_LAYOUT.brandLogos),
    }
  : persistencePaths();

console.log(backupDir ? `Verifying backup at ${resolve(backupDir)}` : "Verifying live persistence");
console.log(`  database         ${paths.database}`);
console.log(`  signed copies    ${paths.contractDocuments}`);
console.log(`  brand logos      ${paths.brandLogos}`);

process.exitCode = report(
  backupDir ? "Backup" : "Live persistence set",
  await inspectPersistenceSet(paths),
);
