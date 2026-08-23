/**
 * Expiry and access keys are controls on the *link*, not on the document.
 *
 * PRODUCT.md §7 keeps commercial expiry and access revocation apart, and §15 requires that holding
 * one credential reveal nothing else. These tests pin what that means once a link can also expire
 * or ask for a key:
 *
 *   - an unprotected link behaves exactly as it always did;
 *   - a protected link opens nothing until the right key is entered, and every failure — wrong
 *     key, unknown token, revoked, expired — is answered the same way;
 *   - an unlock proves one thing about one share: it does not open another link, does not survive
 *     revocation or expiry, and dies when the key is regenerated;
 *   - consequential actions go through the same gate as the page;
 *   - the plaintext key exists once, at generation, and the hash never leaves the data layer.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { createClient } from "../lib/data/clients.ts";
import {
  contractUnlockCookieName,
  getContractShareState,
  getSharedContract,
  listContractShares,
  regenerateContractShareKey,
  shareContractVersion,
  signSharedContract,
  unlockContractShare,
} from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  decideSharedQuote,
  getQuoteShareState,
  getSharedQuote,
  listQuoteShares,
  parseShareAccessInput,
  quoteUnlockCookieName,
  regenerateQuoteShareKey,
  revokeQuoteShare,
  shareQuoteVersion,
  unlockQuoteShare,
} from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { isShareExpired, mintAccessKey, normalizeAccessKey } from "../lib/share-access.ts";
import { createWorkspace } from "./support.ts";

const ITEM = {
  name: "Design",
  description: null,
  unit: null,
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const NOW = new Date("2026-08-23T10:00:00.000Z");
const LATER = new Date("2026-08-30T10:00:00.000Z");
const EXPIRES_AT = new Date("2026-08-25T23:59:59.999Z");

const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

let alice: string;
let bob: string;

/** A sent quote version, ready to be shared however the test needs. */
async function sentQuote(workspaceId: string, name: string) {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: name,
    description: null,
    currency: "EUR",
    contractRequired: true,
  });
  assert.ok(deal.ok);

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);
  assert.deepEqual(await addQuoteItem(workspaceId, quote.version.id, ITEM), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, quote.version.id, null, SENT_AT)).ok);

  return { dealId: deal.deal.id, versionId: quote.version.id };
}

/** A sent contract on an accepted quote, ready to be shared. */
async function sentContract(workspaceId: string, name: string) {
  const quote = await sentQuote(workspaceId, name);
  const open = await shareQuoteVersion(workspaceId, quote.versionId);
  assert.ok(open.ok);
  assert.ok((await decideSharedQuote(open.share.token, "accepted", null, NOW)).ok);

  const contract = await createContractForDeal(workspaceId, quote.dealId);
  assert.ok(contract.ok);
  assert.deepEqual(
    await updateContractDraft(workspaceId, contract.version.id, {
      title: `${name} agreement`,
      body: "1. Scope. 2. Terms.",
    }),
    { ok: true },
  );
  assert.ok((await sendContractVersion(workspaceId, contract.version.id, SENT_AT)).ok);

  return { dealId: quote.dealId, versionId: contract.version.id };
}

/** Unlocks a quote link and returns the proof a browser would carry. */
async function unlockedProof(token: string, key: string, now = NOW): Promise<string> {
  const unlocked = await unlockQuoteShare(token, key, now);
  assert.ok(unlocked.ok);
  return unlocked.cookie.value;
}

function accessForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("a link with no controls on it", () => {
  it("behaves exactly as it always did", async () => {
    const quote = await sentQuote(alice, "Unprotected");
    const share = await shareQuoteVersion(alice, quote.versionId);
    assert.ok(share.ok);
    // No key was asked for, so none was generated.
    assert.equal(share.accessKey, undefined);
    assert.equal(share.share.protected, false);
    assert.equal(share.share.expiresAt, null);

    assert.equal(await getQuoteShareState(share.share.token, undefined, NOW), "open");
    assert.ok(await getSharedQuote(share.share.token, NOW));
    assert.deepEqual(await decideSharedQuote(share.share.token, "accepted", null, NOW), {
      ok: true,
      status: "accepted",
    });
  });
});

