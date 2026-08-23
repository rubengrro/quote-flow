/**
 * A PDF is a derived artifact. It renders a historical version and changes nothing.
 *
 * PRODUCT.md §11 keeps sent versions immutable and taxes and fees distinguishable from service
 * revenue; §16 forbids claiming certified signing status. These tests pin what that means once the
 * documents can be downloaded:
 *
 *   - generation reads only — no row moves, and the same version renders the same twice;
 *   - the figures are the version's own snapshot, never a recalculation from today's catalog;
 *   - `?v=N` renders the version asked for, not the current one;
 *   - a changed service, template, or workspace branding does not reach a document already sent;
 *   - client downloads honour revocation, expiry, and the access key, and open one version only;
 *   - one workspace cannot render another's document;
 *   - the text a freelancer actually writes survives into the file — accents included;
 *   - a document draws the logo it was sent with, however the workspace's logo moves on.
 */
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { before, describe, it } from "node:test";

import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";

import { clearBrandLogo, setBranding, setBrandLogo } from "../lib/data/branding.ts";
import { createClient } from "../lib/data/clients.ts";
import {
  openSharedContractForDownload,
  shareContractVersion,
  signSharedContract,
} from "../lib/data/contract-shares.ts";
import {
  createContractForDeal,
  sendContractVersion,
  updateContractDraft,
} from "../lib/data/contracts.ts";
import { createDeal } from "../lib/data/deals.ts";
import {
  renderContractVersionPdf,
  renderQuoteVersionPdf,
  renderSharedQuotePdf,
} from "../lib/data/document-pdfs.ts";
import {
  decideSharedQuote,
  openSharedQuoteForDownload,
  regenerateQuoteShareKey,
  revokeQuoteShare,
  shareQuoteVersion,
  unlockQuoteShare,
} from "../lib/data/quote-shares.ts";
import {
  addQuoteCharge,
  addQuoteItem,
  createQuoteForDeal,
  createQuoteRevision,
  getQuoteForDeal,
  sendQuoteVersion,
  setQuoteContent,
} from "../lib/data/quotes.ts";
import { createService, updateService } from "../lib/data/services.ts";
import { contractVersions, quoteVersions } from "../lib/db/schema.ts";
import { createWorkspace, db } from "./support.ts";

/** 2.5 × 80.00 = 200.00 net; 21% VAT = 42.00; total 242.00. */
const ITEM = {
  name: "Design work",
  description: "Two rounds of revisions.",
  unit: "hour",
  quantityThousandths: 2500,
  unitPriceMinor: 8000,
};

const VAT = { label: "VAT", category: "tax", kind: "percentage", value: 2100 } as const;
const RUSH = { label: "Rush fee", category: "fee", kind: "fixed", value: 5000 } as const;

const SENT_AT = new Date("2026-08-24T09:00:00.000Z");
const ACTED_AT = new Date("2026-08-26T15:00:00.000Z");
const LATER = new Date("2026-08-28T15:00:00.000Z");
const EXPIRES_AT = new Date("2026-08-27T23:59:59.999Z");

const SIGNER = {
  signerName: "Dana Client",
  signerEmail: "dana@example.test",
  signature: "Dana Client",
};

const BRAND = {
  name: "Alice Design Studio",
  primaryColor: "#1f2937",
  accentColor: "#4f46e5",
  typography: "serif",
} as const;

let alice: string;
let bob: string;

/** The file's raw bytes as a string, for structural assertions about the PDF itself. */
function pdfRaw(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("latin1");
}

/**
 * Every stream in the file, decompressed where it is compressed.
 *
 * `pdf-lib` flate-compresses content and object streams, which is a real benefit and not something
 * to switch off for the convenience of a test. Inflating here means these tests assert what the
 * document *says* rather than how it happens to be encoded.
 */
