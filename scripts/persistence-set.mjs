/**
 * What the backup, restore, and verification scripts all need to know about the persistence set.
 *
 * QuoteFlow v1 keeps everything it cannot recreate in three places — the SQLite database, the
 * returned signed contracts, and the brand logos — and those three are one logical unit. A
 * database restored without its files has contract rows whose documents are gone; files restored
 * without their database are bytes nobody can reach. Every script here treats them together.
 *
 * Deliberately not a framework. No scheduler, no retention policy, no provider interface, no
 * remote upload. Three scripts share these functions because they genuinely do the same reads,
 * and nothing here is designed for a second storage location that does not exist.
 *
 * The paths come from `lib/persistence-paths.ts`, the same module the application resolves them
 * with, so an operator and the running server can never disagree about where the data is.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import Database from "better-sqlite3";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The layout inside a backup directory. Fixed, so a restore knows what it is looking at. */
export const BACKUP_LAYOUT = {
  database: "database.db",
  contractDocuments: "contract-documents",
  brandLogos: "brand-logos",
  manifest: "manifest.json",
};

/**
 * Opens a database without touching its journal mode.
 *
 * `readonly` is used everywhere a script only inspects: it cannot create a file, so a typo in a
 * path is an error rather than an empty database that then reports itself as healthy.
 */
export function openDatabase(path, { readonly = true } = {}) {
  const db = new Database(path, { readonly, fileMustExist: readonly });
  db.pragma("foreign_keys = ON");
  return db;
}

/** How many migrations the database has applied, and what the repository expects. */
export async function migrationState(db) {
  const journalPath = join(REPO_ROOT, "drizzle", "meta", "_journal.json");
  const expected = JSON.parse(await readFile(journalPath, "utf8")).entries.length;

  let applied = null;
  try {
    applied = db.prepare("select count(*) as total from __drizzle_migrations").get().total;
  } catch {
    // No journal table at all: the database was never migrated.
    applied = 0;
  }

  return { applied, expected, current: applied === expected };
}

/** SQLite's own opinion of the file, and of the references inside it. */
export function structuralChecks(db) {
  const integrity = db.prepare("pragma integrity_check").all().map((row) => row.integrity_check);
  const foreignKeys = db.prepare("pragma foreign_key_check").all();

  return {
    integrityOk: integrity.length === 1 && integrity[0] === "ok",
    integrity,
    foreignKeyProblems: foreignKeys.length,
  };
}

/**
 * Every storage key the database names, grouped by which store holds it.
 *
 * A logo key can appear in three places — the workspace's current branding and the snapshot on
 * each sent quote or contract version — because a sent document keeps presenting the logo it was
 * sent with. All three are references that must resolve to a file.
 */
export function referencedKeys(db) {
  const column = (sql) => db.prepare(sql).all().map((row) => row.key).filter(Boolean);

  return {
    contractDocuments: new Set(
      column("select storage_key as key from contract_document_submissions"),
    ),
    brandLogos: new Set([
      ...column("select logo_key as key from workspace_branding where logo_key is not null"),
      ...column("select brand_logo_key as key from quote_versions where brand_logo_key is not null"),
      ...column(
        "select brand_logo_key as key from contract_versions where brand_logo_key is not null",
      ),
    ]),
  };
}

/** The files actually present in a store. A missing directory is an empty store, not an error. */
export async function storedFiles(directory) {
  if (!existsSync(directory)) return new Set();

  const entries = await readdir(directory, { withFileTypes: true });
  return new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
}

/** Total bytes in a store, for the manifest and for the operator's sense of scale. */
export async function directorySize(directory) {
  if (!existsSync(directory)) return 0;

  const entries = await readdir(directory, { withFileTypes: true });
  let total = 0;

  for (const entry of entries) {
    if (entry.isFile()) total += (await stat(join(directory, entry.name))).size;
  }

  return total;
}

/**
 * The whole check, over one persistence set — live or inside a backup.
 *
 * Reports and never repairs. A missing file is a fact an operator has to act on with knowledge
 * this script does not have: whether an older backup still holds it, whether the client can be
 * asked to send it again, whether the row should stay for the record. Guessing would be worse
 * than saying so.
 */
