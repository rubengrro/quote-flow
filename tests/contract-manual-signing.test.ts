/**
 * The manual signing path: the client takes the contract away, signs it however they normally do,
 * and sends it back — and none of that finishes anything until the freelancer says so.
 *
 * These tests pin what must hold across that boundary:
 *
 *   - an upload is authorized by the share and nothing else, and lands on the exact current
 *     version that share opens;
 *   - what may be uploaded is a small allowlist, checked against the file's own bytes, and capped;
 *   - returning a document changes no status and wins no deal — PRODUCT.md §11 requires the
 *     freelancer's own confirmation, and only that completes the contract and the deal;
 *   - a contract already signed in the product takes no submission and no second completion;
 *   - the file is reachable only inside the workspace that owns it, never by its stored key;
 *   - the contract's content and its accepted quote are untouched throughout;
 *   - a `changes_requested` version may still be signed, until a newer version exists.
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";

import { MAX_UPLOAD_BYTES } from "../lib/contract-documents.ts";
import { createClient } from "../lib/data/clients.ts";
import {
  getSharedContract,
  readUploadedDocument,
  requestContractChanges,
  revokeContractShare,
  shareContractVersion,
  signSharedContract,
  submitSignedDocument,
} from "../lib/data/contract-shares.ts";
import {
  confirmContractSubmission,
  createContractForDeal,
  createContractRevision,
  getContractForDeal,
  listContractSubmissions,
  readSubmissionFile,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal, getDeal } from "../lib/data/deals.ts";
import { decideSharedQuote, shareQuoteVersion } from "../lib/data/quote-shares.ts";
import { addQuoteItem, createQuoteForDeal, sendQuoteVersion } from "../lib/data/quotes.ts";
import { contractVersions, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

const ITEM = { name: "Build", description: null, unit: null, quantityThousandths: 2000, unitPriceMinor: 45000 };
const QUOTE_SENT_AT = new Date("2026-08-22T10:00:00.000Z");
const ACCEPTED_AT = new Date("2026-08-25T10:00:00.000Z");
const SENT_AT = new Date("2026-08-26T09:00:00.000Z");
const RETURNED_AT = new Date("2026-08-28T15:00:00.000Z");
const CONFIRMED_AT = new Date("2026-08-29T09:30:00.000Z");

const BODY = "1. Scope of work.\n2. Payment terms.";
const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

/** A minimal file of each allowlisted type: the real leading bytes, then anything. */
function pdfBytes(size = 512): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  return bytes;
}

function pngBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

const UPLOAD = {
  fileName: "signed-contract.pdf",
  contentType: "application/pdf",
  bytes: pdfBytes(),
} as const;

function uploadForm(file: File): FormData {
  const formData = new FormData();
  formData.append("document", file);
  return formData;
}

let alice: string;
let bob: string;

/** A sent contract with an active link — the state a client meets before signing. */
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

