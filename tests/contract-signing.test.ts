/**
 * Signing is the most consequential thing a client can do in QuoteFlow: it ends the contract's
 * life as a live document and wins the deal.
 *
 * These tests pin what must hold at that boundary:
 *
 *   - the share credential is the only authority, re-resolved at signing time;
 *   - the signature lands on the exact version the token opens, once, and never on a draft;
 *   - signer fields are validated, and the confirmation is required rather than defaulted;
 *   - signing writes the version's status, the event, and the deal's outcome — and nothing else:
 *     the contract's content and its accepted quote are untouched;
 *   - the deal is won by the signature, not by anything the signer submits;
 *   - another workspace can neither sign nor see the result.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import {
  getContractSignature,
  getSharedContract,
  parseSignatureInput,
  revokeContractShare,
  shareContractVersion,
  signSharedContract,
  SIGNING_CONFIRMATION_STATEMENT,
} from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  getContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { contractSignatures, contractVersions, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = { name: "Build", description: null, unit: null, quantityThousandths: 2000, unitPriceMinor: 45000 };
const QUOTE_SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const ACCEPTED_AT = new Date("2026-08-25T10:00:00.000Z");
const CONTRACT_SENT_AT = new Date("2026-08-26T09:00:00.000Z");
const SIGNED_AT = new Date("2026-08-27T14:30:00.000Z");

const BODY = "1. Scope of work.\n2. Payment terms.\n3. Termination.";

const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

let alice: string;
let bob: string;

/** A sent contract with an active link — the state a signer actually meets. */
async function sentContract(workspaceId: string, name: string) {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: `${name.replace(/\s+/g, "-").toLowerCase()}@client.test`,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: `${name} internal title`,
    description: "Internal notes no client may read.",
    currency: "EUR",
    contractRequired: true,
  });
  assert.ok(deal.ok);

  const quote = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(quote.ok);
  assert.deepEqual(await addQuoteItem(workspaceId, quote.version.id, ITEM), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, quote.version.id, null, QUOTE_SENT_AT)).ok);

  const quoteShare = await shareQuoteVersion(workspaceId, quote.version.id);
  assert.ok(quoteShare.ok);
  assert.ok((await decideSharedQuote(quoteShare.share.token, "accepted", null, ACCEPTED_AT)).ok);

  const contract = await createContractForDeal(workspaceId, deal.deal.id);
  assert.ok(contract.ok);
  assert.deepEqual(
    await updateContractDraft(workspaceId, contract.version.id, {
      title: `${name} agreement`,
      body: BODY,
    }),
    { ok: true },
  );
  assert.ok((await sendContractVersion(workspaceId, contract.version.id, CONTRACT_SENT_AT)).ok);

  const share = await shareContractVersion(workspaceId, contract.version.id);
  assert.ok(share.ok);

  return {
    dealId: deal.deal.id,
    quoteVersionId: quote.version.id,
    contractVersionId: contract.version.id,
    token: share.share.token,
    shareId: share.share.id,
    clientEmail: client.contactEmail,
  };
}

function signingForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

