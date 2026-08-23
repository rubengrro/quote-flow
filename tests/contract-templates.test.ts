/**
 * A contract template is a reusable starting point for drafting an agreement, not a parent.
 *
 * PRODUCT.md §5 asks contract templates to reduce repetitive work "without becoming a
 * general-purpose legal document builder", and §11 keeps a sent or signed version untouchable.
 * These tests pin that, and what surrounds it:
 *
 *   - the catalog is workspace-scoped for every read and every write;
 *   - applying a template copies its title and body into a draft, which then owns them;
 *   - editing or deleting the template afterwards changes no contract;
 *   - the accepted quote version a contract formalizes is never touched by a template;
 *   - applying is initialization: a draft with a written agreement refuses, so nothing is
 *     silently replaced and a second application cannot happen;
 *   - a sent or signed version refuses, through the guard that already governs every edit;
 *   - drafting a contract by hand still works.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { createClient } from "../lib/data/clients.ts";
import {
  createContractTemplate,
  deleteContractTemplate,
  getContractTemplate,
  listContractTemplates,
  parseContractTemplateInput,
  updateContractTemplate,
} from "../lib/data/contract-templates.ts";
import {
  applyContractTemplate,
  createContractForDeal,
  getContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { shareContractVersion, signSharedContract } from "../lib/data/contract-shares.ts";
import { createDeal } from "../lib/data/deals.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { contractVersions, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = {
  name: "Build",
  description: null,
  unit: null,
  quantityThousandths: 2000,
  unitPriceMinor: 45000,
};

const QUOTE_SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const ACCEPTED_AT = new Date("2026-08-25T10:00:00.000Z");
const SENT_AT = new Date("2026-08-26T09:00:00.000Z");
const SIGNED_AT = new Date("2026-08-27T09:00:00.000Z");

const TEMPLATE_BODY = "1. Scope of work.\n2. Payment terms.\n3. Termination.";

const TEMPLATE = {
  name: "Standard services agreement",
  content: { title: "Services agreement", body: TEMPLATE_BODY },
} as const;

const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

let alice: string;
let bob: string;

/**
 * A deal whose quote the client accepted, with a fresh draft contract — version 1, body still
 * empty, which is exactly the state a template is meant to initialize.
 */
async function draftContract(workspaceId: string, name: string) {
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

  return {
    dealId: deal.deal.id,
    quoteVersionId: quote.version.id,
    versionId: contract.version.id,
    seededTitle: contract.version.title,
  };
}

function templateForm(fields: Record<string, string>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) formData.append(name, value);
  return formData;
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the contract template catalog", () => {
  it("creates, lists, edits, and deletes a template", async () => {
    const created = await createContractTemplate(alice, TEMPLATE);
    assert.equal(created.workspaceId, alice);
    assert.equal(created.title, "Services agreement");
    assert.equal(created.body, TEMPLATE_BODY);

    assert.ok((await listContractTemplates(alice)).some((row) => row.id === created.id));

    assert.deepEqual(
      await updateContractTemplate(alice, created.id, {
        name: "Renamed",
        content: { title: "Renamed agreement", body: "Different terms." },
      }),
      { ok: true },
    );
    const edited = await getContractTemplate(alice, created.id);
    assert.equal(edited?.name, "Renamed");
    assert.equal(edited?.body, "Different terms.");

    assert.deepEqual(await deleteContractTemplate(alice, created.id), { ok: true });
    assert.equal(await getContractTemplate(alice, created.id), null);
  });

  it("parses a submission, and refuses a bad one", () => {
    const parsed = parseContractTemplateInput(
      templateForm({ name: "Standard", title: "Services agreement", body: TEMPLATE_BODY }),
    );
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value, {
      name: "Standard",
      content: { title: "Services agreement", body: TEMPLATE_BODY },
    });

    // A template may be saved while its body is still being written.
    const empty = parseContractTemplateInput(
      templateForm({ name: "Started", title: "Services agreement", body: "" }),
    );
    assert.ok(empty.ok);
    assert.equal(empty.value.content.body, "");

    const noName = parseContractTemplateInput(
      templateForm({ title: "Services agreement", body: TEMPLATE_BODY }),
    );
    assert.ok(!noName.ok);
    assert.ok(noName.fieldErrors.name);

    const noTitle = parseContractTemplateInput(
      templateForm({ name: "Standard", body: TEMPLATE_BODY }),
    );
    assert.ok(!noTitle.ok);
    assert.ok(noTitle.fieldErrors.title);
  });

  it("keeps each workspace's templates to itself", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);

    assert.equal(await getContractTemplate(bob, template.id), null);
    assert.deepEqual(await listContractTemplates(bob), []);
    assert.deepEqual(
      await updateContractTemplate(bob, template.id, {
        name: "Stolen",
        content: { title: "Stolen", body: "Mine now." },
      }),
      { ok: false, reason: "unknown-template" },
    );
    assert.deepEqual(await deleteContractTemplate(bob, template.id), {
      ok: false,
      reason: "unknown-template",
    });
    assert.equal((await getContractTemplate(alice, template.id))?.name, TEMPLATE.name);
  });
});