/** The same, with a signed copy already returned and awaiting review. */
async function returnedDocument(workspaceId: string, name: string) {
  const prepared = await sentContract(workspaceId, name);
  const submitted = await submitSignedDocument(prepared.token, UPLOAD, RETURNED_AT);
  assert.ok(submitted.ok);

  const submissions = await listContractSubmissions(workspaceId, prepared.versionId);
  assert.equal(submissions.length, 1);
  const submissionId = submissions[0]?.id;
  assert.ok(submissionId);

  return { ...prepared, submissionId };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("returning a signed contract", () => {
  it("records the submission against the exact version and share", async () => {
    const prepared = await sentContract(alice, "Returnable");

    const result = await submitSignedDocument(prepared.token, UPLOAD, RETURNED_AT);
    assert.ok(result.ok);
    assert.deepEqual(result.submission, {
      fileName: "signed-contract.pdf",
      submittedAt: RETURNED_AT,
      confirmed: false,
    });

    const submissions = await listContractSubmissions(alice, prepared.versionId);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0]?.fileName, "signed-contract.pdf");
    assert.equal(submissions[0]?.contentType, "application/pdf");
    assert.equal(submissions[0]?.byteSize, UPLOAD.bytes.byteLength);
    assert.equal(submissions[0]?.confirmedAt, null);
  });

  it("completes nothing on its own", async () => {
    const prepared = await returnedDocument(alice, "Not yet done");

    // PRODUCT.md §11: a returned document is not a signed contract until the freelancer says so.
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "sent");
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });

  it("refuses a revoked, unknown, or superseded link", async () => {
    const revoked = await sentContract(alice, "Revoked");
    assert.deepEqual(await revokeContractShare(alice, revoked.shareId), { ok: true });
    assert.deepEqual(await submitSignedDocument(revoked.token, UPLOAD, RETURNED_AT), {
      ok: false,
      reason: "not-found",
    });

    for (const token of ["", "short", "a".repeat(64)]) {
      assert.deepEqual(await submitSignedDocument(token, UPLOAD, RETURNED_AT), {
        ok: false,
        reason: "not-found",
      });
    }

    // A link to a version the freelancer has since revised keeps showing that version, but a
    // signed copy of it can no longer be returned.
    const superseded = await sentContract(alice, "Superseded");
    assert.ok((await requestContractChanges(superseded.token, "Change it.", RETURNED_AT)).ok);
    assert.ok((await createContractRevision(alice, superseded.versionId, RETURNED_AT)).ok);
    assert.deepEqual(await submitSignedDocument(superseded.token, UPLOAD, RETURNED_AT), {
      ok: false,
      reason: "not-uploadable",
    });

    assert.deepEqual(await listContractSubmissions(alice, revoked.versionId), []);
    assert.deepEqual(await listContractSubmissions(alice, superseded.versionId), []);
  });

  it("refuses a contract already signed in the product", async () => {
    const prepared = await sentContract(alice, "Already signed");
    assert.ok((await signSharedContract(prepared.token, SIGNER, RETURNED_AT)).ok);

    assert.deepEqual(await submitSignedDocument(prepared.token, UPLOAD, RETURNED_AT), {
      ok: false,
      reason: "not-uploadable",
    });
    assert.deepEqual(await listContractSubmissions(alice, prepared.versionId), []);
  });
});

describe("what may be uploaded", () => {
  it("accepts the allowlisted types", async () => {
    const pdf = await readUploadedDocument(
      uploadForm(new File([pdfBytes()], "contract.pdf", { type: "application/pdf" })),
    );
    assert.ok(pdf.ok);
    assert.equal(pdf.value.contentType, "application/pdf");
    assert.equal(pdf.value.fileName, "contract.pdf");

    const png = await readUploadedDocument(
      uploadForm(new File([pngBytes()], "scan.png", { type: "image/png" })),
    );
    assert.ok(png.ok);
    assert.equal(png.value.contentType, "image/png");
  });

  it("refuses a missing or empty file", async () => {
    const nothing = await readUploadedDocument(new FormData());
    assert.ok(!nothing.ok);
    assert.ok(nothing.fieldErrors.document);

    const empty = await readUploadedDocument(
      uploadForm(new File([], "contract.pdf", { type: "application/pdf" })),
    );
    assert.ok(!empty.ok);
    assert.ok(empty.fieldErrors.document);
  });

  it("refuses a type that is not on the allowlist", async () => {
    for (const [name, type] of [
      ["contract.html", "text/html"],
      ["contract.svg", "image/svg+xml"],
      ["contract.zip", "application/zip"],
      ["contract.exe", "application/x-msdownload"],
    ] as const) {
      const parsed = await readUploadedDocument(
        uploadForm(new File([pdfBytes()], name, { type })),
      );
      assert.ok(!parsed.ok);
      assert.ok(parsed.fieldErrors.document);
    }
  });

  it("refuses a file whose bytes do not match the type it claims", async () => {
    // A renamed script announcing itself as a PDF gets no further than this.
    const parsed = await readUploadedDocument(
      uploadForm(
        new File(["<script>alert(1)</script>"], "contract.pdf", { type: "application/pdf" }),
      ),
    );
    assert.ok(!parsed.ok);
    assert.ok(parsed.fieldErrors.document);
  });

  it("refuses a file over the size limit", async () => {
    const tooBig = new File([pdfBytes(MAX_UPLOAD_BYTES + 1)], "huge.pdf", {
      type: "application/pdf",
    });
    const parsed = await readUploadedDocument(uploadForm(tooBig));
    assert.ok(!parsed.ok);
    assert.ok(parsed.fieldErrors.document);

    // And one just inside it is fine.
    const justFits = await readUploadedDocument(
      uploadForm(new File([pdfBytes(MAX_UPLOAD_BYTES)], "big.pdf", { type: "application/pdf" })),
    );
    assert.ok(justFits.ok);
  });

  it("keeps a client filename as a label and never as a path", async () => {
    const parsed = await readUploadedDocument(
      uploadForm(
        new File([pdfBytes()], "../../../.env", { type: "application/pdf" }),
      ),
    );
    assert.ok(parsed.ok);
    assert.equal(parsed.value.fileName, "../../../.env");

    // Stored, it names nothing: the key the file lives under is generated, and reading it back
    // goes through the row rather than the label.
    const prepared = await sentContract(alice, "Traversal");
    assert.ok((await submitSignedDocument(prepared.token, parsed.value, RETURNED_AT)).ok);

    const submissions = await listContractSubmissions(alice, prepared.versionId);
    const submissionId = submissions[0]?.id;
    assert.ok(submissionId);
    const file = await readSubmissionFile(alice, submissionId);
    assert.deepEqual(file?.bytes, parsed.value.bytes);
  });
});

