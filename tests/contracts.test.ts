/**
 * A contract does not stand on its own: PRODUCT.md §11 makes it something that follows an
 * accepted quote, on a deal that requires one, inside one workspace.
 *
 * These tests pin what must hold at that boundary:
 *
 *   - all three eligibility facts are read from the database, and each one alone can refuse;
 *   - a deal has one contract process, and it starts with draft version 1;
 *   - the version names the exact quote version the client accepted, and keeps naming it;
 *   - accepting a quote is not undone or re-opened by anything the contract does;
 *   - a draft is editable, and editing it touches nothing but its own title and body;
 *   - a submitted id from another workspace reaches nothing.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import {
  createContractForDeal,
  getContractForDeal,
  parseContractDraftInput,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import {
  addQuoteItem,
  createQuoteForDeal,
  getQuoteForDeal,
  sendQuoteVersion,
} from "../lib/data/quotes.ts";
import { contractVersions, deals, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = { name: "Build", description: null, unit: null, quantityThousandths: 2000, unitPriceMinor: 45000 };
const SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const DECIDED_AT = new Date("2026-08-25T10:00:00.000Z");

let alice: string;
let bob: string;

type Prepared = { dealId: string; quoteVersionId: string; token: string };

/**
 * A deal with a sent, shared quote. `contractRequired` and whether the client has decided are the
 * two things each test varies.
 */
async function preparedDeal(
  workspaceId: string,
  name: string,
  contractRequired: boolean,
): Promise<Prepared> {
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
    contractRequired,
  });
  assert.ok(deal.ok);

  const created = await createQuoteForDeal(workspaceId, deal.deal.id);
  assert.ok(created.ok);
  assert.deepEqual(await addQuoteItem(workspaceId, created.version.id, ITEM), { ok: true });
  assert.ok((await sendQuoteVersion(workspaceId, created.version.id, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, created.version.id);
  assert.ok(share.ok);

  return { dealId: deal.deal.id, quoteVersionId: created.version.id, token: share.share.token };
}

/** The same, with the client's acceptance already recorded — the eligible starting point. */
async function acceptedDeal(workspaceId: string, name: string): Promise<Prepared> {
  const prepared = await preparedDeal(workspaceId, name, true);
  assert.ok((await decideSharedQuote(prepared.token, "accepted", null, DECIDED_AT)).ok);
  return prepared;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("creating a contract", () => {
  it("starts one contract with draft version 1 for an eligible deal", async () => {
    const prepared = await acceptedDeal(alice, "Eligible");

    const created = await createContractForDeal(alice, prepared.dealId);
    assert.ok(created.ok);
    assert.equal(created.contract.dealId, prepared.dealId);
    assert.equal(created.contract.workspaceId, alice);
    assert.equal(created.version.versionNumber, 1);
    assert.equal(created.version.status, "draft");
    assert.equal(created.version.contractId, created.contract.id);
    assert.equal(created.version.workspaceId, alice);

    // The stored contract reads back the same way, and starts from what the client agreed to.
    const detail = await getContractForDeal(alice, prepared.dealId);
    assert.ok(detail);
    assert.equal(detail.version.id, created.version.id);
    assert.equal(detail.version.body, "");
    assert.equal(detail.quote.versionNumber, 1);
    assert.equal(detail.version.title, detail.quote.title);
    assert.equal(detail.quote.totals.totalMinor, 90000);
  });

  it("names the exact accepted quote version, and keeps naming it", async () => {
    const prepared = await acceptedDeal(alice, "Exact version");

    const created = await createContractForDeal(alice, prepared.dealId);
    assert.ok(created.ok);
    assert.equal(created.version.quoteVersionId, prepared.quoteVersionId);

    // Editing the draft does not move the association.
    assert.deepEqual(
      await updateContractDraft(alice, created.version.id, { title: "Renamed", body: "Terms." }),
      { ok: true },
    );
    const stored = (
      await db.select().from(contractVersions).where(eq(contractVersions.id, created.version.id))
    ).at(0);
    assert.equal(stored?.quoteVersionId, prepared.quoteVersionId);
  });

  it("leaves the accepted quote exactly as the client accepted it", async () => {
    const prepared = await acceptedDeal(alice, "Quote untouched");
    const before = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, prepared.quoteVersionId))
    ).at(0);

    const created = await createContractForDeal(alice, prepared.dealId);
    assert.ok(created.ok);
    assert.deepEqual(
      await updateContractDraft(alice, created.version.id, { title: "T", body: "B" }),
      { ok: true },
    );

    const after = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, prepared.quoteVersionId))
    ).at(0);
    // Still accepted, still immutable: no column of the version the client decided on moved.
    assert.deepEqual(after, before);
    assert.equal(after?.status, "accepted");

    // And the quote is not editable again just because a contract exists.
    const quote = await getQuoteForDeal(alice, prepared.dealId);
    assert.equal(quote?.version.status, "accepted");
  });

  it("keeps the deal open — winning it is the contract flow's job, which does not exist yet", async () => {
    const prepared = await acceptedDeal(alice, "Deal still open");
    assert.ok((await createContractForDeal(alice, prepared.dealId)).ok);

    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });
});