describe("applying a contract template", () => {
  it("copies the title and body into an unwritten draft", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);
    const contract = await draftContract(alice, "Initialized");

    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, template.id), {
      ok: true,
    });

    const detail = await getContractForDeal(alice, contract.dealId);
    assert.equal(detail?.version.title, "Services agreement");
    assert.equal(detail?.version.body, TEMPLATE_BODY);
    // Still version 1, still a draft, still unsent.
    assert.equal(detail?.version.versionNumber, 1);
    assert.equal(detail?.version.status, "draft");
    assert.equal(detail?.version.sentAt, null);
  });

  it("does not touch the accepted quote it formalizes", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);
    const contract = await draftContract(alice, "Quote untouched");
    const quoteBefore = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, contract.quoteVersionId))
    ).at(0);

    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, template.id), {
      ok: true,
    });

    const quoteAfter = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, contract.quoteVersionId))
    ).at(0);
    assert.deepEqual(quoteAfter, quoteBefore);

    const detail = await getContractForDeal(alice, contract.dealId);
    // The anchor is exactly the version the contract process was created with.
    assert.equal(detail?.version.quoteVersionId, contract.quoteVersionId);
    assert.equal(detail?.quote.versionNumber, 1);
    assert.equal(detail?.quote.totals.totalMinor, 90000);
  });

  it("leaves the contract alone when the template is edited afterwards", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);
    const contract = await draftContract(alice, "Edited later");
    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, template.id), {
      ok: true,
    });

    assert.deepEqual(
      await updateContractTemplate(alice, template.id, {
        name: "Rewritten",
        content: { title: "Completely different", body: "Nothing like the original." },
      }),
      { ok: true },
    );

    const detail = await getContractForDeal(alice, contract.dealId);
    assert.equal(detail?.version.title, "Services agreement");
    assert.equal(detail?.version.body, TEMPLATE_BODY);
  });

  it("leaves the contract alone when the template is deleted, before and after sending", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);
    const draft = await draftContract(alice, "Still a draft");
    const sent = await draftContract(alice, "Already sent");

    assert.deepEqual(await applyContractTemplate(alice, draft.versionId, template.id), {
      ok: true,
    });
    assert.deepEqual(await applyContractTemplate(alice, sent.versionId, template.id), {
      ok: true,
    });
    assert.ok((await sendContractVersion(alice, sent.versionId, SENT_AT)).ok);

    assert.deepEqual(await deleteContractTemplate(alice, template.id), { ok: true });

    assert.equal((await getContractForDeal(alice, draft.dealId))?.version.body, TEMPLATE_BODY);
    const sentDetail = await getContractForDeal(alice, sent.dealId);
    assert.equal(sentDetail?.version.body, TEMPLATE_BODY);
    assert.equal(sentDetail?.version.status, "sent");
  });

  it("leaves the copy freely editable", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);
    const contract = await draftContract(alice, "Then edited");
    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, template.id), {
      ok: true,
    });

    assert.deepEqual(
      await updateContractDraft(alice, contract.versionId, {
        title: "Services agreement (amended)",
        body: `${TEMPLATE_BODY}\n4. Extra clause.`,
      }),
      { ok: true },
    );

    const detail = await getContractForDeal(alice, contract.dealId);
    assert.equal(detail?.version.title, "Services agreement (amended)");
    assert.ok(detail?.version.body.includes("4. Extra clause."));
    // And the template is unchanged by the edit.
    assert.equal((await getContractTemplate(alice, template.id))?.body, TEMPLATE_BODY);
  });
});

