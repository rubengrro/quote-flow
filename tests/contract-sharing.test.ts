/**
 * Sending a contract is the moment it stops being the freelancer's draft and becomes the client's
 * copy, and the share link is the only way the client reaches it.
 *
 * These tests pin what must hold across that boundary:
 *
 *   - only a draft can be sent, and sending freezes that exact version;
 *   - a link is minted for one contract version and opens nothing else, in either workspace;
 *   - a revoked or unknown token is indistinguishable from a token that never existed;
 *   - a draft is never reachable through a link, and revocation says nothing about the
 *     contract's own state;
 *   - the client-facing view carries no ids, no workspace, no deal, and no internal fields;
 *   - the accepted quote behind the contract stays exactly as the client accepted it.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import {
  getSharedContract,
  listContractShares,
  revokeContractShare,
  shareContractVersion,
} from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  getContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  decideSharedQuote,
  getSharedQuote,
  shareQuoteVersion,
} from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { contractVersions, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = { name: "Build", description: null, unit: null, quantityThousandths: 2000, unitPriceMinor: 45000 };
const QUOTE_SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const ACCEPTED_AT = new Date("2026-08-25T10:00:00.000Z");
const CONTRACT_SENT_AT = new Date("2026-08-26T09:00:00.000Z");

const BODY = "1. Scope of work.\n2. Payment terms.\n3. Termination.";

let alice: string;
let bob: string;

type Prepared = {
  dealId: string;
  quoteVersionId: string;
  contractVersionId: string;
};

/** A deal whose quote the client accepted, with a written contract draft ready to send. */
async function draftContract(
  workspaceId: string,
  name: string,
  body: string = BODY,
): Promise<Prepared> {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: `${name} Ltd`,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: `${name} internal title`,
    description: "Internal notes that no client may ever read.",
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
      title: `${name} services agreement`,
      body,
    }),
    { ok: true },
  );

  return {
    dealId: deal.deal.id,
    quoteVersionId: quote.version.id,
    contractVersionId: contract.version.id,
  };
}

/** The same, already sent and shared — the state a client actually meets. */
async function sharedContract(workspaceId: string, name: string) {
  const prepared = await draftContract(workspaceId, name);
  assert.ok((await sendContractVersion(workspaceId, prepared.contractVersionId, CONTRACT_SENT_AT)).ok);

  const share = await shareContractVersion(workspaceId, prepared.contractVersionId);
  assert.ok(share.ok);

  return { ...prepared, token: share.share.token, shareId: share.share.id };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("sending a contract version", () => {
  it("sends the draft and records when", async () => {
    const prepared = await draftContract(alice, "Sendable");

    const sent = await sendContractVersion(alice, prepared.contractVersionId, CONTRACT_SENT_AT);
    assert.ok(sent.ok);
    assert.equal(sent.version.status, "sent");
    assert.deepEqual(sent.version.sentAt, CONTRACT_SENT_AT);

    const detail = await getContractForDeal(alice, prepared.dealId);
    assert.equal(detail?.version.status, "sent");
    assert.deepEqual(detail?.version.sentAt, CONTRACT_SENT_AT);
    // Sending changes the version's state and nothing it says.
    assert.equal(detail?.version.body, BODY);
    assert.equal(detail?.version.versionNumber, 1);
  });

  it("refuses to send an empty agreement", async () => {
    const prepared = await draftContract(alice, "Empty", "");

    assert.deepEqual(await sendContractVersion(alice, prepared.contractVersionId), {
      ok: false,
      reason: "nothing-to-send",
    });
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "draft");
  });

  it("refuses to send a version twice", async () => {
    const prepared = await draftContract(alice, "Once only");
    assert.ok((await sendContractVersion(alice, prepared.contractVersionId, CONTRACT_SENT_AT)).ok);

    const again = await sendContractVersion(
      alice,
      prepared.contractVersionId,
      new Date("2026-09-01T09:00:00.000Z"),
    );
    assert.deepEqual(again, { ok: false, reason: "not-editable" });

    // The original send time stands.
    const stored = (
      await db
        .select()
        .from(contractVersions)
        .where(eq(contractVersions.id, prepared.contractVersionId))
    ).at(0);
    assert.deepEqual(stored?.sentAt, CONTRACT_SENT_AT);
  });

  it("refuses to send another workspace's contract", async () => {
    const prepared = await draftContract(alice, "Not Bob's");

    assert.deepEqual(await sendContractVersion(bob, prepared.contractVersionId), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "draft");
  });
});