const VALID_FIELDS = { ...SIGNER, confirm: "yes" };

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("signing a contract", () => {
  it("records the event, signs the version, and wins the deal", async () => {
    const prepared = await sentContract(alice, "Signable");

    const result = await signSharedContract(prepared.token, SIGNER, SIGNED_AT);
    assert.ok(result.ok);
    assert.deepEqual(result.signature, { signerName: SIGNER.signerName, signedAt: SIGNED_AT });

    // The version carries the outcome...
    const detail = await getContractForDeal(alice, prepared.dealId);
    assert.equal(detail?.version.status, "signed");

    // ...the event carries what happened...
    const signature = await getContractSignature(alice, prepared.contractVersionId);
    assert.equal(signature?.signerName, SIGNER.signerName);
    assert.equal(signature?.signerEmail, SIGNER.signerEmail);
    assert.equal(signature?.signature, SIGNER.signature);
    assert.equal(signature?.confirmationStatement, SIGNING_CONFIRMATION_STATEMENT);
    assert.deepEqual(signature?.signedAt, SIGNED_AT);
    assert.equal(signature?.contractShareId, prepared.shareId);

    // ...and the deal is won, because this contract was required.
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "won");
  });

  it("leaves the contract's content and its accepted quote exactly as they were", async () => {
    const prepared = await sentContract(alice, "Untouched");
    const versionBefore = (
      await db
        .select()
        .from(contractVersions)
        .where(eq(contractVersions.id, prepared.contractVersionId))
    ).at(0);
    const quoteBefore = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, prepared.quoteVersionId))
    ).at(0);

    assert.ok((await signSharedContract(prepared.token, SIGNER, SIGNED_AT)).ok);

    const versionAfter = (
      await db
        .select()
        .from(contractVersions)
        .where(eq(contractVersions.id, prepared.contractVersionId))
    ).at(0);
    const quoteAfter = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, prepared.quoteVersionId))
    ).at(0);

    // Status is the only column signing writes to the contract version.
    assert.deepEqual(versionAfter, { ...versionBefore, status: "signed" });
    assert.equal(versionAfter?.title, "Untouched agreement");
    assert.equal(versionAfter?.body, BODY);
    // The accepted quote is not touched at all, and stays the anchor.
    assert.deepEqual(quoteAfter, quoteBefore);
    assert.equal(quoteAfter?.status, "accepted");
    assert.equal(versionAfter?.quoteVersionId, prepared.quoteVersionId);
  });

  it("refuses a second signature on the same version", async () => {
    const prepared = await sentContract(alice, "Once");
    assert.ok((await signSharedContract(prepared.token, SIGNER, SIGNED_AT)).ok);

    const again = await signSharedContract(
      prepared.token,
      { ...SIGNER, signerName: "Someone Else" },
      new Date("2026-09-01T10:00:00.000Z"),
    );
    assert.deepEqual(again, { ok: false, reason: "not-signable" });

    // One event, and it is the first one.
    const events = await db
      .select()
      .from(contractSignatures)
      .where(eq(contractSignatures.contractVersionId, prepared.contractVersionId));
    assert.equal(events.length, 1);
    assert.equal(events[0]?.signerName, SIGNER.signerName);
  });

  it("refuses a draft, which no link can reach anyway", async () => {
    const client = await createClient(alice, { name: "Draft", company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Unsent",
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

    // No link can exist for a draft, so there is no token that could sign it.
    assert.deepEqual(await shareContractVersion(alice, contract.version.id), {
      ok: false,
      reason: "not-sent",
    });
    assert.equal((await getDeal(alice, deal.deal.id))?.status, "open");
  });
});

describe("the signing credential", () => {
  it("refuses a revoked link", async () => {
    const prepared = await sentContract(alice, "Revoked");
    assert.deepEqual(await revokeContractShare(alice, prepared.shareId), { ok: true });

    assert.deepEqual(await signSharedContract(prepared.token, SIGNER, SIGNED_AT), {
      ok: false,
      reason: "not-found",
    });

    // Nothing happened to the contract or the deal.
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "sent");
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
    assert.equal(await getContractSignature(alice, prepared.contractVersionId), null);
  });

  it("refuses an unknown or malformed token", async () => {
    await sentContract(alice, "Exists");

    for (const token of ["", "short", "../../etc/passwd", "a".repeat(64)]) {
      assert.deepEqual(await signSharedContract(token, SIGNER, SIGNED_AT), {
        ok: false,
        reason: "not-found",
      });
    }
  });

  it("does not accept a quote's token", async () => {
    const prepared = await sentContract(alice, "Wrong door");
    const quoteShare = await shareQuoteVersion(alice, prepared.quoteVersionId);
    assert.ok(quoteShare.ok);

    assert.deepEqual(await signSharedContract(quoteShare.share.token, SIGNER, SIGNED_AT), {
      ok: false,
      reason: "not-found",
    });
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "sent");
  });

  it("signs only the version its own token opens", async () => {
    const first = await sentContract(alice, "First");
    const second = await sentContract(alice, "Second");

    assert.ok((await signSharedContract(first.token, SIGNER, SIGNED_AT)).ok);

    // The other contract, in the same workspace, is untouched — as is its deal.
    assert.equal((await getContractForDeal(alice, second.dealId))?.version.status, "sent");
    assert.equal(await getContractSignature(alice, second.contractVersionId), null);
    assert.equal((await getDeal(alice, second.dealId))?.status, "open");
    assert.equal((await getDeal(alice, first.dealId))?.status, "won");
  });

  it("cannot reach or reveal another workspace's contract", async () => {
    const aliceContract = await sentContract(alice, "Alice");
    const bobContract = await sentContract(bob, "Bob");

    assert.ok((await signSharedContract(bobContract.token, SIGNER, SIGNED_AT)).ok);

    // Bob's signature is Bob's alone: Alice's contract, deal, and signature record are unchanged,
    // and neither workspace can read the other's event.
    assert.equal((await getContractForDeal(alice, aliceContract.dealId))?.version.status, "sent");
    assert.equal((await getDeal(alice, aliceContract.dealId))?.status, "open");
    assert.equal(await getContractSignature(alice, bobContract.contractVersionId), null);
    assert.equal(await getContractSignature(bob, aliceContract.contractVersionId), null);
    assert.ok(await getContractSignature(bob, bobContract.contractVersionId));
  });
});

