/**
 * A contract revision is how a sent contract "changes" without changing: the version the client
 * holds is left exactly as they saw it, and the next one starts as a copy of its content.
 *
 * These tests pin what must hold across that boundary:
 *
 *   - a change request is a client action on one exact version, through one exact share;
 *   - a revision follows a change request, from the current version, once — and never from a
 *     signed version, which is terminal;
 *   - the copy carries title, body, and the same accepted quote — and nothing that describes the
 *     old version's history: no sent timestamp, no shares, no signatures, no requests, no status;
 *   - the previous version keeps everything, including a link that still opens it read-only;
 *   - "current" stays derived from the highest version number, with nothing else recording it;
 *   - a superseded link never shows the new draft, and can no longer act.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import {
  getContractSignature,
  getSharedContract,
  listContractChangeRequests,
  listContractShares,
  parseContractChangeRequestInput,
  requestContractChanges,
  revokeContractShare,
  shareContractVersion,
  signSharedContract,
} from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  createContractRevision,
  getContractForDeal,
  getContractVersionForDeal,
  listContractVersions,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { contractChangeRequests, contractVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = { name: "Build", description: null, unit: null, quantityThousandths: 2000, unitPriceMinor: 45000 };
const QUOTE_SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const ACCEPTED_AT = new Date("2026-08-25T10:00:00.000Z");
const SENT_AT = new Date("2026-08-26T09:00:00.000Z");
const ASKED_AT = new Date("2026-08-27T11:00:00.000Z");
const REVISED_AT = new Date("2026-08-28T09:00:00.000Z");

const BODY = "1. Scope of work.\n2. Payment terms.";
const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

let alice: string;
let bob: string;

/** A sent contract with an active link — the state a client meets before asking for changes. */
async function sentContract(workspaceId: string, name: string) {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: null,
    contactEmail: null,
  });
  const deal = await createDeal(workspaceId, {
    clientId: client.id,
    title: `${name} internal title`,
    description: null,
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
  assert.ok((await sendContractVersion(workspaceId, contract.version.id, SENT_AT)).ok);

  const share = await shareContractVersion(workspaceId, contract.version.id);
  assert.ok(share.ok);

  return {
    dealId: deal.deal.id,
    contractId: contract.contract.id,
    quoteVersionId: quote.version.id,
    versionId: contract.version.id,
    token: share.share.token,
    shareId: share.share.id,
  };
}

/** The same, with the client's change request already recorded. */
async function awaitingRevision(workspaceId: string, name: string) {
  const prepared = await sentContract(workspaceId, name);
  assert.ok(
    (await requestContractChanges(prepared.token, "Please shorten the notice period.", ASKED_AT))
      .ok,
  );
  return prepared;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("a client asking for changes", () => {
  it("records the request against the exact version and share", async () => {
    const prepared = await sentContract(alice, "Askable");

    const result = await requestContractChanges(prepared.token, "Shorten the term.", ASKED_AT);
    assert.ok(result.ok);
    assert.deepEqual(result.request, { message: "Shorten the term.", createdAt: ASKED_AT });

    const stored = await db
      .select()
      .from(contractChangeRequests)
      .where(eq(contractChangeRequests.contractVersionId, prepared.versionId));
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.message, "Shorten the term.");
    assert.equal(stored[0]?.contractShareId, prepared.shareId);
    assert.equal(stored[0]?.workspaceId, alice);

    // The version carries the state; the row carries what was said.
    const detail = await getContractForDeal(alice, prepared.dealId);
    assert.equal(detail?.version.status, "changes_requested");
    // And nothing else about the version moved.
    assert.equal(detail?.version.body, BODY);
    assert.deepEqual(detail?.version.sentAt, SENT_AT);
    assert.equal(detail?.version.quoteVersionId, prepared.quoteVersionId);
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });

  it("requires a message", () => {
    const empty = new FormData();
    empty.append("message", "   ");
    const parsed = parseContractChangeRequestInput(empty);
    assert.ok(!parsed.ok);
    assert.ok(parsed.fieldErrors.message);

    const long = new FormData();
    long.append("message", "x".repeat(2001));
    const tooLong = parseContractChangeRequestInput(long);
    assert.ok(!tooLong.ok);
    assert.ok(tooLong.fieldErrors.message);

    const fine = new FormData();
    fine.append("message", "Shorter term, please.");
    const ok = parseContractChangeRequestInput(fine);
    assert.ok(ok.ok);
    assert.equal(ok.value, "Shorter term, please.");
  });

  it("refuses a revoked or unknown link", async () => {
    const prepared = await sentContract(alice, "Revoked");
    assert.deepEqual(await revokeContractShare(alice, prepared.shareId), { ok: true });

    assert.deepEqual(await requestContractChanges(prepared.token, "Change it.", ASKED_AT), {
      ok: false,
      reason: "not-found",
    });
    for (const token of ["", "short", "a".repeat(64)]) {
      assert.deepEqual(await requestContractChanges(token, "Change it.", ASKED_AT), {
        ok: false,
        reason: "not-found",
      });
    }

    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "sent");
    assert.deepEqual(await listContractChangeRequests(alice, prepared.versionId), []);
  });

  it("refuses a signed version", async () => {
    const prepared = await sentContract(alice, "Signed");
    assert.ok((await signSharedContract(prepared.token, SIGNER, ASKED_AT)).ok);

    assert.deepEqual(await requestContractChanges(prepared.token, "Actually, change it.", ASKED_AT), {
      ok: false,
      reason: "not-actionable",
    });
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "signed");
    assert.deepEqual(await listContractChangeRequests(alice, prepared.versionId), []);
  });

  it("refuses a version that already carries a request", async () => {
    const prepared = await awaitingRevision(alice, "Asked once");

    assert.deepEqual(await requestContractChanges(prepared.token, "And another thing.", ASKED_AT), {
      ok: false,
      reason: "not-actionable",
    });
    assert.equal((await listContractChangeRequests(alice, prepared.versionId)).length, 1);
  });
});