describe("a sent contract version is immutable", () => {
  it("refuses every edit once sent", async () => {
    const shared = await sharedContract(alice, "Frozen");

    assert.deepEqual(
      await updateContractDraft(alice, shared.contractVersionId, {
        title: "Rewritten",
        body: "Different terms entirely.",
      }),
      { ok: false, reason: "not-editable" },
    );

    const detail = await getContractForDeal(alice, shared.dealId);
    assert.equal(detail?.version.title, "Frozen services agreement");
    assert.equal(detail?.version.body, BODY);
  });

  it("keeps the accepted quote it formalizes untouched", async () => {
    const shared = await sharedContract(alice, "Quote intact");

    const quote = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, shared.quoteVersionId))
    ).at(0);
    assert.equal(quote?.status, "accepted");

    const detail = await getContractForDeal(alice, shared.dealId);
    // Still anchored to the exact version that caused the contract to exist.
    assert.equal(detail?.version.quoteVersionId, shared.quoteVersionId);
    assert.equal(detail?.quote.versionNumber, 1);
  });
});

describe("client access to a contract", () => {
  it("opens the version the token was minted for", async () => {
    const shared = await sharedContract(alice, "Openable");

    const view = await getSharedContract(shared.token);
    assert.ok(view);
    assert.equal(view.title, "Openable services agreement");
    assert.equal(view.body, BODY);
    assert.equal(view.versionNumber, 1);
    assert.equal(view.status, "sent");
    assert.deepEqual(view.sentAt, CONTRACT_SENT_AT);
    assert.equal(view.freelancerName, "Alice Design");
    assert.equal(view.clientName, "Openable client");
    assert.equal(view.clientCompany, "Openable Ltd");
  });

  it("shows the accepted quote's own amount, and nothing more of it", async () => {
    const shared = await sharedContract(alice, "Amounts");

    const view = await getSharedContract(shared.token);
    // 2 × 450.00 = 900.00, as the client accepted it.
    assert.deepEqual(view?.quote, {
      versionNumber: 1,
      title: "Amounts internal title",
      currency: "EUR",
      totalMinor: 90000,
    });
  });

  it("exposes only the fields the client experience needs", async () => {
    const shared = await sharedContract(alice, "Narrow");

    const view = await getSharedContract(shared.token);
    assert.ok(view);
    assert.deepEqual(Object.keys(view).sort(), [
      "body",
      // The presentation this version was sent with, from its own snapshot.
      "brand",
      "canRequestChanges",
      "changeRequests",
      "clientCompany",
      // The client's own contact address, prefilled into the signing form and nothing more.
      "clientContactEmail",
      "clientName",
      "freelancerName",
      "quote",
      "sentAt",
      "signable",
      "signature",
      "status",
      "submissions",
      "superseded",
      // How to read this document's own dates. Not a workspace setting the client can reach —
      // just the timezone the sender's dates were written in, which is what stops this page and
      // the generated PDF from disagreeing about a date.
      "timezone",
      "title",
      "versionNumber",
    ]);

    // No ids, no workspace, no deal — and the deal's internal description is nowhere in it.
    const serialized = JSON.stringify(view);
    assert.ok(!serialized.includes(shared.dealId));
    assert.ok(!serialized.includes(shared.contractVersionId));
    assert.ok(!serialized.includes(shared.quoteVersionId));
    assert.ok(!serialized.includes(alice));
    assert.ok(!serialized.includes("Internal notes"));
  });

  it("refuses an unknown, malformed, or empty token", async () => {
    await sharedContract(alice, "Exists");

    assert.equal(await getSharedContract(""), null);
    assert.equal(await getSharedContract("short"), null);
    assert.equal(await getSharedContract("../../etc/passwd"), null);
    assert.equal(await getSharedContract("a".repeat(64)), null);
  });

  it("never opens a draft", async () => {
    const prepared = await draftContract(alice, "Still a draft");

    // A link cannot even be minted for one.
    assert.deepEqual(await shareContractVersion(alice, prepared.contractVersionId), {
      ok: false,
      reason: "not-sent",
    });
    assert.deepEqual(await listContractShares(alice, prepared.contractVersionId), []);
  });

  it("does not accept a quote's token", async () => {
    const shared = await sharedContract(alice, "Wrong door");

    const quoteShare = await shareQuoteVersion(alice, shared.quoteVersionId);
    assert.ok(quoteShare.ok);

    // A quote token is looked up in a different table, so it opens no contract at all.
    assert.equal(await getSharedContract(quoteShare.share.token), null);
    // And the contract's own token opens no quote.
    assert.equal(await getSharedQuote(shared.token), null);
  });
});