describe("when a contract may not be created", () => {
  it("refuses a deal that does not require a contract", async () => {
    const prepared = await preparedDeal(alice, "No contract needed", false);
    assert.ok((await decideSharedQuote(prepared.token, "accepted", null, DECIDED_AT)).ok);

    assert.deepEqual(await createContractForDeal(alice, prepared.dealId), {
      ok: false,
      reason: "contract-not-required",
    });
    assert.equal(await getContractForDeal(alice, prepared.dealId), null);
  });

  it("refuses a quote the client has not accepted", async () => {
    const sent = await preparedDeal(alice, "Sent only", true);
    assert.deepEqual(await createContractForDeal(alice, sent.dealId), {
      ok: false,
      reason: "quote-not-accepted",
    });

    const rejected = await preparedDeal(alice, "Rejected", true);
    assert.ok((await decideSharedQuote(rejected.token, "rejected", "No.", DECIDED_AT)).ok);
    assert.deepEqual(await createContractForDeal(alice, rejected.dealId), {
      ok: false,
      reason: "quote-not-accepted",
    });

    const changes = await preparedDeal(alice, "Changes requested", true);
    assert.ok(
      (await decideSharedQuote(changes.token, "changes_requested", "Cheaper.", DECIDED_AT)).ok,
    );
    assert.deepEqual(await createContractForDeal(alice, changes.dealId), {
      ok: false,
      reason: "quote-not-accepted",
    });
  });

  it("refuses a deal that has no quote at all", async () => {
    const client = await createClient(alice, { name: "No quote", company: null, contactEmail: null });
    const deal = await createDeal(alice, {
      clientId: client.id,
      title: "Nothing quoted",
      description: null,
      currency: "EUR",
      contractRequired: true,
    });
    assert.ok(deal.ok);

    assert.deepEqual(await createContractForDeal(alice, deal.deal.id), {
      ok: false,
      reason: "quote-not-accepted",
    });
  });

  it("refuses a deal that is no longer open", async () => {
    // A won deal: acceptance closed it because no contract was required. Its contract
    // requirement being false is checked first, so the deal is flipped to requiring one to
    // isolate the "not open" refusal.
    const prepared = await preparedDeal(alice, "Already won", false);
    assert.ok((await decideSharedQuote(prepared.token, "accepted", null, DECIDED_AT)).ok);
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "won");

    db.update(deals).set({ contractRequired: true }).where(eq(deals.id, prepared.dealId)).run();

    assert.deepEqual(await createContractForDeal(alice, prepared.dealId), {
      ok: false,
      reason: "deal-not-open",
    });
    assert.equal(await getContractForDeal(alice, prepared.dealId), null);
  });

  it("refuses a second contract process for the same deal", async () => {
    const prepared = await acceptedDeal(alice, "Only one");
    assert.ok((await createContractForDeal(alice, prepared.dealId)).ok);

    assert.deepEqual(await createContractForDeal(alice, prepared.dealId), {
      ok: false,
      reason: "already-exists",
    });

    const versions = await db
      .select()
      .from(contractVersions)
      .where(eq(contractVersions.workspaceId, alice));
    assert.equal(
      versions.filter((row) => row.quoteVersionId === prepared.quoteVersionId).length,
      1,
    );
  });
});

