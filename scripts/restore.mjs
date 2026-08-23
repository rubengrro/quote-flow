/**
 * Puts a backup back in place of the live persistence set.
 *
 *   node scripts/restore.mjs <backup-directory>            # says what it would do, changes nothing
 *   node scripts/restore.mjs <backup-directory> --confirm  # does it
 *
 * **Stop the application first.** This replaces the database file under a running server, which
 * has an open connection to the old one; what it would then read and write is undefined. There is
 * no way for this script to check that reliably, so it says so and relies on the operator.
 *
 * Three things make an accident hard:
 *
 *   1. nothing happens without `--confirm`, and the dry run prints exactly what would be replaced;
 *   2. the backup is verified *before* live state is touched — a corrupt or half-copied backup is
 *      refused rather than swapped in;
 *   3. the current live state is moved aside to a timestamped `.superseded-*` path, never deleted.
 *      A restore from the wrong backup is recoverable; deleting the data would not be.
 *
 * Cleaning up the superseded copies is left to the operator, on purpose — this script never
 * removes anything the product cannot recreate.
 */
import { existsSync } from "node:fs";
import { cp, mkdir, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { persistencePaths } from "../lib/persistence-paths.ts";

import {
  BACKUP_LAYOUT,
  assertDisjoint,
  inspectPersistenceSet,
  report,
} from "./persistence-set.mjs";

const backupArg = process.argv[2];
const confirmed = process.argv.includes("--confirm");

if (!backupArg) {
  console.error("Usage: node scripts/restore.mjs <backup-directory> [--confirm]");
  process.exit(2);
}

const backup = resolve(backupArg);
const live = persistencePaths();

assertDisjoint(backup, live);

const backupPaths = {
  database: join(backup, BACKUP_LAYOUT.database),
  contractDocuments: join(backup, BACKUP_LAYOUT.contractDocuments),
  brandLogos: join(backup, BACKUP_LAYOUT.brandLogos),
};

if (!existsSync(backupPaths.database)) {
  console.error(`No ${BACKUP_LAYOUT.database} in ${backup} — that is not a QuoteFlow backup.`);
  process.exit(1);
}

// Validated before anything live is touched: a backup that cannot be read must never be the
// reason the live set is moved aside.
console.log(`Checking the backup at ${backup}`);
const inspection = await inspectPersistenceSet(backupPaths);

if (report("Backup", inspection) !== 0) {
  console.error("Refusing to restore from a backup that does not verify.\n");
  process.exit(1);
}

console.log("This would replace:");
console.log(`  database         ${live.database}`);
console.log(`  signed copies    ${live.contractDocuments}`);
console.log(`  brand logos      ${live.brandLogos}`);

if (!confirmed) {
  console.log("\nNothing has been changed. Re-run with --confirm to restore.");
  console.log("Stop the application before you do: it holds an open connection to the database.\n");
  process.exit(0);
}

// A single stamp for all three, so one restore's superseded copies stay recognisable together.
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

async function setAside(path) {
  if (!existsSync(path)) return null;

  const parked = `${path}.superseded-${stamp}`;
  await rename(path, parked);
  return parked;
}

console.log("\nRestoring…");

// The write-ahead and shared-memory files belong to the database being replaced. Left in place
// they would be read against the restored file, which is how a "successful" restore ends up
// serving a mixture of both.
for (const sidecar of [`${live.database}-wal`, `${live.database}-shm`]) {
  const parked = await setAside(sidecar);
  if (parked) console.log(`  set aside ${parked}`);
}

for (const [label, path] of [
  ["database", live.database],
  ["signed copies", live.contractDocuments],
  ["brand logos", live.brandLogos],
]) {
  const parked = await setAside(path);
  console.log(parked ? `  set aside ${parked}` : `  no existing ${label} to set aside`);
}

await mkdir(dirname(live.database), { recursive: true });
await cp(backupPaths.database, live.database);

for (const [source, target] of [
  [backupPaths.contractDocuments, live.contractDocuments],
  [backupPaths.brandLogos, live.brandLogos],
]) {
  await mkdir(target, { recursive: true });
  if (existsSync(source)) await cp(source, target, { recursive: true });
}

// The same inspection again, now against what is actually live.
process.exitCode = report("Restored live set", await inspectPersistenceSet(live));

if (process.exitCode === 0) {
  console.log("Restore complete. Start the application.");
  console.log(`The previous state is kept alongside it as *.superseded-${stamp}.\n`);
}