function inflatedStreams(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes);
  const text = raw.toString("latin1");
  const parts: string[] = [];
  const opener = /stream\r?\n/g;

  let match: RegExpExecArray | null;
  while ((match = opener.exec(text)) !== null) {
    const start = match.index + match[0].length;
    const end = text.indexOf("endstream", start);
    if (end < 0) continue;

    const chunk = raw.subarray(start, end);
    try {
      parts.push(inflateSync(chunk).toString("latin1"));
    } catch {
      parts.push(chunk.toString("latin1"));
    }
  }

  return parts.join("\n");
}

/** WinAnsi's 0x80–0x9f block: the one range where it and Latin-1 disagree. */
const WINANSI_HIGH =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

function decodeWinAnsi(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    out += code >= 0x80 && code <= 0x9f ? WINANSI_HIGH[code - 0x80]! : char;
  }
  return out;
}

function unescapePdfString(value: string): string {
  return value.replace(/\\([0-7]{1,3}|[\s\S])/g, (_, escape: string) => {
    if (/^[0-7]{1,3}$/.test(escape)) return String.fromCharCode(Number.parseInt(escape, 8));
    if (escape === "n") return "\n";
    if (escape === "r") return "\r";
    if (escape === "t") return "\t";
    return escape;
  });
}

/**
 * The text the document actually shows, one drawn run per line.
 *
 * Reading it back out of the content streams — rather than grepping the file — is what lets these
 * tests state that `Muñoz` reached the page as `Muñoz`, in the encoding the viewer will read. Both
 * string forms are handled: a literal `(...)` and the hex `<...>` a font encoder tends to emit.
 */
function pdfText(bytes: Uint8Array): string {
  const runs: string[] = [];
  const shown = /(?:\(((?:\\[\s\S]|[^\\()])*)\)|<([0-9A-Fa-f\s]*)>)\s*Tj/g;

  let match: RegExpExecArray | null;
  while ((match = shown.exec(inflatedStreams(bytes))) !== null) {
    const [, literal, hex] = match;

    if (literal !== undefined) {
      runs.push(decodeWinAnsi(unescapePdfString(literal)));
      continue;
    }

    const digits = (hex ?? "").replace(/\s+/g, "");
    runs.push(decodeWinAnsi(Buffer.from(digits, "hex").toString("latin1")));
  }

  return runs.join("\n");
}

/** Whether a rendered PDF shows a given string. */
function shows(bytes: Uint8Array, value: string): boolean {
  return pdfText(bytes).includes(value);
}

/** Whether the file embeds an image at all — a logo is the only image these documents draw. */
function hasImage(bytes: Uint8Array): boolean {
  return `${pdfRaw(bytes)}\n${inflatedStreams(bytes)}`.includes("/Image");
}

async function pageCount(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes)).getPageCount();
}

/** A 1×1 PNG. Small enough to be a literal, real enough to be embedded. */
const TINY_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

