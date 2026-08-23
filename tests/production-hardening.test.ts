/**
 * The properties that only matter once the application is reachable from the internet.
 *
 * None of these are product rules — they are the ones a deployment depends on and that nothing
 * else in the suite would notice breaking:
 *
 *   - a file served behind a credential must never be storable by a shared cache, because
 *     authorization for it lives in a cookie and a cache key does not;
 *   - the one application secret must be present and not a placeholder, on every path that signs
 *     with it;
 *   - a wrong access key must not be a cheap way to make the server do expensive work, and a
 *     well-formed one must still cost exactly what it always did;
 *   - an anonymous holder of a live contract link must not be able to write unbounded bytes to
 *     the freelancer's disk.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  discardSignedDocument,
  storeSignedDocument,
} from "../lib/contract-documents.ts";
import { contractDocumentRoot } from "../lib/persistence-paths.ts";
import { hashAccessKey, mintAccessKey, verifyAccessKey } from "../lib/share-access.ts";
import { requireAuthSecret } from "../lib/auth/secret.ts";
import { createClient } from "../lib/data/clients.ts";
import {
  shareContractVersion,
  submitSignedDocument,
} from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  listContractSubmissions,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal } from "../lib/data/deals.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { privateFileHeaders, privateImageHeaders } from "../lib/private-file.ts";
import { createWorkspace } from "./support.ts";

const ITEM = {
  name: "Build",
  description: null,
  unit: null,
  quantityThousandths: 1000,
  unitPriceMinor: 50000,
};

const QUOTE_SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const ACCEPTED_AT = new Date("2026-08-25T10:00:00.000Z");
const SENT_AT = new Date("2026-08-26T09:00:00.000Z");
const RETURNED_AT = new Date("2026-08-28T15:00:00.000Z");

function pdfBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(256);
  bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  return bytes;
}

const UPLOAD = {
  fileName: "signed.pdf",
  contentType: "application/pdf",
  bytes: pdfBytes(),
} as const;

let alice: string;

before(() => {
  alice = createWorkspace("Alice Design");
});

describe("responses that carry a private file", () => {
  it("keeps every shared and browser cache out of them", () => {
    for (const headers of [
      privateFileHeaders("application/pdf", "quote.pdf"),
      privateImageHeaders("image/png"),
    ] as Record<string, string>[]) {
      const cacheControl = headers["cache-control"];
      assert.ok(cacheControl, "a private file must state its cache policy");

      // `private` keeps a CDN from storing a body whose authorization lives in a cookie;
      // `no-store` keeps it off the visitor's disk as well.
      assert.match(cacheControl, /\bprivate\b/);
      assert.match(cacheControl, /\bno-store\b/);

      assert.equal(headers["x-content-type-options"], "nosniff");

      // No Content-Security-Policy is asserted here on purpose: a header declared in
      // `next.config.ts` replaces one a Route Handler sets, so the inert policy for these
      // responses lives there. Asserting it on this record would pin something that never
      // reaches the wire.
      assert.equal(headers["content-security-policy"], undefined);
    }
  });

  it("sends a document as an attachment and an image inline", () => {
    const file = privateFileHeaders("application/pdf", "quote-v1.pdf") as Record<string, string>;
    assert.equal(file["content-disposition"], 'attachment; filename="quote-v1.pdf"');

    // A logo is displayed by the page that already authorized it, so it carries no disposition —
    // but it is still inert and still uncacheable.
    const image = privateImageHeaders("image/png") as Record<string, string>;
    assert.equal(image["content-disposition"], undefined);
    assert.equal(image["content-type"], "image/png");
  });
});

describe("the application secret", () => {
  it("refuses a missing or placeholder value, and accepts a generated one", () => {
    const original = process.env.AUTH_SECRET;

    try {
      delete process.env.AUTH_SECRET;
      assert.throws(() => requireAuthSecret(), /AUTH_SECRET is not set/);

      // Auth.js accepts any non-empty string, which is exactly the case this guards.
      process.env.AUTH_SECRET = "changeme";
      assert.throws(() => requireAuthSecret(), /shorter than/);

      process.env.AUTH_SECRET = "a".repeat(32);
      assert.equal(requireAuthSecret(), "a".repeat(32));
    } finally {
      if (original === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = original;
    }
  });
});

describe("verifying an access key", () => {
  it("accepts the real key however it was typed, and refuses everything else", async () => {
    const key = mintAccessKey();
    const stored = await hashAccessKey(key);

    assert.equal(await verifyAccessKey(key, stored), true);
    // Case and separators are presentation, not secret.
    assert.equal(await verifyAccessKey(key.toLowerCase().replace(/-/g, " "), stored), true);

    // A different key of the right shape still costs a derivation — that is the case the entropy
    // argument covers, and it must not become cheaper.
    assert.equal(await verifyAccessKey(mintAccessKey(), stored), false);
  });

  it("refuses input that is not even the shape of a key without hashing it", async () => {
    const stored = await hashAccessKey(mintAccessKey());

    // A minted key normalizes to exactly 16 characters. Anything else cannot match, so spending
    // an `scrypt` derivation on it would only make garbage a cheap way to buy server work.
    for (const wrong of ["", "x", "not-a-key", "0".repeat(4096), "!!!!"]) {
      assert.equal(await verifyAccessKey(wrong, stored), false);
    }

    // A stored value that could not have been written by `hashAccessKey` never opens anything.
    assert.equal(await verifyAccessKey(mintAccessKey(), "not-a-hash"), false);
  });
});

describe("returning signed copies", () => {
  it("stops an anonymous link from writing unbounded files", async () => {
    const client = await createClient(alice, {
      name: "Flooding client",
      company: null,
      contactEmail: null,
    });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Flood",
      description: null,
      currency: "EUR",
      contractRequired: true,
    });
    assert.ok(deal.ok);

    const quote = await createQuoteForDeal(alice, deal.deal.id);
    assert.ok(quote.ok);
    assert.deepEqual(await addQuoteItem(alice, quote.version.id, ITEM), { ok: true });
    assert.ok((await sendQuoteVersion(alice, quote.version.id, null, QUOTE_SENT_AT)).ok);

    const quoteShare = await shareQuoteVersion(alice, quote.version.id);
    assert.ok(quoteShare.ok);
    assert.ok((await decideSharedQuote(quoteShare.share.token, "accepted", null, ACCEPTED_AT)).ok);

    const contract = await createContractForDeal(alice, deal.deal.id);
    assert.ok(contract.ok);
    assert.deepEqual(
      await updateContractDraft(alice, contract.version.id, {
        title: "Flood agreement",
        body: "Terms.",
      }),
      { ok: true },
    );
    assert.ok((await sendContractVersion(alice, contract.version.id, SENT_AT)).ok);

    const share = await shareContractVersion(alice, contract.version.id);
    assert.ok(share.ok);

    // Nothing in the lifecycle stops a client repeating this: the version stays signable until the
    // freelancer confirms a copy. The ceiling is what bounds it.
    let accepted = 0;
    let refusal: string | null = null;

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const result = await submitSignedDocument(share.share.token, UPLOAD, RETURNED_AT);
      if (result.ok) accepted += 1;
      else refusal = result.reason;
    }

    assert.equal(accepted, 10);
    assert.equal(refusal, "too-many-submissions");

    // Refused attempts leave no row behind, and by extension no file and no notification.
    const stored = await listContractSubmissions(alice, contract.version.id);
    assert.equal(stored.length, 10);
  });
});

describe("bytes written before the row that references them", () => {
  it("can be taken back, so a failed transaction leaves nothing permanent", async () => {
    // The storage key only exists once the bytes do, so the write has to come first. This is the
    // undo `submitSignedDocument` calls when the transaction that would have referenced the file
    // throws — without it, every failed upload left permanent bytes nothing could reach.
    const key = await storeSignedDocument(pdfBytes(), "application/pdf");
    const path = join(contractDocumentRoot(), key);
    assert.equal(existsSync(path), true);

    await discardSignedDocument(key);
    assert.equal(existsSync(path), false);

    // Best effort: undoing something already gone must not raise over the original error.
    await assert.doesNotReject(() => discardSignedDocument(key));
  });
});
