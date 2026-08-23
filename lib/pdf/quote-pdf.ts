import "server-only";

import { CHARGE_CATEGORIES, type ChargeCategory } from "../charge-category";
import { type BrandPresentation } from "../branding";
import type { CurrencyCode } from "../currency";
import { formatMoney, formatPercent, formatQuantity } from "../money";
import { QUOTE_STATUSES, type QuoteStatus } from "../quote-status";
import type { QuoteTotals } from "../quote-totals";
import { CONTENT_WIDTH, MARGIN, PAGE_WIDTH, PdfDocument, type PdfImageInput } from "./document";

/**
 * Everything the quote PDF puts on a page.
 *
 * A plain value object assembled by the caller from the *version that was asked for*. The renderer
 * takes no ids, opens no database, and knows no lifecycle rules — every amount here has already
 * been through `lib/quote-totals.ts` or read from the version's own stored snapshot, so nothing
 * below recalculates anything.
 */
export type QuotePdfLine = {
  name: string;
  description: string | null;
  unit: string | null;
  quantityThousandths: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
};

export type QuotePdfCharge = {
  label: string;
  category: ChargeCategory | null;
  kind: "percentage" | "fixed";
  value: number;
  amountMinor: number;
};

export type QuotePdfData = {
  brand: BrandPresentation;
  /**
   * The logo bytes the *version* was sent with, already resolved from its own branding snapshot.
   * The renderer never looks a logo up: it draws what it is handed, or nothing.
   */
  logo: PdfImageInput | null;
  clientName: string;
  clientCompany: string | null;
  title: string;
  summary: string | null;
  timeline: string | null;
  terms: string | null;
  versionNumber: number;
  status: QuoteStatus;
  currency: CurrencyCode;
  sentAt: Date | null;
  validUntil: Date | null;
  lines: QuotePdfLine[];
  discount: QuotePdfCharge | null;
  charges: QuotePdfCharge[];
  totals: QuoteTotals;
  /** How this workspace shows a date. Passed in so the renderer holds no timezone opinion. */
  formatDate: (value: Date) => string;
};

/** Columns, as offsets from the left margin. */
const QUANTITY_X = MARGIN + 300;
const UNIT_PRICE_X = MARGIN + 400;
const TOTAL_X = PAGE_WIDTH - MARGIN;

/**
 * Renders one historical quote version.
 *
 * Everything is a presentation of what was passed in: the branding is the version's own snapshot,
 * the amounts are its stored totals, and taxes and fees are listed under their own headings because
 * PRODUCT.md §11 requires them to stay distinguishable from the service value.
 */