describe("a link protected by an access key", () => {
  it("opens nothing until the key is entered, then opens for this browser", async () => {
    const quote = await sentQuote(alice, "Protected");
    const share = await shareQuoteVersion(alice, quote.versionId, { protect: true });
    assert.ok(share.ok);
    assert.ok(share.accessKey);
    assert.equal(share.share.protected, true);
    // Four groups of four, from an alphabet without the letters that are misread.
    assert.match(share.accessKey, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);

    // Before unlocking: locked, and no content at all.
    assert.equal(await getQuoteShareState(share.share.token, undefined, NOW), "locked");
    assert.equal(await getSharedQuote(share.share.token, NOW), null);

    const proof = await unlockedProof(share.share.token, share.accessKey);
    assert.equal(await getQuoteShareState(share.share.token, proof, NOW), "open");
    const view = await getSharedQuote(share.share.token, NOW, proof);
    assert.ok(view);
    assert.equal(view.versionNumber, 1);
  });

  it("accepts the key however it was typed, and refuses a wrong one", async () => {
    const quote = await sentQuote(alice, "Typed differently");
    const share = await shareQuoteVersion(alice, quote.versionId, { protect: true });
    assert.ok(share.ok && share.accessKey);

    // Case and separators are presentation, not secret.
    assert.ok((await unlockQuoteShare(share.share.token, share.accessKey.toLowerCase(), NOW)).ok);
    assert.ok(
      (await unlockQuoteShare(share.share.token, share.accessKey.replace(/-/g, " "), NOW)).ok,
    );

    for (const wrong of ["", "0000-0000-0000-0000", `${share.accessKey}X`]) {
      assert.deepEqual(await unlockQuoteShare(share.share.token, wrong, NOW), { ok: false });
    }

    // An unknown token answers exactly like a wrong key.
    assert.deepEqual(await unlockQuoteShare("a".repeat(64), share.accessKey, NOW), { ok: false });
  });

  it("cannot be acted on without an unlock", async () => {
    const quote = await sentQuote(alice, "No action while locked");
    const share = await shareQuoteVersion(alice, quote.versionId, { protect: true });
    assert.ok(share.ok && share.accessKey);

    assert.deepEqual(await decideSharedQuote(share.share.token, "accepted", null, NOW), {
      ok: false,
      reason: "not-found",
    });

    const proof = await unlockedProof(share.share.token, share.accessKey);
    assert.deepEqual(await decideSharedQuote(share.share.token, "accepted", null, NOW, proof), {
      ok: true,
      status: "accepted",
    });
  });

  it("does not open a different link", async () => {
    const first = await sentQuote(alice, "First link");
    const second = await sentQuote(alice, "Second link");
    const firstShare = await shareQuoteVersion(alice, first.versionId, { protect: true });
    const secondShare = await shareQuoteVersion(alice, second.versionId, { protect: true });
    assert.ok(firstShare.ok && firstShare.accessKey);
    assert.ok(secondShare.ok && secondShare.accessKey);

    const proof = await unlockedProof(firstShare.share.token, firstShare.accessKey);

    // The proof names one share, so it opens exactly that one.
    assert.equal(await getQuoteShareState(firstShare.share.token, proof, NOW), "open");
    assert.equal(await getQuoteShareState(secondShare.share.token, proof, NOW), "locked");
    // Nor does the other link's key open this one.
    assert.deepEqual(
      await unlockQuoteShare(firstShare.share.token, secondShare.accessKey, NOW),
      { ok: false },
    );
  });

  it("stops working when the key is regenerated", async () => {
    const quote = await sentQuote(alice, "Rekeyed");
    const share = await shareQuoteVersion(alice, quote.versionId, { protect: true });
    assert.ok(share.ok && share.accessKey);

    const proof = await unlockedProof(share.share.token, share.accessKey);
    assert.equal(await getQuoteShareState(share.share.token, proof, NOW), "open");

    const regenerated = await regenerateQuoteShareKey(alice, share.share.id);
    assert.ok(regenerated.ok);
    assert.notEqual(regenerated.accessKey, share.accessKey);

    // The old key is dead, and so is the unlock issued under it.
    assert.deepEqual(await unlockQuoteShare(share.share.token, share.accessKey, NOW), {
      ok: false,
    });
    assert.equal(await getQuoteShareState(share.share.token, proof, NOW), "locked");
    assert.deepEqual(await decideSharedQuote(share.share.token, "accepted", null, NOW, proof), {
      ok: false,
      reason: "not-found",
    });

    // The new one works.
    const fresh = await unlockedProof(share.share.token, regenerated.accessKey);
    assert.equal(await getQuoteShareState(share.share.token, fresh, NOW), "open");
  });

  it("refuses to regenerate another workspace's key", async () => {
    const quote = await sentQuote(alice, "Not Bob's key");
    const share = await shareQuoteVersion(alice, quote.versionId, { protect: true });
    assert.ok(share.ok && share.accessKey);

    assert.deepEqual(await regenerateQuoteShareKey(bob, share.share.id), {
      ok: false,
      reason: "unknown-share",
    });
    // Alice's key still works, which is what makes the refusal meaningful.
    assert.ok((await unlockQuoteShare(share.share.token, share.accessKey, NOW)).ok);
  });
});