describe("revoking client access", () => {
  it("closes the link without touching the contract", async () => {
    const shared = await sharedContract(alice, "Revocable");
    assert.ok(await getSharedContract(shared.token));

    assert.deepEqual(await revokeContractShare(alice, shared.shareId), { ok: true });

    assert.equal(await getSharedContract(shared.token), null);
    // Revocation is an access fact: the version is still sent, still saying the same thing.
    const detail = await getContractForDeal(alice, shared.dealId);
    assert.equal(detail?.version.status, "sent");
    assert.equal(detail?.version.body, BODY);
    assert.deepEqual(detail?.version.sentAt, CONTRACT_SENT_AT);
  });

  it("keeps the revoked link identifiable, and revoking again is not an error", async () => {
    const shared = await sharedContract(alice, "Revoked twice");
    assert.deepEqual(await revokeContractShare(alice, shared.shareId), { ok: true });
    assert.deepEqual(await revokeContractShare(alice, shared.shareId), { ok: true });

    const links = await listContractShares(alice, shared.contractVersionId);
    assert.equal(links.length, 1);
    assert.ok(links[0]?.revokedAt);
  });

  it("leaves a second link working", async () => {
    const shared = await sharedContract(alice, "Two links");
    const second = await shareContractVersion(alice, shared.contractVersionId);
    assert.ok(second.ok);

    assert.deepEqual(await revokeContractShare(alice, shared.shareId), { ok: true });

    assert.equal(await getSharedContract(shared.token), null);
    assert.ok(await getSharedContract(second.share.token));
  });

  it("refuses to revoke another workspace's link", async () => {
    const shared = await sharedContract(alice, "Bob cannot revoke");

    assert.deepEqual(await revokeContractShare(bob, shared.shareId), {
      ok: false,
      reason: "unknown-share",
    });
    // The link still works, which is what makes the refusal meaningful.
    assert.ok(await getSharedContract(shared.token));
  });
});

describe("one token, one contract version", () => {
  it("does not reach another workspace's contract", async () => {
    const [aliceShared, bobShared] = [
      await sharedContract(alice, "Alice agreement"),
      await sharedContract(bob, "Bob agreement"),
    ];

    const aliceView = await getSharedContract(aliceShared.token);
    const bobView = await getSharedContract(bobShared.token);
    assert.equal(aliceView?.freelancerName, "Alice Design");
    assert.equal(bobView?.freelancerName, "Bob Studio");
    assert.equal(aliceView?.title, "Alice agreement services agreement");
    assert.equal(bobView?.title, "Bob agreement services agreement");

    // Neither workspace can list or revoke the other's link.
    assert.deepEqual(await listContractShares(bob, aliceShared.contractVersionId), []);
    assert.deepEqual(await revokeContractShare(alice, bobShared.shareId), {
      ok: false,
      reason: "unknown-share",
    });
  });

  it("does not reach another contract in the same workspace", async () => {
    const first = await sharedContract(alice, "First deal");
    const second = await sharedContract(alice, "Second deal");

    const view = await getSharedContract(first.token);
    assert.equal(view?.title, "First deal services agreement");
    assert.equal(view?.clientName, "First deal client");

    const serialized = JSON.stringify(view);
    assert.ok(!serialized.includes("Second deal"));
    assert.ok(!serialized.includes(second.contractVersionId));
  });

  it("cannot be created for a version in another workspace", async () => {
    const prepared = await draftContract(alice, "Not shareable by Bob");
    assert.ok((await sendContractVersion(alice, prepared.contractVersionId, CONTRACT_SENT_AT)).ok);

    assert.deepEqual(await shareContractVersion(bob, prepared.contractVersionId), {
      ok: false,
      reason: "unknown-version",
    });
    assert.deepEqual(await listContractShares(alice, prepared.contractVersionId), []);
  });
});