describe("the freelancer's confirmation", () => {
  it("completes the contract and wins the deal", async () => {
    const prepared = await returnedDocument(alice, "Confirmable");

    const result = await confirmContractSubmission(alice, prepared.submissionId, CONFIRMED_AT);
    assert.ok(result.ok);
    assert.deepEqual(result.submission.confirmedAt, CONFIRMED_AT);

    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "signed");
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "won");

    const submissions = await listContractSubmissions(alice, prepared.versionId);
    assert.deepEqual(submissions[0]?.confirmedAt, CONFIRMED_AT);
  });

  it("leaves the contract's content and its accepted quote exactly as they were", async () => {
    const prepared = await returnedDocument(alice, "Untouched");
    const versionBefore = (
      await db.select().from(contractVersions).where(eq(contractVersions.id, prepared.versionId))
    ).at(0);
    const quoteBefore = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, prepared.quoteVersionId))
    ).at(0);

    assert.ok((await confirmContractSubmission(alice, prepared.submissionId, CONFIRMED_AT)).ok);

    const versionAfter = (
      await db.select().from(contractVersions).where(eq(contractVersions.id, prepared.versionId))
    ).at(0);
    const quoteAfter = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, prepared.quoteVersionId))
    ).at(0);

    // Status is the only column confirmation writes to the version.
    assert.deepEqual(versionAfter, { ...versionBefore, status: "signed" });
    assert.deepEqual(quoteAfter, quoteBefore);
    assert.equal(quoteAfter?.status, "accepted");
    assert.equal(versionAfter?.quoteVersionId, prepared.quoteVersionId);
  });

  it("is idempotent for the same submission and refuses a second one", async () => {
    const prepared = await returnedDocument(alice, "Once only");
    assert.ok((await confirmContractSubmission(alice, prepared.submissionId, CONFIRMED_AT)).ok);

    // Confirming the same document again asks for something already true.
    const again = await confirmContractSubmission(
      alice,
      prepared.submissionId,
      new Date("2026-09-05T09:00:00.000Z"),
    );
    assert.ok(again.ok);
    assert.deepEqual(again.submission.confirmedAt, CONFIRMED_AT);

    // A different document cannot complete an already-completed contract.
    const submissions = await listContractSubmissions(alice, prepared.versionId);
    assert.equal(submissions.length, 1);
    assert.deepEqual(await submitSignedDocument(prepared.token, UPLOAD, CONFIRMED_AT), {
      ok: false,
      reason: "not-uploadable",
    });
  });

  it("refuses an unknown submission, and one from another workspace", async () => {
    const prepared = await returnedDocument(alice, "Not Bob's");

    assert.deepEqual(await confirmContractSubmission(bob, prepared.submissionId, CONFIRMED_AT), {
      ok: false,
      reason: "unknown-submission",
    });
    assert.deepEqual(
      await confirmContractSubmission(alice, "00000000-0000-0000-0000-000000000000", CONFIRMED_AT),
      { ok: false, reason: "unknown-submission" },
    );

    // Nothing moved in either workspace.
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "sent");
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });

  it("refuses to complete a contract already signed in the product", async () => {
    const prepared = await returnedDocument(alice, "Raced");
    // The client signs in the product while the returned document sits unreviewed.
    assert.ok((await signSharedContract(prepared.token, SIGNER, RETURNED_AT)).ok);

    assert.deepEqual(await confirmContractSubmission(alice, prepared.submissionId, CONFIRMED_AT), {
      ok: false,
      reason: "not-confirmable",
    });
    // Still signed once, by the in-product event.
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "signed");
    assert.equal((await listContractSubmissions(alice, prepared.versionId))[0]?.confirmedAt, null);
  });
});