describe("a link that expires", () => {
  it("opens before its date and nothing after it", async () => {
    const quote = await sentQuote(alice, "Expiring");
    const share = await shareQuoteVersion(alice, quote.versionId, { expiresAt: EXPIRES_AT });
    assert.ok(share.ok);
    assert.deepEqual(share.share.expiresAt, EXPIRES_AT);

    assert.equal(await getQuoteShareState(share.share.token, undefined, NOW), "open");
    assert.ok(await getSharedQuote(share.share.token, NOW));

    // After the date it is indistinguishable from a link that never existed.
    assert.equal(await getQuoteShareState(share.share.token, undefined, LATER), "not-found");
    assert.equal(await getSharedQuote(share.share.token, LATER), null);
    assert.deepEqual(await decideSharedQuote(share.share.token, "accepted", null, LATER), {
      ok: false,
      reason: "not-found",
    });
  });

  it("takes back an unlock a client already had", async () => {
    const quote = await sentQuote(alice, "Unlocked then expired");
    const share = await shareQuoteVersion(alice, quote.versionId, {
      protect: true,
      expiresAt: EXPIRES_AT,
    });
    assert.ok(share.ok && share.accessKey);

    const proof = await unlockedProof(share.share.token, share.accessKey);
    assert.equal(await getQuoteShareState(share.share.token, proof, NOW), "open");

    // Expiry is re-read from the row on every request, so the proof is worth nothing after it.
    assert.equal(await getQuoteShareState(share.share.token, proof, LATER), "not-found");
    assert.deepEqual(await decideSharedQuote(share.share.token, "accepted", null, LATER, proof), {
      ok: false,
      reason: "not-found",
    });
  });

  it("takes back an unlock when the link is revoked", async () => {
    const quote = await sentQuote(alice, "Unlocked then revoked");
    const share = await shareQuoteVersion(alice, quote.versionId, { protect: true });
    assert.ok(share.ok && share.accessKey);

    const proof = await unlockedProof(share.share.token, share.accessKey);
    assert.deepEqual(await revokeQuoteShare(alice, share.share.id), { ok: true });

    assert.equal(await getQuoteShareState(share.share.token, proof, NOW), "not-found");
    assert.equal(await getSharedQuote(share.share.token, NOW, proof), null);
    assert.deepEqual(await decideSharedQuote(share.share.token, "accepted", null, NOW, proof), {
      ok: false,
      reason: "not-found",
    });
    assert.deepEqual(await unlockQuoteShare(share.share.token, share.accessKey, NOW), {
      ok: false,
    });
  });

  it("is separate from the quote's own validity", () => {
    // Access expiry is a fact about the link and a clock, and nothing else.
    assert.equal(isShareExpired(null, LATER), false);
    assert.equal(isShareExpired(EXPIRES_AT, NOW), false);
    assert.equal(isShareExpired(EXPIRES_AT, LATER), true);
  });

  it("validates a submitted expiry date", () => {
    const none = parseShareAccessInput(accessForm({}), NOW, "UTC");
    assert.ok(none.ok);
    assert.deepEqual(none.value, { expiresAt: null, protect: false });

    const chosen = parseShareAccessInput(
      accessForm({ expiresAt: "2026-08-25", protect: "yes" }),
      NOW,
      "UTC",
    );
    assert.ok(chosen.ok);
    assert.deepEqual(chosen.value.expiresAt, EXPIRES_AT);
    assert.equal(chosen.value.protect, true);

    // The same date in a different workspace is a different instant: the link works through the
    // whole of the 25th *there*, which in Auckland ends earlier in absolute terms.
    const auckland = parseShareAccessInput(
      accessForm({ expiresAt: "2026-08-25" }),
      NOW,
      "Pacific/Auckland",
    );
    assert.ok(auckland.ok);
    assert.equal(auckland.value.expiresAt?.toISOString(), "2026-08-25T11:59:59.999Z");

    for (const expiresAt of ["yesterday", "2026-13-45", "2026-08-01"]) {
      const bad = parseShareAccessInput(accessForm({ expiresAt }), NOW, "UTC");
      assert.equal(bad.ok, false, expiresAt);
    }
  });
});