describe("creating a revision", () => {
  it("starts the next version as an editable draft of the same contract", async () => {
    const prepared = await awaitingRevision(alice, "Revised");

    const revision = await createContractRevision(alice, prepared.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.equal(revision.version.contractId, prepared.contractId);
    assert.equal(revision.version.versionNumber, 2);
    assert.equal(revision.version.status, "draft");
    assert.equal(revision.version.sentAt, null);

    // It is the current version now, derived from the number and nothing else.
    const current = await getContractForDeal(alice, prepared.dealId);
    assert.equal(current?.version.id, revision.version.id);

    // And it is editable, while the previous one is not.
    assert.deepEqual(
      await updateContractDraft(alice, revision.version.id, {
        title: "Revised agreement",
        body: "1. Scope of work.\n2. Payment terms.\n3. Shorter notice.",
      }),
      { ok: true },
    );
    assert.deepEqual(
      await updateContractDraft(alice, prepared.versionId, { title: "No", body: "No" }),
      { ok: false, reason: "not-editable" },
    );
  });

  it("copies the title, the body, and the same accepted quote", async () => {
    const prepared = await awaitingRevision(alice, "Copied");

    const revision = await createContractRevision(alice, prepared.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.equal(revision.version.title, "Copied agreement");
    assert.equal(revision.version.body, BODY);
    // The contract still formalizes the exact quote version that caused it to exist.
    assert.equal(revision.version.quoteVersionId, prepared.quoteVersionId);
  });

  it("carries over no links, no signatures, and no change requests", async () => {
    const prepared = await awaitingRevision(alice, "Nothing carried");

    const revision = await createContractRevision(alice, prepared.versionId, REVISED_AT);
    assert.ok(revision.ok);

    assert.deepEqual(await listContractShares(alice, revision.version.id), []);
    assert.deepEqual(await listContractChangeRequests(alice, revision.version.id), []);
    assert.equal(await getContractSignature(alice, revision.version.id), null);

    // The previous version keeps all three.
    assert.equal((await listContractShares(alice, prepared.versionId)).length, 1);
    assert.equal((await listContractChangeRequests(alice, prepared.versionId)).length, 1);
  });

  it("leaves the previous version exactly as the client saw it", async () => {
    const prepared = await awaitingRevision(alice, "Untouched");
    const before = (
      await db.select().from(contractVersions).where(eq(contractVersions.id, prepared.versionId))
    ).at(0);

    const revision = await createContractRevision(alice, prepared.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.deepEqual(
      await updateContractDraft(alice, revision.version.id, { title: "New", body: "New terms." }),
      { ok: true },
    );

    const after = (
      await db.select().from(contractVersions).where(eq(contractVersions.id, prepared.versionId))
    ).at(0);
    assert.deepEqual(after, before);
    assert.equal(after?.status, "changes_requested");
  });

  it("sequences versions and keeps the history readable", async () => {
    const prepared = await awaitingRevision(alice, "Sequenced");
    const second = await createContractRevision(alice, prepared.versionId, REVISED_AT);
    assert.ok(second.ok);

    // Send and have the client ask again, so a third version is reachable.
    assert.ok((await sendContractVersion(alice, second.version.id, REVISED_AT)).ok);
    const share = await shareContractVersion(alice, second.version.id);
    assert.ok(share.ok);
    assert.ok((await requestContractChanges(share.share.token, "Once more.", REVISED_AT)).ok);

    const third = await createContractRevision(alice, second.version.id, REVISED_AT);
    assert.ok(third.ok);
    assert.equal(third.version.versionNumber, 3);

    assert.deepEqual(
      (await listContractVersions(alice, prepared.contractId)).map((entry) => [
        entry.versionNumber,
        entry.status,
        entry.current,
      ]),
      [
        [3, "draft", true],
        [2, "changes_requested", false],
        [1, "changes_requested", false],
      ],
    );

    // Superseded versions stay readable by number.
    const v1 = await getContractVersionForDeal(alice, prepared.dealId, 1);
    assert.equal(v1?.version.versionNumber, 1);
    assert.equal(v1?.version.body, BODY);
    assert.equal(await getContractVersionForDeal(alice, prepared.dealId, 4), null);
  });

  it("refuses a version that was not sent back for changes", async () => {
    const sent = await sentContract(alice, "Merely sent");
    assert.deepEqual(await createContractRevision(alice, sent.versionId, REVISED_AT), {
      ok: false,
      reason: "not-revisable",
    });

    const signed = await sentContract(alice, "Already signed");
    assert.ok((await signSharedContract(signed.token, SIGNER, ASKED_AT)).ok);
    // Signed is terminal: ordinary revision can never supersede an agreement already made.
    assert.deepEqual(await createContractRevision(alice, signed.versionId, REVISED_AT), {
      ok: false,
      reason: "not-revisable",
    });

    assert.equal((await listContractVersions(alice, signed.contractId)).length, 1);
  });

  it("refuses a second revision of the same version", async () => {
    const prepared = await awaitingRevision(alice, "Revised once");
    assert.ok((await createContractRevision(alice, prepared.versionId, REVISED_AT)).ok);

    assert.deepEqual(await createContractRevision(alice, prepared.versionId, REVISED_AT), {
      ok: false,
      reason: "not-current",
    });
    assert.equal((await listContractVersions(alice, prepared.contractId)).length, 2);
  });

  it("refuses a version that is no longer the current one", async () => {
    const prepared = await awaitingRevision(alice, "Superseded source");
    const second = await createContractRevision(alice, prepared.versionId, REVISED_AT);
    assert.ok(second.ok);

    assert.deepEqual(await createContractRevision(alice, prepared.versionId, REVISED_AT), {
      ok: false,
      reason: "not-current",
    });
  });

  it("refuses another workspace's contract", async () => {
    const prepared = await awaitingRevision(alice, "Not Bob's");

    assert.deepEqual(await createContractRevision(bob, prepared.versionId, REVISED_AT), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await listContractVersions(alice, prepared.contractId)).length, 1);
    assert.deepEqual(await listContractVersions(bob, prepared.contractId), []);
  });
});

describe("the client's link after a revision", () => {
  it("still shows the version it was minted for, and never the new draft", async () => {
    const prepared = await awaitingRevision(alice, "Old link");
    const revision = await createContractRevision(alice, prepared.versionId, REVISED_AT);
    assert.ok(revision.ok);
    assert.deepEqual(
      await updateContractDraft(alice, revision.version.id, {
        title: "Draft nobody may see",
        body: "Secret new terms.",
      }),
      { ok: true },
    );

    const view = await getSharedContract(prepared.token);
    assert.ok(view);
    assert.equal(view.versionNumber, 1);
    assert.equal(view.title, "Old link agreement");
    assert.equal(view.body, BODY);
    assert.equal(view.superseded, true);

    const serialized = JSON.stringify(view);
    assert.ok(!serialized.includes("Secret new terms."));
    assert.ok(!serialized.includes("Draft nobody may see"));
  });

  it("can no longer be signed or sent back again", async () => {
    const prepared = await awaitingRevision(alice, "No longer actionable");
    assert.ok((await createContractRevision(alice, prepared.versionId, REVISED_AT)).ok);

    const view = await getSharedContract(prepared.token);
    assert.equal(view?.signable, false);
    assert.equal(view?.canRequestChanges, false);

    assert.deepEqual(await signSharedContract(prepared.token, SIGNER, REVISED_AT), {
      ok: false,
      reason: "not-signable",
    });
    assert.deepEqual(await requestContractChanges(prepared.token, "More.", REVISED_AT), {
      ok: false,
      reason: "not-actionable",
    });

    // Nothing landed on either version, and the deal is untouched.
    assert.equal(await getContractSignature(alice, prepared.versionId), null);
    assert.equal((await listContractChangeRequests(alice, prepared.versionId)).length, 1);
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });

  it("is not revoked merely because a newer version exists", async () => {
    const prepared = await awaitingRevision(alice, "Still active");
    assert.ok((await createContractRevision(alice, prepared.versionId, REVISED_AT)).ok);

    const links = await listContractShares(alice, prepared.versionId);
    assert.equal(links.length, 1);
    assert.equal(links[0]?.revokedAt, null);
    assert.ok(await getSharedContract(prepared.token));
  });

  it("keeps each workspace's history to itself", async () => {
    const aliceContract = await awaitingRevision(alice, "Alice");
    const bobContract = await awaitingRevision(bob, "Bob");

    assert.ok((await createContractRevision(alice, aliceContract.versionId, REVISED_AT)).ok);

    // Bob's contract is untouched, and neither workspace reads the other's requests.
    assert.equal((await listContractVersions(bob, bobContract.contractId)).length, 1);
    assert.deepEqual(await listContractChangeRequests(bob, aliceContract.versionId), []);
    assert.deepEqual(await listContractChangeRequests(alice, bobContract.versionId), []);
    assert.equal(await getContractVersionForDeal(bob, aliceContract.dealId, 1), null);
  });
});