describe("when a template may not be applied", () => {
  it("refuses a draft whose agreement has already been written", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);
    const contract = await draftContract(alice, "Already written");

    assert.deepEqual(
      await updateContractDraft(alice, contract.versionId, {
        title: "My own agreement",
        body: "Terms I wrote myself.",
      }),
      { ok: true },
    );

    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, template.id), {
      ok: false,
      reason: "not-initializable",
    });

    const detail = await getContractForDeal(alice, contract.dealId);
    assert.equal(detail?.version.title, "My own agreement");
    assert.equal(detail?.version.body, "Terms I wrote myself.");
  });

  it("refuses a second application, so nothing is silently replaced", async () => {
    const first = await createContractTemplate(alice, TEMPLATE);
    const second = await createContractTemplate(alice, {
      name: "Other",
      content: { title: "Other agreement", body: "Entirely other terms." },
    });
    const contract = await draftContract(alice, "Applied once");

    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, first.id), {
      ok: true,
    });
    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, first.id), {
      ok: false,
      reason: "not-initializable",
    });
    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, second.id), {
      ok: false,
      reason: "not-initializable",
    });

    const detail = await getContractForDeal(alice, contract.dealId);
    assert.equal(detail?.version.body, TEMPLATE_BODY);
  });

  it("refuses a sent version, and a signed one", async () => {
    const template = await createContractTemplate(alice, TEMPLATE);

    const sent = await draftContract(alice, "Sent");
    assert.deepEqual(
      await updateContractDraft(alice, sent.versionId, {
        title: "Sent agreement",
        body: "Sent terms.",
      }),
      { ok: true },
    );
    assert.ok((await sendContractVersion(alice, sent.versionId, SENT_AT)).ok);

    assert.deepEqual(await applyContractTemplate(alice, sent.versionId, template.id), {
      ok: false,
      reason: "not-editable",
    });

    const share = await shareContractVersion(alice, sent.versionId);
    assert.ok(share.ok);
    assert.ok((await signSharedContract(share.share.token, SIGNER, SIGNED_AT)).ok);

    assert.deepEqual(await applyContractTemplate(alice, sent.versionId, template.id), {
      ok: false,
      reason: "not-editable",
    });

    const stored = (
      await db.select().from(contractVersions).where(eq(contractVersions.id, sent.versionId))
    ).at(0);
    assert.equal(stored?.title, "Sent agreement");
    assert.equal(stored?.body, "Sent terms.");
    assert.equal(stored?.status, "signed");
  });

  it("refuses a template from another workspace", async () => {
    const template = await createContractTemplate(bob, TEMPLATE);
    const contract = await draftContract(alice, "Not Alice's template");

    assert.deepEqual(await applyContractTemplate(alice, contract.versionId, template.id), {
      ok: false,
      reason: "unknown-template",
    });
    assert.equal((await getContractForDeal(alice, contract.dealId))?.version.body, "");
  });

  it("refuses a contract version in another workspace", async () => {
    const template = await createContractTemplate(bob, TEMPLATE);
    const contract = await draftContract(alice, "Alice's contract");

    assert.deepEqual(await applyContractTemplate(bob, contract.versionId, template.id), {
      ok: false,
      reason: "unknown-version",
    });
    assert.equal((await getContractForDeal(alice, contract.dealId))?.version.body, "");
  });
});

describe("drafting a contract without a template", () => {
  it("still works exactly as before", async () => {
    const contract = await draftContract(alice, "By hand");

    assert.deepEqual(
      await updateContractDraft(alice, contract.versionId, {
        title: "Hand-written agreement",
        body: "Terms written from scratch.",
      }),
      { ok: true },
    );
    assert.ok((await sendContractVersion(alice, contract.versionId, SENT_AT)).ok);

    const detail = await getContractForDeal(alice, contract.dealId);
    assert.equal(detail?.version.title, "Hand-written agreement");
    assert.equal(detail?.version.status, "sent");
    assert.equal(detail?.version.quoteVersionId, contract.quoteVersionId);
  });
});