describe("what the signer submits", () => {
  it("requires a name, a valid email, and a signature", () => {
    const missing = parseSignatureInput(signingForm({ confirm: "yes" }));
    assert.ok(!missing.ok);
    assert.ok(missing.fieldErrors.signerName);
    assert.ok(missing.fieldErrors.signerEmail);
    assert.ok(missing.fieldErrors.signature);

    const badEmail = parseSignatureInput(
      signingForm({ ...VALID_FIELDS, signerEmail: "not-an-address" }),
    );
    assert.ok(!badEmail.ok);
    assert.ok(badEmail.fieldErrors.signerEmail);

    const longName = parseSignatureInput(
      signingForm({ ...VALID_FIELDS, signerName: "n".repeat(161) }),
    );
    assert.ok(!longName.ok);
    assert.ok(longName.fieldErrors.signerName);
  });

  it("requires the confirmation to be explicit", () => {
    // Absent — an unchecked box sends nothing at all.
    const absent = parseSignatureInput(signingForm(SIGNER));
    assert.ok(!absent.ok);
    assert.ok(absent.fieldErrors.confirm);

    // And anything other than the expected value is not a confirmation either.
    for (const confirm of ["", "no", "on", "true"]) {
      const parsed = parseSignatureInput(signingForm({ ...SIGNER, confirm }));
      assert.ok(!parsed.ok);
      assert.ok(parsed.fieldErrors.confirm);
    }

    const confirmed = parseSignatureInput(signingForm(VALID_FIELDS));
    assert.ok(confirmed.ok);
    assert.deepEqual(confirmed.value, SIGNER);
  });

  it("cannot name the contract, the deal, the workspace, or the outcome", async () => {
    const prepared = await sentContract(alice, "No smuggling");
    const other = await sentContract(alice, "Other deal");

    // Extra fields a determined submitter might add are simply not read.
    const parsed = parseSignatureInput(
      signingForm({
        ...VALID_FIELDS,
        contractVersionId: other.contractVersionId,
        dealId: other.dealId,
        workspaceId: bob,
        status: "signed",
        dealStatus: "won",
        quoteVersionId: other.quoteVersionId,
      }),
    );
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, SIGNER);

    // Signing with them lands on the token's own version, and nothing else moves.
    assert.ok((await signSharedContract(prepared.token, parsed.value, SIGNED_AT)).ok);
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "signed");
    assert.equal((await getContractForDeal(alice, other.dealId))?.version.status, "sent");
    assert.equal((await getDeal(alice, other.dealId))?.status, "open");
  });
});

describe("what the client is shown", () => {
  it("offers signing on a sent version, prefilling the client's own email", async () => {
    const prepared = await sentContract(alice, "Before signing");

    const view = await getSharedContract(prepared.token);
    assert.equal(view?.signable, true);
    assert.equal(view?.signature, null);
    assert.equal(view?.status, "sent");
    assert.equal(view?.clientContactEmail, prepared.clientEmail);
  });

  it("shows the signature back and stops offering to sign", async () => {
    const prepared = await sentContract(alice, "After signing");
    assert.ok((await signSharedContract(prepared.token, SIGNER, SIGNED_AT)).ok);

    const view = await getSharedContract(prepared.token);
    assert.equal(view?.signable, false);
    assert.equal(view?.status, "signed");
    assert.deepEqual(view?.signature, { signerName: SIGNER.signerName, signedAt: SIGNED_AT });
    // The signer's email is not echoed into the client-facing view, and no ids leak with it.
    const serialized = JSON.stringify(view);
    assert.ok(!serialized.includes(SIGNER.signerEmail));
    assert.ok(!serialized.includes(prepared.contractVersionId));
    assert.ok(!serialized.includes(prepared.dealId));
    assert.ok(!serialized.includes(alice));
    assert.ok(!serialized.includes("Internal notes"));
  });

  it("keeps the signed contract readable through its link", async () => {
    const prepared = await sentContract(alice, "Still readable");
    assert.ok((await signSharedContract(prepared.token, SIGNER, SIGNED_AT)).ok);

    const view = await getSharedContract(prepared.token);
    assert.equal(view?.body, BODY);
    assert.equal(view?.title, "Still readable agreement");
    assert.equal(view?.quote.totalMinor, 90000);
  });

  it("stops being reachable when the link is revoked after signing", async () => {
    const prepared = await sentContract(alice, "Revoked after");
    assert.ok((await signSharedContract(prepared.token, SIGNER, SIGNED_AT)).ok);
    assert.deepEqual(await revokeContractShare(alice, prepared.shareId), { ok: true });

    // Revocation is an access fact: the signature and the won deal stand.
    assert.equal(await getSharedContract(prepared.token), null);
    assert.ok(await getContractSignature(alice, prepared.contractVersionId));
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "won");
  });
});