describe("contract links carry the same controls", () => {
  it("locks, unlocks, and gates signing", async () => {
    const contract = await sentContract(alice, "Protected contract");
    const share = await shareContractVersion(alice, contract.versionId, { protect: true });
    assert.ok(share.ok && share.accessKey);

    assert.equal(await getContractShareState(share.share.token, undefined, NOW), "locked");
    assert.equal(await getSharedContract(share.share.token, NOW), null);

    // Signing is refused while the link is locked, whatever a browser was showing.
    assert.deepEqual(await signSharedContract(share.share.token, SIGNER, NOW), {
      ok: false,
      reason: "not-found",
    });

    const unlocked = await unlockContractShare(share.share.token, share.accessKey, NOW);
    assert.ok(unlocked.ok);
    const proof = unlocked.cookie.value;

    assert.ok(await getSharedContract(share.share.token, NOW, proof));
    assert.ok((await signSharedContract(share.share.token, SIGNER, NOW, proof)).ok);
  });

  it("keeps quote and contract unlocks apart", async () => {
    const quote = await sentQuote(alice, "Quote side");
    const quoteShare = await shareQuoteVersion(alice, quote.versionId, { protect: true });
    assert.ok(quoteShare.ok && quoteShare.accessKey);

    const contract = await sentContract(alice, "Contract side");
    const contractShare = await shareContractVersion(alice, contract.versionId, {
      protect: true,
    });
    assert.ok(contractShare.ok && contractShare.accessKey);

    const quoteProof = await unlockedProof(quoteShare.share.token, quoteShare.accessKey);

    // A quote's unlock is not a contract's, and the two boundaries do not share a namespace.
    assert.equal(await getContractShareState(contractShare.share.token, quoteProof, NOW), "locked");
    assert.deepEqual(
      await unlockContractShare(contractShare.share.token, quoteShare.accessKey, NOW),
      { ok: false },
    );
    assert.notEqual(
      await quoteUnlockCookieName(quoteShare.share.token, NOW),
      await contractUnlockCookieName(contractShare.share.token, NOW),
    );
  });

  it("expires independently of the contract's own lifecycle", async () => {
    const contract = await sentContract(alice, "Expiring contract");
    const share = await shareContractVersion(alice, contract.versionId, {
      expiresAt: EXPIRES_AT,
    });
    assert.ok(share.ok);

    assert.ok(await getSharedContract(share.share.token, NOW));
    assert.equal(await getSharedContract(share.share.token, LATER), null);
    assert.deepEqual(await signSharedContract(share.share.token, SIGNER, LATER), {
      ok: false,
      reason: "not-found",
    });
  });
});

describe("what the freelancer's own views may hold", () => {
  it("never carries a key hash, and says only whether one is set", async () => {
    const quote = await sentQuote(alice, "Listed");
    const protectedShare = await shareQuoteVersion(alice, quote.versionId, {
      protect: true,
      expiresAt: EXPIRES_AT,
    });
    assert.ok(protectedShare.ok && protectedShare.accessKey);
    const openShare = await shareQuoteVersion(alice, quote.versionId);
    assert.ok(openShare.ok);

    const links = await listQuoteShares(alice, quote.versionId);
    assert.equal(links.length, 2);

    const serialized = JSON.stringify(links);
    assert.ok(!serialized.includes("scrypt"));
    // The plaintext exists once, at generation, and is nowhere in any later read.
    assert.ok(!serialized.includes(protectedShare.accessKey));

    const listed = links.find((link) => link.id === protectedShare.share.id);
    assert.equal(listed?.protected, true);
    assert.deepEqual(listed?.expiresAt, EXPIRES_AT);
    assert.equal(links.find((link) => link.id === openShare.share.id)?.protected, false);

    // Nor does the client-facing view mention any of it.
    const view = await getSharedQuote(openShare.share.token, NOW);
    assert.ok(!JSON.stringify(view).includes("scrypt"));
  });

  it("keeps contract links to their own workspace", async () => {
    const contract = await sentContract(alice, "Alice's contract link");
    const share = await shareContractVersion(alice, contract.versionId, { protect: true });
    assert.ok(share.ok && share.accessKey);

    assert.deepEqual(await listContractShares(bob, contract.versionId), []);
    assert.deepEqual(await regenerateContractShareKey(bob, share.share.id), {
      ok: false,
      reason: "unknown-share",
    });
    assert.ok((await unlockContractShare(share.share.token, share.accessKey, NOW)).ok);
  });
});

describe("the key itself", () => {
  it("is high-entropy and normalized consistently", () => {
    const keys = new Set(Array.from({ length: 50 }, () => mintAccessKey()));
    // 80 bits: fifty draws colliding would be a broken generator, not bad luck.
    assert.equal(keys.size, 50);

    for (const key of keys) {
      assert.match(key, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
      // I, L, O, and U are excluded so a key can be read aloud without ambiguity.
      assert.ok(!/[ILOU]/.test(key));
    }

    assert.equal(normalizeAccessKey(" abcd-1234 "), "ABCD1234");
    assert.equal(normalizeAccessKey("ABCD1234"), "ABCD1234");
  });
});