export async function inspectPersistenceSet({ database, contractDocuments, brandLogos }) {
  const problems = [];
  const notes = [];

  if (!existsSync(database)) {
    return { ok: false, problems: [`Database file is missing: ${database}`], notes, stats: null };
  }

  let db;
  try {
    db = openDatabase(database);
    // Touching the schema is what actually proves the file is a database: opening a corrupt or
    // truncated file succeeds, and only the first read fails.
    db.prepare("select count(*) from sqlite_master").get();
  } catch (error) {
    db?.close();
    // A tool that verifies must report, never crash — the whole point of running it is to be told
    // what is wrong with a file that may be damaged.
    return {
      ok: false,
      problems: [`Cannot read the database at ${database}: ${error.message}`],
      notes,
      stats: null,
    };
  }

  try {
    const structure = structuralChecks(db);
    if (!structure.integrityOk) {
      problems.push(`SQLite integrity_check failed: ${structure.integrity.join("; ")}`);
    }
    if (structure.foreignKeyProblems > 0) {
      problems.push(`${structure.foreignKeyProblems} foreign key violation(s)`);
    }

    const migrations = await migrationState(db);
    if (!migrations.current) {
      problems.push(
        `Migration state is ${migrations.applied} of ${migrations.expected} — run npm run db:migrate`,
      );
    }

    const referenced = referencedKeys(db);
    const present = {
      contractDocuments: await storedFiles(contractDocuments),
      brandLogos: await storedFiles(brandLogos),
    };

    for (const [store, directory] of [
      ["contractDocuments", contractDocuments],
      ["brandLogos", brandLogos],
    ]) {
      const missing = [...referenced[store]].filter((key) => !present[store].has(key));
      if (missing.length > 0) {
        problems.push(
          `${missing.length} file(s) referenced by the database are missing from ${directory}: ` +
            `${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", …" : ""}`,
        );
      }

      // An unreferenced file is not a failure. It is what a crash between writing bytes and
      // committing the row leaves behind, and it costs disk rather than correctness.
      const orphans = [...present[store]].filter((key) => !referenced[store].has(key));
      if (orphans.length > 0) {
        notes.push(`${orphans.length} unreferenced file(s) in ${directory} (safe to review)`);
      }
    }

    const stats = {
      migrations,
      workspaces: db.prepare("select count(*) as total from workspaces").get().total,
      deals: db.prepare("select count(*) as total from deals").get().total,
      contractDocuments: {
        referenced: referenced.contractDocuments.size,
        present: present.contractDocuments.size,
        bytes: await directorySize(contractDocuments),
      },
      brandLogos: {
        referenced: referenced.brandLogos.size,
        present: present.brandLogos.size,
        bytes: await directorySize(brandLogos),
      },
    };

    return { ok: problems.length === 0, problems, notes, stats };
  } catch (error) {
    problems.push(`Reading ${database} failed part-way through: ${error.message}`);
    return { ok: false, problems, notes, stats: null };
  } finally {
    db.close();
  }
}

/** Prints a report and returns the exit code it implies. */
export function report(label, result) {
  console.log(`\n${label}`);

  if (result.stats) {
    const { migrations, workspaces, deals, contractDocuments, brandLogos } = result.stats;
    console.log(`  migrations       ${migrations.applied}/${migrations.expected}`);
    console.log(`  workspaces       ${workspaces}`);
    console.log(`  deals            ${deals}`);
    console.log(
      `  signed copies    ${contractDocuments.present} file(s), ` +
        `${contractDocuments.referenced} referenced, ${formatBytes(contractDocuments.bytes)}`,
    );
    console.log(
      `  brand logos      ${brandLogos.present} file(s), ` +
        `${brandLogos.referenced} referenced, ${formatBytes(brandLogos.bytes)}`,
    );
  }

  for (const note of result.notes) console.log(`  note: ${note}`);
  for (const problem of result.problems) console.error(`  PROBLEM: ${problem}`);

  console.log(result.ok ? "  OK\n" : "  FAILED\n");
  return result.ok ? 0 : 1;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A short fingerprint of a file, so a manifest can say which database it describes. */
export async function fileDigest(path) {
  return createHash("sha256").update(await readFile(path)).digest("hex").slice(0, 16);
}

/**
 * Refuses a destination that overlaps live data.
 *
 * A backup written inside the directory it is backing up grows without end and gets picked up as
 * an orphan; a backup the live database sits inside would be destroyed by its own restore. Both
 * are one-character mistakes, so they are checked rather than trusted.
 */
export function assertDisjoint(destination, paths) {
  const target = resolve(destination);

  for (const [name, livePath] of Object.entries(paths)) {
    const live = resolve(livePath);

    if (contains(live, target) || contains(target, live)) {
      throw new Error(
        `Refusing to use ${target}: it overlaps the live ${name} path ${live}. ` +
          `A backup must be written outside the directories it copies.`,
      );
    }
  }
}

function contains(parent, child) {
  const withSeparator = parent.endsWith("/") || parent.endsWith("\\") ? parent : `${parent}/`;
  return child === parent || child.replaceAll("\\", "/").startsWith(withSeparator.replaceAll("\\", "/"));
}