export async function renderQuotePdf(data: QuotePdfData): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PdfDocument.create(data.brand.typography);
  const money = (minor: number) => formatMoney(minor, data.currency);
  const { primaryColor, accentColor } = data.brand;

  // --- header -------------------------------------------------------------
  if (data.logo) {
    // Drawn above the name rather than instead of it: a wordmark and a business name are both
    // part of the snapshot, and the name is what a black-and-white print still carries.
    await pdf.image(data.logo, MARGIN, 150, 44);
    pdf.space(12);
  }

  pdf.text(data.brand.name, MARGIN, { size: 16, weight: "bold", color: primaryColor });
  pdf.text(`Quote · v${data.versionNumber}`, TOTAL_X, {
    size: 10,
    color: accentColor,
    align: "right",
  });
  pdf.space(24);

  pdf.text(data.title, MARGIN, { size: 14, weight: "bold", color: primaryColor });
  pdf.space(18);

  pdf.text(
    `Prepared for ${data.clientName}${data.clientCompany ? ` · ${data.clientCompany}` : ""}`,
    MARGIN,
    { size: 10 },
  );
  pdf.space(14);

  const meta = [
    `Status: ${QUOTE_STATUSES[data.status].label}`,
    data.sentAt ? `Sent ${data.formatDate(data.sentAt)}` : null,
    data.validUntil ? `Valid until ${data.formatDate(data.validUntil)}` : "No validity date",
    `Currency: ${data.currency}`,
  ].filter((entry): entry is string => entry !== null);

  pdf.text(meta.join("   ·   "), MARGIN, { size: 9, color: "#52525b" });
  pdf.space(20);
  pdf.rule();
  pdf.space(18);

  // --- commercial content -------------------------------------------------
  for (const [heading, body] of [
    ["Scope", data.summary],
    ["Timeline", data.timeline],
  ] as const) {
    if (!body) continue;

    // A heading alone at the foot of a page reads as a lost section; move both.
    pdf.keepTogether(40);
    pdf.text(heading, MARGIN, { size: 9, weight: "bold", color: accentColor });
    pdf.space(13);
    pdf.paragraph(body, MARGIN, CONTENT_WIDTH, { size: 10 });
    pdf.space(10);
  }

  // --- line items ---------------------------------------------------------
  // The column headings are what make a row on page three readable, so they are redrawn at the top
  // of every page the table runs onto rather than living only above the first row.
  const columnHeadings = (page: PdfDocument) => {
    page.text("Item", MARGIN, { size: 8, weight: "bold", color: "#71717a" });
    page.text("Qty", QUANTITY_X, { size: 8, weight: "bold", color: "#71717a" });
    page.text("Unit price", UNIT_PRICE_X, { size: 8, weight: "bold", color: "#71717a" });
    page.text("Amount", TOTAL_X, { size: 8, weight: "bold", color: "#71717a", align: "right" });
    page.space(12);
    page.rule("#e4e4e7");
    page.space(10);
  };

  pdf.keepTogether(70);
  pdf.text("Line items", MARGIN, { size: 9, weight: "bold", color: accentColor });
  pdf.space(14);
  columnHeadings(pdf);

  pdf.setRepeatingHeader((page) => {
    page.text("Line items (continued)", MARGIN, { size: 9, weight: "bold", color: accentColor });
    page.space(14);
    columnHeadings(page);
  });

  // The name gets the width up to the quantity column and no more, so a long one wraps under
  // itself instead of running through the figures and off the edge of the page.
  const NAME_WIDTH = QUANTITY_X - MARGIN - 12;

  for (const line of data.lines) {
    const nameLines = pdf.wrap(line.name, NAME_WIDTH, 10, "regular");

    // A row and its description belong together, and neither may sit half below the margin.
    pdf.keepTogether(nameLines.length * 14 + (line.description ? 32 : 8));

    pdf.text(nameLines[0] ?? "", MARGIN, { size: 10 });
    pdf.text(
      `${formatQuantity(line.quantityThousandths)}${line.unit ? ` ${line.unit}` : ""}`,
      QUANTITY_X,
      { size: 10, color: "#52525b" },
    );
    pdf.text(money(line.unitPriceMinor), UNIT_PRICE_X, { size: 10, color: "#52525b" });
    pdf.text(money(line.lineTotalMinor), TOTAL_X, { size: 10, align: "right" });
    pdf.space(14);

    for (const continuation of nameLines.slice(1)) {
      pdf.text(continuation, MARGIN, { size: 10 });
      pdf.space(14);
    }

    if (line.description) {
      pdf.paragraph(line.description, MARGIN, NAME_WIDTH, {
        size: 9,
        color: "#71717a",
      });
    }
    pdf.space(4);
  }

  // The totals are not part of the table, so they do not want its headings above them.
  pdf.setRepeatingHeader(null);

  pdf.space(6);
  pdf.rule("#e4e4e7");
  pdf.space(12);

  // --- totals -------------------------------------------------------------
  const totalRow = (label: string, amount: string, options: { bold?: boolean } = {}) => {
    pdf.keepTogether(18);
    pdf.text(label, UNIT_PRICE_X, {
      size: options.bold ? 11 : 10,
      weight: options.bold ? "bold" : "regular",
      color: options.bold ? primaryColor : "#52525b",
      align: "right",
    });
    pdf.text(amount, TOTAL_X, {
      size: options.bold ? 11 : 10,
      weight: options.bold ? "bold" : "regular",
      align: "right",
    });
    pdf.space(16);
  };

  totalRow("Subtotal", money(data.totals.subtotalMinor));

  if (data.discount) {
    const shown =
      data.discount.kind === "percentage"
        ? `Discount (${formatPercent(data.discount.value)})`
        : "Discount";
    totalRow(shown, `-${money(data.totals.discountMinor)}`);
  }

  // Taxes and fees are listed separately, and under their own headings: PRODUCT.md keeps them
  // distinguishable from the service value, which is the `net` line above them.
  totalRow("Net", money(data.totals.netMinor));

  for (const category of ["tax", "fee"] as const) {
    const inCategory = data.charges.filter((charge) => charge.category === category);
    if (inCategory.length === 0) continue;

    // The heading and at least its first charge stay on one page.
    pdf.keepTogether(34);
    pdf.text(`${CHARGE_CATEGORIES[category].label}es`.replace("Feees", "Fees"), UNIT_PRICE_X, {
      size: 9,
      weight: "bold",
      color: accentColor,
      align: "right",
    });
    pdf.space(14);

    for (const charge of inCategory) {
      const rate =
        charge.kind === "percentage" ? ` (${formatPercent(charge.value)})` : "";
      totalRow(`${charge.label}${rate}`, money(charge.amountMinor));
    }
  }

  const uncategorised = data.charges.filter((charge) => charge.category === null);
  for (const charge of uncategorised) {
    const rate = charge.kind === "percentage" ? ` (${formatPercent(charge.value)})` : "";
    totalRow(`${charge.label}${rate}`, money(charge.amountMinor));
  }

  pdf.space(4);
  totalRow("Total", money(data.totals.totalMinor), { bold: true });

  // --- terms --------------------------------------------------------------
  if (data.terms) {
    pdf.space(10);
    pdf.keepTogether(46);
    pdf.rule();
    pdf.space(16);
    pdf.text("Terms", MARGIN, { size: 9, weight: "bold", color: accentColor });
    pdf.space(13);
    pdf.paragraph(data.terms, MARGIN, CONTENT_WIDTH, { size: 10 });
  }

  return await pdf.toBytes();
}
