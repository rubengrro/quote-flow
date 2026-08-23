/**
 * SOT: persistence paths, DATABASE_PATH, CONTRACT_UPLOAD_PATH, BRAND_LOGO_PATH, persistent disk,
 * production filesystem contract
 *
 * WHAT:
 * The three filesystem locations that hold everything QuoteFlow cannot recreate — the database,
 * returned signed contracts, and brand logos — and the rule that decides whether a configured
 * value is acceptable.
 *
 * WHY:
 * QuoteFlow v1 is deliberately one process on one persistent disk. That makes these three paths
 * the entire recoverable state of the product, and it makes a *wrong* path silent data loss
 * rather than an error: a relative default resolves against the working directory, which inside a
 * container image is a layer that disappears on the next deploy. The application would start,
 * accept a sign-up, store a signed contract, and lose all of it — with nothing in any log to say
 * that had happened.
 *
 * So in production each path must be given explicitly and must be absolute. Not because a relative
 * path is always wrong, but because an absolute one is a statement that somebody chose where the
 * data lives. The development defaults stay exactly as they were; they are only refused where
 * getting it wrong is unrecoverable.
 *
 * The build is excluded on purpose. `next build` runs with `NODE_ENV=production` and imports the
 * database module while collecting Server Actions, but a build persists nothing — refusing there
 * would only teach people to bake a production path into an image.
 *
 * This is a path resolver and a rule, not a storage abstraction. There is no provider, no
 * interface, and no indirection over the filesystem: `lib/contract-documents.ts` and
 * `lib/brand-logo.ts` still own what may be written and how, and they remain separate from each
 * other because their rules and audiences differ.
 *
 * WHERE:
 * `lib/db/index.ts` opens the database at `databasePath()`; `lib/contract-documents.ts` and
 * `lib/brand-logo.ts` resolve their storage roots from here. The operational scripts under
 * `scripts/` import this same module — which is why it stays free of `server-only` and of every
 * dependency but `node:path`, so plain Node can load it directly.
 */
import { isAbsolute } from "node:path";

/** The three roots, as one set: the backup, restore, and verification scripts all take all three. */
export type PersistencePaths = {
  database: string;
  contractDocuments: string;
  brandLogos: string;
};

type PathSpec = {
  variable: keyof typeof DEFAULTS;
  /** What is lost if this ends up on an ephemeral filesystem. */
  holds: string;
};

const DEFAULTS = {
  DATABASE_PATH: "quoteflow.db",
  CONTRACT_UPLOAD_PATH: "storage/contract-documents",
  BRAND_LOGO_PATH: "storage/brand-logos",
} as const;

const SPECS: Record<keyof PersistencePaths, PathSpec> = {
  database: { variable: "DATABASE_PATH", holds: "every workspace, deal, quote, and contract" },
  contractDocuments: {
    variable: "CONTRACT_UPLOAD_PATH",
    holds: "the signed contracts clients returned",
  },
  brandLogos: {
    variable: "BRAND_LOGO_PATH",
    holds: "the logos already printed on documents that were sent",
  },
};

/**
 * Whether the rule is being enforced right now.
 *
 * Production means *serving* production, not building for it. `NEXT_PHASE` is Next's own signal
 * and is set to `phase-production-build` throughout a build.
 */
export function enforcesProductionPaths(): boolean {
  return (
    process.env.NODE_ENV === "production" && process.env.NEXT_PHASE !== "phase-production-build"
  );
}

/**
 * Resolves one path, or throws.
 *
 * The message names the variable, says what would be lost, and states the requirement, because it
 * is read by whoever is deploying and they get one chance to read it.
 */
function resolvePath(key: keyof PersistencePaths): string {
  const spec = SPECS[key];
  const configured = process.env[spec.variable];

  if (!enforcesProductionPaths()) return configured || DEFAULTS[spec.variable];

  if (!configured) {
    throw new Error(
      `${spec.variable} is not set. In production it must be an absolute path on persistent ` +
        `disk: it holds ${spec.holds}, and the development default is relative to the working ` +
        `directory, which is lost on redeploy. See OPERATIONS.md.`,
    );
  }

  if (!isAbsolute(configured)) {
    throw new Error(
      `${spec.variable} is "${configured}", which is a relative path. In production it must be ` +
        `absolute: it holds ${spec.holds}, and a relative path resolves against the working ` +
        `directory, which is lost on redeploy. See OPERATIONS.md.`,
    );
  }

  return configured;
}

export function databasePath(): string {
  return resolvePath("database");
}

export function contractDocumentRoot(): string {
  return resolvePath("contractDocuments");
}

export function brandLogoRoot(): string {
  return resolvePath("brandLogos");
}

/** All three at once, in the order the operational scripts report them. */
export function persistencePaths(): PersistencePaths {
  return {
    database: databasePath(),
    contractDocuments: contractDocumentRoot(),
    brandLogos: brandLogoRoot(),
  };
}
