/**
 * Takes one backup of the whole persistence set.
 *
 *   node scripts/backup.mjs <destination-directory>
 *
 * The application may keep running. The database is copied with SQLite's own online backup API
 * (`better-sqlite3`'s `db.backup()`), which produces a consistent snapshot including everything
 * currently in the write-ahead log. Copying `quoteflow.db` with `cp` while the server is running
 * does **not** do that — it captures a main file whose recent commits still live in the `-wal`,
 * and restoring it silently loses them. That is the reason this script exists at all.
 *
 * Order matters and is deliberate: the database snapshot is taken **first**, then the two file
 * stores are copied. A file is always written before the row that references it, so anything the
 * snapshot names was already on disk when the snapshot was taken and will be copied. The reverse
 * — a file copied whose row is not in the snapshot — is possible and harmless: it lands in the
 * backup unreferenced, which `verify` reports as a note.
 *
 * Not a framework. No schedule, no retention, no remote upload, no compression. Running it on a
 * timer and keeping or shipping the output is the operator's job, and it is described in
 * OPERATIONS.md rather than implemented here.
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { persistencePaths } from "../lib/persistence-paths.ts";
import Database from "better-sqlite3";

import {
  BACKUP_LAYOUT,
  assertDisjoint,
  directorySize,
  fileDigest,
  formatBytes,
  inspectPersistenceSet,
  migrationState,
  openDatabase,
  report,
} from "./persistence-set.mjs";

const destinationArg = process.argv[2];

if (!destinationArg) {
  console.error("Usage: node scripts/backup.mjs <destination-directory>");
  console.error("The destination must be outside the live database and storage directories.");
  process.exit(2);
}

const destination = resolve(destinationArg);
const live = persistencePaths();

// A backup written inside the data it copies grows every run and would be destroyed by its own
// restore. Both are one-character mistakes, so neither is trusted.
assertDisjoint(destination, live);

if (existsSync(destination) && (await readdir(destination)).length > 0) {
  console.error(`Refusing to write into ${destination}: it already exists and is not empty.`);
  console.error("Back up into a new directory — this script never overwrites an existing one.");
  process.exit(1);
}

if (!existsSync(live.database)) {
  console.error(`No database at ${live.database}. Nothing to back up.`);
  process.exit(1);
}

await mkdir(destination, { recursive: true });

console.log(`Backing up to ${destination}`);
console.log(`  database         ${live.database}`);
console.log(`  signed copies    ${live.contractDocuments}`);
console.log(`  brand logos      ${live.brandLogos}`);

// --- the database, through SQLite's online backup -----------------------------------------
// Opened read-write because the backup API needs a normal connection; nothing here writes.
const source = new Database(live.database, { fileMustExist: true });
const databaseTarget = join(destination, BACKUP_LAYOUT.database);

try {
  await source.backup(databaseTarget);
} finally {
  source.close();
}

// Fold the write-ahead log into the file and leave WAL mode behind, so the backup is one
// self-contained database rather than a trio of files a restore could take only part of. The
// application puts it back into WAL mode itself the first time it opens it.
const settled = new Database(databaseTarget);
try {
  settled.pragma("journal_mode = DELETE");
} finally {
  settled.close();
}

// --- then the files ------------------------------------------------------------------------
for (const [key, directory] of [
  ["contractDocuments", live.contractDocuments],
  ["brandLogos", live.brandLogos],
]) {
  const target = join(destination, BACKUP_LAYOUT[key]);
  await mkdir(target, { recursive: true });
  // A store that has never been written to simply does not exist yet; an empty copy is correct.
  if (existsSync(directory)) await cp(directory, target, { recursive: true });
}

// --- the manifest --------------------------------------------------------------------------
// Enough for an operator to tell two backups apart and to know what a restore would put back.
const snapshot = openDatabase(databaseTarget);
const migrations = await migrationState(snapshot);
const counts = {
  workspaces: snapshot.prepare("select count(*) as total from workspaces").get().total,
  deals: snapshot.prepare("select count(*) as total from deals").get().total,
  contractDocuments: snapshot
    .prepare("select count(*) as total from contract_document_submissions")
    .get().total,
};
snapshot.close();

const manifest = {
  // Stamped from the clock at run time; a backup is an operational event, not domain data.
  createdAt: new Date().toISOString(),
  source: live,
  migrations,
  counts,
  database: {
    file: BACKUP_LAYOUT.database,
    digest: await fileDigest(databaseTarget),
  },
  storage: {
    contractDocuments: formatBytes(
      await directorySize(join(destination, BACKUP_LAYOUT.contractDocuments)),
    ),
    brandLogos: formatBytes(await directorySize(join(destination, BACKUP_LAYOUT.brandLogos))),
  },
};

await writeFile(join(destination, BACKUP_LAYOUT.manifest), `${JSON.stringify(manifest, null, 2)}\n`);

// --- and check what we just wrote ----------------------------------------------------------
// An unverified backup is a guess. This is the same inspection `verify` runs, against the copy.
process.exitCode = report(
  "Backup",
  await inspectPersistenceSet({
    database: databaseTarget,
    contractDocuments: join(destination, BACKUP_LAYOUT.contractDocuments),
    brandLogos: join(destination, BACKUP_LAYOUT.brandLogos),
  }),
);

if (process.exitCode === 0) {
  console.log(`Backup complete: ${destination}`);
  console.log("Restore it with: node scripts/restore.mjs <directory> --confirm\n");
}