/** A sent, shared quote carrying a line, a tax, and a fee. */
async function sharedQuote(workspaceId: string, name: string, options: { protect?: boolean; expiresAt?: Date } = {}) {
  const client = await createClient(workspaceId, {
    name: `${name} client`,
    company: `${name} Ltd`,
    contactEmail: null,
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
  assert.deepEqual(await addQuoteCharge(workspaceId, quote.version.id, VAT), { ok: true });
  assert.deepEqual(await addQuoteCharge(workspaceId, quote.version.id, RUSH), { ok: true });
  assert.deepEqual(
    await setQuoteContent(workspaceId, quote.version.id, {
      title: `${name} proposal`,
      summary: "Design and build a marketing site.",
      timeline: "Six weeks from kickoff.",
      terms: "50% up front.",
    }),
    { ok: true },
  );
  assert.ok((await sendQuoteVersion(workspaceId, quote.version.id, null, SENT_AT)).ok);

  const share = await shareQuoteVersion(workspaceId, quote.version.id, options);
  assert.ok(share.ok);

  return {
    dealId: deal.deal.id,
    versionId: quote.version.id,
    token: share.share.token,
    shareId: share.share.id,
    accessKey: share.accessKey,
  };
}

/** The same, carried through to a sent, shared contract. */
async function sharedContract(workspaceId: string, name: string) {
  const quote = await sharedQuote(workspaceId, name);
  assert.ok((await decideSharedQuote(quote.token, "accepted", null, ACTED_AT)).ok);

  const contract = await createContractForDeal(workspaceId, quote.dealId);
  assert.ok(contract.ok);
  assert.deepEqual(
    await updateContractDraft(workspaceId, contract.version.id, {
      title: `${name} services agreement`,
      body: "1. Scope of work.\n2. Payment terms.",
    }),
    { ok: true },
  );
  assert.ok((await sendContractVersion(workspaceId, contract.version.id, SENT_AT)).ok);

  const share = await shareContractVersion(workspaceId, contract.version.id);
  assert.ok(share.ok);

  return { ...quote, contractVersionId: contract.version.id, contractToken: share.share.token };
}

before(() => {
  alice = createWorkspace("Alice Design");
  bob = createWorkspace("Bob Studio");
});

describe("the quote PDF", () => {
  it("renders the version's own content and figures", async () => {
    const workspace = createWorkspace("Quote PDF Studio");
    assert.deepEqual(await setBranding(workspace, BRAND), { ok: true });
    const quote = await sharedQuote(workspace, "Rendered");

    const file = await renderQuoteVersionPdf(workspace, quote.dealId, null, "UTC");
    assert.ok(file);
    assert.equal(file.filename, "quote-v1.pdf");
    assert.ok(pdfRaw(file.bytes).startsWith("%PDF-"));
    assert.ok(pdfRaw(file.bytes).trimEnd().endsWith("%%EOF"));

    const text = pdfText(file.bytes);
    // Branding, identities, and the client-facing content.
    assert.ok(text.includes(BRAND.name));
    assert.ok(text.includes("Rendered client"));
    assert.ok(text.includes("Rendered proposal"));
    assert.ok(text.includes("Design and build a marketing site."));
    assert.ok(text.includes("Six weeks from kickoff."));
    assert.ok(text.includes("50% up front."));
    assert.ok(text.includes("Design work"));
    assert.ok(text.includes("v1"));

    // The deal's internal title and description are never client-facing content.
    assert.ok(!text.includes("Internal notes no client may read."));
  });

  it("shows the canonical amounts, with taxes and fees separated", async () => {
    const workspace = createWorkspace("Amounts Studio");
    const quote = await sharedQuote(workspace, "Amounts");

    const detail = await getQuoteForDeal(workspace, quote.dealId);
    assert.equal(detail?.totals.netMinor, 20000);
    assert.equal(detail?.totals.totalMinor, 29200);

    const file = await renderQuoteVersionPdf(workspace, quote.dealId, null, "UTC");
    assert.ok(file);
    const text = pdfText(file.bytes);

    // The same numbers the canonical totals produced, formatted by the money SOT.
    assert.ok(text.includes("200.00"));
    assert.ok(text.includes("42.00"));
    assert.ok(text.includes("50.00"));
    assert.ok(text.includes("292.00"));

    // Taxes and fees appear under their own headings, and the net is stated separately.
    assert.ok(text.includes("Net"));
    assert.ok(text.includes("Taxes"));
    assert.ok(text.includes("Fees"));
    assert.ok(text.includes("VAT"));
    assert.ok(text.includes("Rush fee"));
  });

  it("renders the version asked for, not the current one", async () => {
    const workspace = createWorkspace("Historical Studio");
    const quote = await sharedQuote(workspace, "Historical");
    assert.ok(
      (await decideSharedQuote(quote.token, "changes_requested", "Cheaper.", ACTED_AT)).ok,
    );

    const revision = await createQuoteRevision(workspace, quote.versionId, ACTED_AT);
    assert.ok(revision.ok);
    assert.deepEqual(
      await setQuoteContent(workspace, revision.version.id, {
        title: "Second attempt",
        summary: null,
        timeline: null,
        terms: null,
      }),
      { ok: true },
    );

    const first = await renderQuoteVersionPdf(workspace, quote.dealId, 1, "UTC");
    const current = await renderQuoteVersionPdf(workspace, quote.dealId, null, "UTC");
    assert.ok(first && current);

    assert.equal(first.filename, "quote-v1.pdf");
    assert.ok(shows(first.bytes, "Historical proposal"));
    assert.ok(!shows(first.bytes, "Second attempt"));

    assert.equal(current.filename, "quote-v2.pdf");
    assert.ok(shows(current.bytes, "Second attempt"));

    // A version that does not exist is simply not rendered.
    assert.equal(await renderQuoteVersionPdf(workspace, quote.dealId, 9, "UTC"), null);
  });

  it("is unaffected by later catalog and branding changes", async () => {
    const workspace = createWorkspace("Stability Studio");
    assert.deepEqual(await setBranding(workspace, BRAND), { ok: true });

    const service = await createService(workspace, {
      name: "Design work",
      description: null,
      unitPriceMinor: 8000,
      currency: "EUR",
      unit: "hour",
    });
    const quote = await sharedQuote(workspace, "Stable");

    const before = await renderQuoteVersionPdf(workspace, quote.dealId, 1, "UTC");
    assert.ok(before);

    // Everything reusable moves on.
    assert.deepEqual(
      await updateService(workspace, service.id, {
        name: "Something else",
        description: null,
        unitPriceMinor: 99900,
        currency: "EUR",
        unit: "day",
      }),
      { ok: true },
    );
    assert.deepEqual(
      await setBranding(workspace, {
        name: "Completely Rebranded",
        primaryColor: "#7c2d12",
        accentColor: "#f59e0b",
        typography: "mono",
      }),
      { ok: true },
    );

    const after = await renderQuoteVersionPdf(workspace, quote.dealId, 1, "UTC");
    assert.ok(after);

    // Still byte-identical: nothing reusable is reachable from a render, and the generator writes
    // no timestamp or document id of its own. The semantic assertions below are what the invariant
    // actually is, and they would hold even if the encoder's incidental output ever changed.
    assert.deepEqual(after.bytes, before.bytes);
    assert.ok(shows(after.bytes, BRAND.name));
    assert.ok(!shows(after.bytes, "Completely Rebranded"));
    assert.ok(!shows(after.bytes, "999.00"));
  });

  it("shows the freelancer's own words, accents and all", async () => {
    const workspace = createWorkspace("Acentos Studio");
    assert.deepEqual(
      await setBranding(workspace, { ...BRAND, name: "Estudio Muñoz" }),
      { ok: true },
    );

    const client = await createClient(workspace, {
      name: "José Muñoz",
      company: "Diseño México S.A.",
      contactEmail: null,
    });
    const deal = await createDeal(workspace, {
      clientId: client.id,
      title: "Interno",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);

    const quote = await createQuoteForDeal(workspace, deal.deal.id);
    assert.ok(quote.ok);
    assert.deepEqual(
      await addQuoteItem(workspace, quote.version.id, {
        name: "Diseño de identidad",
        description: "Incluye implementación y revisión.",
        unit: "sesión",
        quantityThousandths: 1000,
        unitPriceMinor: 10000,
      }),
      { ok: true },
    );
    assert.deepEqual(
      await setQuoteContent(workspace, quote.version.id, {
        title: "Cotización para diseño",
        summary: "Implementación completa del sitio.",
        timeline: "Seis semanas.",
        terms: "Precios en euros. Entrega en México.",
      }),
      { ok: true },
    );
    assert.ok((await sendQuoteVersion(workspace, quote.version.id, null, SENT_AT)).ok);

    const file = await renderQuoteVersionPdf(workspace, deal.deal.id, 1, "UTC");
    assert.ok(file);
    const text = pdfText(file.bytes);

    for (const written of [
      "Estudio Muñoz",
      "José Muñoz",
      "Diseño México S.A.",
      "Cotización para diseño",
      "Implementación completa del sitio.",
      "Diseño de identidad",
      "Incluye implementación y revisión.",
      "Entrega en México.",
    ]) {
      assert.ok(text.includes(written), `missing from the PDF: ${written}`);
    }

    // Not a single supported character was quietly turned into a question mark.
    assert.ok(!text.includes("?"));
  });

  it("keeps a long quote inside its pages, with the table headings on each", async () => {
    const workspace = createWorkspace("Long Quote Studio");
    const client = await createClient(workspace, {
      name: "Lengthy client",
      company: null,
      contactEmail: null,
    });
    const deal = await createDeal(workspace, {
      clientId: client.id,
      title: "Long",
      description: null,
      currency: "EUR",
      contractRequired: false,
    });
    assert.ok(deal.ok);

    const quote = await createQuoteForDeal(workspace, deal.deal.id);
    assert.ok(quote.ok);

    for (let index = 1; index <= 45; index += 1) {
      assert.deepEqual(
        await addQuoteItem(workspace, quote.version.id, {
          name: `Work package ${index}`,
          description: `A description long enough to wrap onto a second line for package ${index}.`,
          unit: "hour",
          quantityThousandths: 1000,
          unitPriceMinor: 1000,
        }),
        { ok: true },
      );
    }
    // One name far wider than its column, to prove a row wraps rather than running off the page.
    const LONG_NAME =
      "Discovery, research, workshops, wireframes, prototypes, and the written recommendations " +
      "that come out of them";
    assert.deepEqual(
      await addQuoteItem(workspace, quote.version.id, {
        name: LONG_NAME,
        description: null,
        unit: null,
        quantityThousandths: 1000,
        unitPriceMinor: 1000,
      }),
      { ok: true },
    );

    assert.deepEqual(
      await setQuoteContent(workspace, quote.version.id, {
        title: "A long engagement",
        summary: "Scope. ".repeat(200),
        timeline: null,
        terms: "Terms. ".repeat(200),
      }),
      { ok: true },
    );
    assert.ok((await sendQuoteVersion(workspace, quote.version.id, null, SENT_AT)).ok);

    const file = await renderQuoteVersionPdf(workspace, deal.deal.id, 1, "UTC");
    assert.ok(file);
    assert.ok((await pageCount(file.bytes)) > 1);

    const text = pdfText(file.bytes);
    // The first row, the last row, and the totals all survived the page breaks.
    assert.ok(text.includes("Work package 1"));
    assert.ok(text.includes("Work package 45"));
    // 45 packages plus the over-wide one, at 10.00 each.
    assert.ok(text.includes("460.00"));
    // A reader on a later page can still tell what the columns are.
    assert.ok(text.includes("Line items (continued)"));
    assert.ok(text.split("\n").filter((line) => line === "Unit price").length > 1);

    // Nothing was drawn outside the printable area: the over-wide name became several runs,
    // each of which fits its column, rather than one run continuing past the margin.
    const runs = text.split("\n");
    assert.ok(!runs.includes(LONG_NAME));
    for (const word of ["Discovery,", "recommendations", "them"]) {
      assert.ok(text.includes(word), `lost from the wrapped name: ${word}`);
    }

    const page = (await PDFDocument.load(file.bytes)).getPage(1);
    assert.equal(Math.round(page.getWidth()), 595);
  });

  it("draws the logo the version was sent with, not today's", async () => {
    const workspace = createWorkspace("Logo Studio");
    assert.deepEqual(await setBranding(workspace, BRAND), { ok: true });
    const stored = await setBrandLogo(workspace, {
      contentType: "image/png",
      bytes: TINY_PNG,
    });

    const quote = await sharedQuote(workspace, "Badged");

    const before = await renderQuoteVersionPdf(workspace, quote.dealId, 1, "UTC");
    assert.ok(before);
    assert.ok(hasImage(before.bytes));
    // The storage key is a server-side detail and never reaches the file.
    assert.ok(!pdfRaw(before.bytes).includes(stored.logoKey));

    // The workspace replaces its logo, then drops it altogether.
    await setBrandLogo(workspace, { contentType: "image/png", bytes: TINY_PNG });
    assert.deepEqual(await clearBrandLogo(workspace), { ok: true });

    const after = await renderQuoteVersionPdf(workspace, quote.dealId, 1, "UTC");
    assert.ok(after);
    assert.ok(hasImage(after.bytes));
    assert.deepEqual(after.bytes, before.bytes);

    // A version sent while the workspace had no logo simply has none, which is not a failure.
    const plain = createWorkspace("No Logo Studio");
    const unbadged = await sharedQuote(plain, "Plain");
    const file = await renderQuoteVersionPdf(plain, unbadged.dealId, 1, "UTC");
    assert.ok(file);
    assert.ok(!hasImage(file.bytes));
    assert.ok(shows(file.bytes, "Plain proposal"));
  });

  it("writes nothing", async () => {
    const workspace = createWorkspace("Read Only Studio");
    const quote = await sharedQuote(workspace, "Untouched");

    const versionBefore = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);

    assert.ok(await renderQuoteVersionPdf(workspace, quote.dealId, null, "UTC"));
    assert.ok(await renderQuoteVersionPdf(workspace, quote.dealId, 1, "UTC"));

    const versionAfter = (
      await db.select().from(quoteVersions).where(eq(quoteVersions.id, quote.versionId))
    ).at(0);
    assert.deepEqual(versionAfter, versionBefore);
  });

  it("cannot be rendered from another workspace", async () => {
    const quote = await sharedQuote(alice, "Alice only");

    assert.equal(await renderQuoteVersionPdf(bob, quote.dealId, null, "UTC"), null);
    assert.equal(await renderQuoteVersionPdf(bob, quote.dealId, 1, "UTC"), null);
    assert.ok(await renderQuoteVersionPdf(alice, quote.dealId, null, "UTC"));
  });
});

describe("the contract PDF", () => {
  it("names the exact accepted quote and its amount", async () => {
    const workspace = createWorkspace("Contract PDF Studio");
    assert.deepEqual(await setBranding(workspace, BRAND), { ok: true });
    const contract = await sharedContract(workspace, "Formalized");

    const file = await renderContractVersionPdf(workspace, contract.dealId, null, "UTC");
    assert.ok(file);
    assert.equal(file.filename, "contract-v1.pdf");

    const text = pdfText(file.bytes);
    assert.ok(text.includes(BRAND.name));
    assert.ok(text.includes("Formalized client"));
    assert.ok(text.includes("Formalized services agreement"));
    assert.ok(text.includes("1. Scope of work."));
    // The accepted quote version, and the amount from that immutable snapshot.
    assert.ok(text.includes("Accepted quote version 1"));
    assert.ok(text.includes("292.00"));
  });

  it("shows a print-and-sign block until it is signed, then the signing record", async () => {
    const workspace = createWorkspace("Signing PDF Studio");
    const contract = await sharedContract(workspace, "Signable");

    const unsigned = await renderContractVersionPdf(workspace, contract.dealId, null, "UTC");
    assert.ok(unsigned);
    assert.ok(shows(unsigned.bytes, "Signed: ______"));
    assert.ok(!shows(unsigned.bytes, SIGNER.signerName));

    assert.ok((await signSharedContract(contract.contractToken, SIGNER, ACTED_AT)).ok);

    const signed = await renderContractVersionPdf(workspace, contract.dealId, null, "UTC");
    assert.ok(signed);
    const text = pdfText(signed.bytes);
    assert.ok(text.includes(SIGNER.signerName));
    assert.ok(text.includes(SIGNER.signerEmail));
    assert.ok(text.includes("Confirmed:"));
    // PRODUCT.md §16: no claim beyond what the product establishes.
    assert.ok(text.includes("not verified by QuoteFlow"));
    assert.ok(!/certified|legally binding/i.test(text));
  });

  it("keeps a long agreement readable across pages", async () => {
    const workspace = createWorkspace("Long Contract Studio");
    const quote = await sharedQuote(workspace, "Lengthy");
    assert.ok((await decideSharedQuote(quote.token, "accepted", null, ACTED_AT)).ok);

    const contract = await createContractForDeal(workspace, quote.dealId);
    assert.ok(contract.ok);

    const clauses = Array.from(
      { length: 60 },
      (_, index) =>
        `${index + 1}. Each party agrees to the terms described in this clause, which is written ` +
        "at enough length to wrap across several lines of the page.",
    ).join("\n\n");

    assert.deepEqual(
      await updateContractDraft(workspace, contract.version.id, {
        title: "A long services agreement",
        body: clauses,
      }),
      { ok: true },
    );
    assert.ok((await sendContractVersion(workspace, contract.version.id, SENT_AT)).ok);

    const file = await renderContractVersionPdf(workspace, quote.dealId, 1, "UTC");
    assert.ok(file);
    assert.ok((await pageCount(file.bytes)) > 1);

    const text = pdfText(file.bytes);
    assert.ok(text.includes("1. Each party agrees"));
    assert.ok(text.includes("60. Each party agrees"));
    // The signature block reached the end intact rather than being pushed off the last page.
    assert.ok(text.includes("Signed: ______"));
  });

  it("draws the logo from the contract version's own snapshot", async () => {
    const workspace = createWorkspace("Contract Logo Studio");
    assert.deepEqual(await setBranding(workspace, BRAND), { ok: true });
    await setBrandLogo(workspace, { contentType: "image/png", bytes: TINY_PNG });

    const contract = await sharedContract(workspace, "Badged contract");

    const before = await renderContractVersionPdf(workspace, contract.dealId, 1, "UTC");
    assert.ok(before);
    assert.ok(hasImage(before.bytes));

    assert.deepEqual(await clearBrandLogo(workspace), { ok: true });

    const after = await renderContractVersionPdf(workspace, contract.dealId, 1, "UTC");
    assert.ok(after);
    assert.deepEqual(after.bytes, before.bytes);
  });

  it("names the accepted quote with the punctuation it was written with", async () => {
    const workspace = createWorkspace("Punctuation Studio");
    const contract = await sharedContract(workspace, "Punctuated");

    const file = await renderContractVersionPdf(workspace, contract.dealId, 1, "UTC");
    assert.ok(file);

    // The em dash our own renderer emits used to become a question mark.
    assert.ok(shows(file.bytes, "Accepted quote version 1 — Punctuated proposal"));
    assert.ok(!shows(file.bytes, "?"));
  });

  it("cannot be rendered from another workspace", async () => {
    const contract = await sharedContract(alice, "Alice's contract");

    assert.equal(await renderContractVersionPdf(bob, contract.dealId, null, "UTC"), null);
    assert.ok(await renderContractVersionPdf(alice, contract.dealId, null, "UTC"));
  });
});

describe("client downloads", () => {
  it("opens the share's own version, and renders it", async () => {
    const workspace = createWorkspace("Client Download Studio");
    const quote = await sharedQuote(workspace, "Downloadable");

    const opened = await openSharedQuoteForDownload(quote.token, undefined, ACTED_AT);
    assert.ok(opened);
    assert.equal(opened.quoteVersionId, quote.versionId);
    assert.equal(opened.workspaceId, workspace);

    const file = await renderSharedQuotePdf(opened.workspaceId, opened.quoteVersionId, opened.timezone);
    assert.ok(file);
    assert.ok(shows(file.bytes, "Downloadable proposal"));
    assert.ok(shows(file.bytes, "292.00"));
  });

  it("honours revocation and expiry", async () => {
    const revoked = await sharedQuote(alice, "Revoked download");
    assert.deepEqual(await revokeQuoteShare(alice, revoked.shareId), { ok: true });
    assert.equal(await openSharedQuoteForDownload(revoked.token, undefined, ACTED_AT), null);

    const expiring = await sharedQuote(alice, "Expiring download", { expiresAt: EXPIRES_AT });
    assert.ok(await openSharedQuoteForDownload(expiring.token, undefined, ACTED_AT));
    assert.equal(await openSharedQuoteForDownload(expiring.token, undefined, LATER), null);
  });

  it("honours the access key, and a regenerated one", async () => {
    const quote = await sharedQuote(alice, "Protected download", { protect: true });
    assert.ok(quote.accessKey);

    // Locked: no unlock proof, no document.
    assert.equal(await openSharedQuoteForDownload(quote.token, undefined, ACTED_AT), null);

    const unlocked = await unlockQuoteShare(quote.token, quote.accessKey, ACTED_AT);
    assert.ok(unlocked.ok);
    const proof = unlocked.cookie.value;
    assert.ok(await openSharedQuoteForDownload(quote.token, proof, ACTED_AT));

    // Regenerating the key invalidates the proof, and the download with it.
    assert.ok((await regenerateQuoteShareKey(alice, quote.shareId)).ok);
    assert.equal(await openSharedQuoteForDownload(quote.token, proof, ACTED_AT), null);
  });

  it("gives the manual signing path a PDF of its own contract version", async () => {
    const workspace = createWorkspace("Manual Signing Studio");
    const contract = await sharedContract(workspace, "Printable");

    const opened = await openSharedContractForDownload(contract.contractToken, undefined, ACTED_AT);
    assert.ok(opened);
    assert.equal(opened.versionNumber, 1);

    const file = await renderContractVersionPdf(
      opened.workspaceId,
      opened.dealId,
      opened.versionNumber,
      opened.timezone,
    );
    assert.ok(file);
    // A PDF now, not the plain text this path used to hand over.
    assert.ok(pdfRaw(file.bytes).startsWith("%PDF-"));
    assert.ok(shows(file.bytes, "Printable services agreement"));
    assert.ok(shows(file.bytes, "Sign this copy and return it"));

    // And the contract itself is untouched by having been downloaded.
    const stored = (
      await db
        .select()
        .from(contractVersions)
        .where(eq(contractVersions.id, contract.contractVersionId))
    ).at(0);
    assert.equal(stored?.status, "sent");
  });

  it("still gives the client their contract after they signed it in product", async () => {
    const workspace = createWorkspace("Signed Download Studio");
    const contract = await sharedContract(workspace, "Countersigned");

    assert.ok((await signSharedContract(contract.contractToken, SIGNER, ACTED_AT)).ok);

    // The same token, the same route, the same gate — now serving their own signed copy.
    const opened = await openSharedContractForDownload(contract.contractToken, undefined, LATER);
    assert.ok(opened);
    assert.equal(opened.versionNumber, 1);

    const file = await renderContractVersionPdf(
      opened.workspaceId,
      opened.dealId,
      opened.versionNumber,
      opened.timezone,
    );
    assert.ok(file);

    const text = pdfText(file.bytes);
    assert.ok(text.includes("Countersigned services agreement"));
    // The signing record is part of the document, so there is no second signed-document model.
    assert.ok(text.includes(SIGNER.signerName));
    assert.ok(text.includes(SIGNER.signerEmail));
    assert.ok(text.includes("Confirmed:"));
    assert.ok(text.includes("not verified by QuoteFlow"));
    // And it is no longer the print-and-return copy.
    assert.ok(!text.includes("Sign this copy and return it"));

    // Signing changed the version's status and nothing about its content.
    const stored = (
      await db
        .select()
        .from(contractVersions)
        .where(eq(contractVersions.id, contract.contractVersionId))
    ).at(0);
    assert.equal(stored?.status, "signed");
    assert.equal(stored?.title, "Countersigned services agreement");
  });

  it("does not open another share's version", async () => {
    const first = await sharedQuote(alice, "First download");
    const second = await sharedQuote(alice, "Second download");

    const opened = await openSharedQuoteForDownload(first.token, undefined, ACTED_AT);
    assert.equal(opened?.quoteVersionId, first.versionId);
    assert.notEqual(opened?.quoteVersionId, second.versionId);

    // A contract token opens no quote download, and neither opens an unknown one.
    assert.equal(await openSharedQuoteForDownload("a".repeat(64), undefined, ACTED_AT), null);
    assert.equal(await openSharedContractForDownload(first.token, undefined, ACTED_AT), null);
  });
});