describe("access to a returned document", () => {
  it("is workspace-scoped", async () => {
    const prepared = await returnedDocument(alice, "Alice's file");

    const mine = await readSubmissionFile(alice, prepared.submissionId);
    assert.ok(mine);
    assert.equal(mine.contentType, "application/pdf");
    assert.deepEqual(mine.bytes, UPLOAD.bytes);

    // Bob holds the id and still reaches nothing.
    assert.equal(await readSubmissionFile(bob, prepared.submissionId), null);
    assert.deepEqual(await listContractSubmissions(bob, prepared.versionId), []);
  });

  it("shows the client their own returned copy, without anything that locates it", async () => {
    const prepared = await returnedDocument(alice, "Client's view");

    const view = await getSharedContract(prepared.token);
    assert.ok(view);
    assert.deepEqual(view.submissions, [
      { fileName: "signed-contract.pdf", submittedAt: RETURNED_AT, confirmed: false },
    ]);

    const serialized = JSON.stringify(view);
    assert.ok(!serialized.includes(prepared.submissionId));
    assert.ok(!serialized.includes(prepared.versionId));
    assert.ok(!serialized.includes(alice));
    assert.ok(!serialized.includes("storageKey"));

    // And once confirmed, the client sees that too.
    assert.ok((await confirmContractSubmission(alice, prepared.submissionId, CONFIRMED_AT)).ok);
    const after = await getSharedContract(prepared.token);
    assert.equal(after?.submissions[0]?.confirmed, true);
    assert.equal(after?.status, "signed");
    assert.equal(after?.signable, false);
  });
});

describe("signing after asking for changes", () => {
  it("lets the client sign the version they asked to change", async () => {
    const prepared = await sentContract(alice, "Changed mind");
    assert.ok(
      (await requestContractChanges(prepared.token, "Could the term be shorter?", RETURNED_AT)).ok,
    );

    const view = await getSharedContract(prepared.token);
    assert.equal(view?.status, "changes_requested");
    assert.equal(view?.signable, true);

    assert.ok((await signSharedContract(prepared.token, SIGNER, CONFIRMED_AT)).ok);
    assert.equal((await getContractForDeal(alice, prepared.dealId))?.version.status, "signed");
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "won");
  });

  it("accepts a returned signed copy of it too", async () => {
    const prepared = await sentContract(alice, "Changed mind manually");
    assert.ok((await requestContractChanges(prepared.token, "Shorter term?", RETURNED_AT)).ok);

    assert.ok((await submitSignedDocument(prepared.token, UPLOAD, RETURNED_AT)).ok);
    const submissions = await listContractSubmissions(alice, prepared.versionId);
    const submissionId = submissions[0]?.id;
    assert.ok(submissionId);

    assert.ok((await confirmContractSubmission(alice, submissionId, CONFIRMED_AT)).ok);
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "won");
  });

  it("stops once the freelancer has answered with a newer version", async () => {
    const prepared = await sentContract(alice, "Answered");
    assert.ok((await requestContractChanges(prepared.token, "Shorter term?", RETURNED_AT)).ok);
    assert.ok((await createContractRevision(alice, prepared.versionId, RETURNED_AT)).ok);

    const view = await getSharedContract(prepared.token);
    assert.equal(view?.signable, false);
    assert.equal(view?.superseded, true);

    assert.deepEqual(await signSharedContract(prepared.token, SIGNER, CONFIRMED_AT), {
      ok: false,
      reason: "not-signable",
    });
    assert.deepEqual(await submitSignedDocument(prepared.token, UPLOAD, CONFIRMED_AT), {
      ok: false,
      reason: "not-uploadable",
    });
    assert.equal((await getDeal(alice, prepared.dealId))?.status, "open");
  });
});