describe("editing the draft", () => {
  it("saves the title and body, and nothing else", async () => {
    const prepared = await acceptedDeal(alice, "Editable");
    const created = await createContractForDeal(alice, prepared.dealId);
    assert.ok(created.ok);

    assert.deepEqual(
      await updateContractDraft(alice, created.version.id, {
        title: "Services agreement",
        body: "1. Scope.\n2. Payment.",
      }),
      { ok: true },
    );

    const detail = await getContractForDeal(alice, prepared.dealId);
    assert.equal(detail?.version.title, "Services agreement");
    assert.equal(detail?.version.body, "1. Scope.\n2. Payment.");
    assert.equal(detail?.version.status, "draft");
    assert.equal(detail?.version.versionNumber, 1);
  });

  it("refuses a version id that is not this workspace's", async () => {
    const prepared = await acceptedDeal(alice, "Not yours");
    const created = await createContractForDeal(alice, prepared.dealId);
    assert.ok(created.ok);

    assert.deepEqual(await updateContractDraft(bob, created.version.id, { title: "x", body: "y" }), {
      ok: false,
      reason: "unknown-version",
    });

    // And nothing was written.
    const detail = await getContractForDeal(alice, prepared.dealId);
    assert.equal(detail?.version.title, created.version.title);
  });

  it("requires a title and bounds the body", () => {
    const form = new FormData();
    form.append("body", "Terms.");
    const missingTitle = parseContractDraftInput(form);
    assert.ok(!missingTitle.ok);
    assert.ok(missingTitle.fieldErrors.title);

    const long = new FormData();
    long.append("title", "Fine");
    long.append("body", "x".repeat(40_001));
    const tooLong = parseContractDraftInput(long);
    assert.ok(!tooLong.ok);
    assert.ok(tooLong.fieldErrors.body);

    // An empty body is a legitimate draft in progress.
    const draft = new FormData();
    draft.append("title", "Agreement");
    draft.append("body", "");
    const parsed = parseContractDraftInput(draft);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, { title: "Agreement", body: "" });
  });
});

describe("workspace isolation", () => {
  it("does not create a contract for another workspace's deal", async () => {
    const prepared = await acceptedDeal(alice, "Alice's deal");

    // Bob submits Alice's deal id. It is not found — never "forbidden", which would confirm it.
    assert.deepEqual(await createContractForDeal(bob, prepared.dealId), {
      ok: false,
      reason: "unknown-deal",
    });
    assert.equal(await getContractForDeal(bob, prepared.dealId), null);
    assert.equal(await getContractForDeal(alice, prepared.dealId), null);
  });

  it("does not read another workspace's contract", async () => {
    const prepared = await acceptedDeal(alice, "Alice's contract");
    assert.ok((await createContractForDeal(alice, prepared.dealId)).ok);

    assert.equal(await getContractForDeal(bob, prepared.dealId), null);
    assert.ok(await getContractForDeal(alice, prepared.dealId));
  });

  it("keeps each workspace's contract on its own accepted quote", async () => {
    const [aliceDeal, bobDeal] = await Promise.all([
      acceptedDeal(alice, "Alice parallel"),
      acceptedDeal(bob, "Bob parallel"),
    ]);

    const [aliceContract, bobContract] = await Promise.all([
      createContractForDeal(alice, aliceDeal.dealId),
      createContractForDeal(bob, bobDeal.dealId),
    ]);
    assert.ok(aliceContract.ok);
    assert.ok(bobContract.ok);

    assert.equal(aliceContract.version.quoteVersionId, aliceDeal.quoteVersionId);
    assert.equal(bobContract.version.quoteVersionId, bobDeal.quoteVersionId);
    assert.notEqual(aliceContract.contract.workspaceId, bobContract.contract.workspaceId);
  });
});
