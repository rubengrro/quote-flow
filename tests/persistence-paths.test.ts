/**
 * Where production state is allowed to live.
 *
 * QuoteFlow v1 is one process on one persistent disk, which makes these three paths the entire
 * recoverable state of the product — and makes a *wrong* one silent data loss rather than an
 * error. A relative path resolves against the working directory, which inside a container image is
 * a layer that disappears on the next deploy: the application would start, take a sign-up, store a
 * signed contract, and lose all of it without a single log line saying so.
 *
 * So the rule is that production must be told explicitly, in absolute terms. These tests pin it,
 * including the two exemptions that are deliberate: development keeps its defaults, and a build
 * is not a deployment.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  brandLogoRoot,
  contractDocumentRoot,
  databasePath,
  enforcesProductionPaths,
  persistencePaths,
} from "../lib/persistence-paths.ts";

/** Runs `body` with a temporary environment, restoring whatever was there before. */
function withEnv(overrides: Record<string, string | undefined>, body: () => void): void {
  const original = new Map<string, string | undefined>();

  for (const key of Object.keys(overrides)) original.set(key, process.env[key]);

  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    body();
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const PRODUCTION = { NODE_ENV: "production", NEXT_PHASE: undefined };

describe("where production state may live", () => {
  it("refuses a path that was never chosen", () => {
    withEnv(
      {
        ...PRODUCTION,
        DATABASE_PATH: undefined,
        CONTRACT_UPLOAD_PATH: undefined,
        BRAND_LOGO_PATH: undefined,
      },
      () => {
        assert.throws(() => databasePath(), /DATABASE_PATH is not set/);
        assert.throws(() => contractDocumentRoot(), /CONTRACT_UPLOAD_PATH is not set/);
        assert.throws(() => brandLogoRoot(), /BRAND_LOGO_PATH is not set/);
      },
    );
  });

  it("refuses a relative path, which is the one that loses data quietly", () => {
    withEnv(
      {
        ...PRODUCTION,
        DATABASE_PATH: "quoteflow.db",
        CONTRACT_UPLOAD_PATH: "storage/contract-documents",
        BRAND_LOGO_PATH: "./logos",
      },
      () => {
        for (const resolve of [databasePath, contractDocumentRoot, brandLogoRoot]) {
          assert.throws(resolve, /relative path/);
        }
      },
    );
  });

  it("says what is at stake, because the message is read once by whoever is deploying", () => {
    withEnv({ ...PRODUCTION, BRAND_LOGO_PATH: undefined }, () => {
      assert.throws(brandLogoRoot, /logos already printed on documents that were sent/);
    });

    withEnv({ ...PRODUCTION, CONTRACT_UPLOAD_PATH: "relative" }, () => {
      assert.throws(contractDocumentRoot, /signed contracts clients returned/);
    });
  });

  it("accepts absolute paths, and returns all three together", () => {
    withEnv(
      {
        ...PRODUCTION,
        DATABASE_PATH: "/data/quoteflow.db",
        CONTRACT_UPLOAD_PATH: "/data/contract-documents",
        BRAND_LOGO_PATH: "/data/brand-logos",
      },
      () => {
        assert.equal(enforcesProductionPaths(), true);
        assert.deepEqual(persistencePaths(), {
          database: "/data/quoteflow.db",
          contractDocuments: "/data/contract-documents",
          brandLogos: "/data/brand-logos",
        });
      },
    );
  });
});

describe("where the rule deliberately does not apply", () => {
  it("leaves development with its relative defaults", () => {
    withEnv(
      {
        NODE_ENV: "development",
        DATABASE_PATH: undefined,
        CONTRACT_UPLOAD_PATH: undefined,
        BRAND_LOGO_PATH: undefined,
      },
      () => {
        assert.equal(enforcesProductionPaths(), false);
        assert.deepEqual(persistencePaths(), {
          database: "quoteflow.db",
          contractDocuments: "storage/contract-documents",
          brandLogos: "storage/brand-logos",
        });
      },
    );
  });

  it("exempts the build, which persists nothing", () => {
    // `next build` runs with NODE_ENV=production and imports the database module while collecting
    // Server Actions. Refusing there would only teach people to bake a production path into an
    // image, which is the opposite of what the rule is for.
    withEnv(
      {
        NODE_ENV: "production",
        NEXT_PHASE: "phase-production-build",
        DATABASE_PATH: undefined,
      },
      () => {
        assert.equal(enforcesProductionPaths(), false);
        assert.equal(databasePath(), "quoteflow.db");
      },
    );
  });
});
