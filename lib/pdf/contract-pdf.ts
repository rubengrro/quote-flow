import "server-only";

import type { BrandPresentation } from "../branding";
import { CONTRACT_STATUSES, type ContractStatus } from "../contract-status";
import type { CurrencyCode } from "../currency";
import { formatMoney } from "../money";
import { CONTENT_WIDTH, MARGIN, PAGE_WIDTH, PdfDocument, type PdfImageInput } from "./document";

/**
 * Everything the contract PDF puts on a page.
 *
 * Assembled by the caller from the version that was asked for. The accepted-quote figures come from
 * that quote version's own immutable snapshot — a contract carries no money of its own, and this
 * renderer computes none.
 */
export type ContractPdfData = {
  brand: BrandPresentation;
  /** The logo this version was sent with, resolved from its own snapshot by the caller. */
  logo: PdfImageInput | null;
  clientName: string;
  clientCompany: string | null;
  title: string;
  body: string;
  versionNumber: number;
  status: ContractStatus;
  sentAt: Date | null;
  quote: {
    versionNumber: number;
    title: string;
    currency: CurrencyCode;
    totalMinor: number;
  };
  /** The in-product signing record, when there is one. Never invented, never inferred. */
  signature: {
    signerName: string;
    signerEmail: string;
    signature: string;
    confirmationStatement: string;
    signedAt: Date;
  } | null;
  formatDate: (value: Date) => string;
};

const RIGHT_X = PAGE_WIDTH - MARGIN;

/**
 * Renders one historical contract version.
 *
 * Two things it deliberately does not do: it never merges a manually returned document (that file
 * stays exactly as the client sent it), and it never presents signing as more than PRODUCT.md §16
 * allows — the signature block says plainly that the details are the signer's own and unverified.
 */
export async function renderContractPdf(data: ContractPdfData): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PdfDocument.create(data.brand.typography);
  const { primaryColor, accentColor } = data.brand;

  // --- header -------------------------------------------------------------
  if (data.logo) {
    await pdf.image(data.logo, MARGIN, 150, 44);
    pdf.space(12);
  }

  pdf.text(data.brand.name, MARGIN, { size: 16, weight: "bold", color: primaryColor });
  pdf.text(`Contract · v${data.versionNumber}`, RIGHT_X, {
    size: 10,
    color: accentColor,
    align: "right",
  });
  pdf.space(24);

  pdf.text(data.title, MARGIN, { size: 14, weight: "bold", color: primaryColor });
  pdf.space(18);

  pdf.text(
    `Between ${data.brand.name} and ${data.clientName}${data.clientCompany ? ` (${data.clientCompany})` : ""}`,
    MARGIN,
    { size: 10 },
  );
  pdf.space(14);

  const meta = [
    `Status: ${CONTRACT_STATUSES[data.status].label}`,
    data.sentAt ? `Sent ${data.formatDate(data.sentAt)}` : null,
  ].filter((entry): entry is string => entry !== null);

  pdf.text(meta.join("   ·   "), MARGIN, { size: 9, color: "#52525b" });
  pdf.space(20);
  pdf.rule();
  pdf.space(16);

  // --- what it formalizes -------------------------------------------------
  pdf.keepTogether(46);
  pdf.text("Formalizes", MARGIN, { size: 9, weight: "bold", color: accentColor });
  pdf.space(13);
  pdf.text(
    `Accepted quote version ${data.quote.versionNumber} — ${data.quote.title}`,
    MARGIN,
    { size: 10 },
  );
  pdf.text(formatMoney(data.quote.totalMinor, data.quote.currency), RIGHT_X, {
    size: 10,
    weight: "bold",
    align: "right",
  });
  pdf.space(20);
  pdf.rule();
  pdf.space(16);

  // --- the agreement ------------------------------------------------------
  pdf.keepTogether(46);
  pdf.text("Agreement", MARGIN, { size: 9, weight: "bold", color: accentColor });
  pdf.space(13);
  pdf.paragraph(data.body, MARGIN, CONTENT_WIDTH, { size: 10 });
  pdf.space(14);

  // --- signature ----------------------------------------------------------
  pdf.rule();
  pdf.space(16);

  if (data.signature) {
    // The whole record on one page: a signature split across a page break is worse than a gap.
    pdf.keepTogether(120);
    pdf.text("Signed in QuoteFlow", MARGIN, { size: 9, weight: "bold", color: accentColor });
    pdf.space(14);

    for (const [label, value] of [
      ["Signed by", `${data.signature.signerName} · ${data.signature.signerEmail}`],
      ["Signature", data.signature.signature],
      ["Signed", data.formatDate(data.signature.signedAt)],
    ] as const) {
      pdf.text(label, MARGIN, { size: 9, color: "#71717a" });
      pdf.text(value, MARGIN + 90, { size: 10 });
      pdf.space(15);
    }

    pdf.space(4);
    pdf.paragraph(`Confirmed: "${data.signature.confirmationStatement}"`, MARGIN, CONTENT_WIDTH, {
      size: 9,
      color: "#52525b",
    });
    // PRODUCT.md §16: no claim of certification or legal equivalence, here or anywhere else.
    pdf.paragraph(
      "These details were provided by the signer and are not verified by QuoteFlow.",
      MARGIN,
      CONTENT_WIDTH,
      { size: 9, color: "#71717a" },
    );
  } else {
    // The print-and-sign path: this is the space the manual signing flow asks the client to use.
    pdf.keepTogether(100);
    pdf.text("Signature", MARGIN, { size: 9, weight: "bold", color: accentColor });
    pdf.space(24);
    pdf.text("Signed: ______________________________", MARGIN, { size: 10 });
    pdf.text("Date: ________________", MARGIN + 300, { size: 10 });
    pdf.space(18);
    pdf.paragraph(
      "Sign this copy and return it to the sender, who will confirm it.",
      MARGIN,
      CONTENT_WIDTH,
      { size: 9, color: "#71717a" },
    );
  }

  return await pdf.toBytes();
}
