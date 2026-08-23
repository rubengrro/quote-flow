import "server-only";

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

/**
 * SOT: pdf, pdf document, pdf fonts, downloadable document
 *
 * WHAT:
 * The page-level mechanics the two document renderers need: a cursor that flows down a page and
 * onto the next, text that wraps to real font metrics, rules, colour, and an image.
 *
 * WHY:
 * `pdf-lib` owns the PDF format now — objects, xref, encodings, compression, image decoding. This
 * file used to own all of that by hand, which was the right minimum before a dependency existed
 * and is the wrong thing to keep once one does. What remains here is only the small amount of
 * *layout* that both renderers share and that pdf-lib deliberately does not provide.
 *
 * Fonts are the PDF standard 14, chosen because they map exactly onto the three faces
 * `lib/branding.ts` supports and because their WinAnsi encoding already covers the text QuoteFlow
 * actually contains — accented Latin (`José Muñoz`, `cotización`, `diseño`, `México`), the em dash,
 * curly quotes, and the currency symbols. That avoids shipping a font binary and a font-embedding
 * library for text the standard fonts already represent correctly. `sanitize` maps the few
 * typographic characters outside WinAnsi onto their plain equivalents rather than letting a draw
 * call throw — an explicit, documented substitution, not a silent `?`.
 *
 * This module knows nothing about quotes, contracts, money, or workspaces. Keep domain rules out.
 *
 * WHERE:
 * `lib/pdf/quote-pdf.ts` and `lib/pdf/contract-pdf.ts` build documents with it; the download routes
 * serve the bytes it returns.
 */

/** The three faces, and their bold companions. */
export const PDF_FONTS = {
  sans: { regular: StandardFonts.Helvetica, bold: StandardFonts.HelveticaBold },
  serif: { regular: StandardFonts.TimesRoman, bold: StandardFonts.TimesRomanBold },
  mono: { regular: StandardFonts.Courier, bold: StandardFonts.CourierBold },
} as const;

export type PdfFontFamily = keyof typeof PDF_FONTS;
export type PdfWeight = "regular" | "bold";

/**
 * Characters outside WinAnsi that a business document plausibly contains, and what they become.
 *
 * Everything a freelancer is likely to type in Latin script already encodes. These are the
 * typographic leftovers — mostly things word processors insert. Anything still unencodable is
 * replaced with `?` as a last resort so one stray character cannot fail a whole download.
 */
const SUBSTITUTIONS: Record<string, string> = {
  "‐": "-", "‑": "-", "‒": "-", "―": "-",
  "′": "'", "″": '"',
  "⁄": "/", "−": "-",
  " ": " ", " ": " ", " ": " ", "​": "",
};

function sanitize(text: string, font: PDFFont): string {
  let out = "";

  for (const char of text) {
    const candidate = SUBSTITUTIONS[char] ?? char;

    try {
      font.widthOfTextAtSize(candidate, 10);
      out += candidate;
    } catch {
      out += "?";
    }
  }

  return out;
}

export const PAGE_WIDTH = 595.28;
export const PAGE_HEIGHT = 841.89;
export const MARGIN = 56;
export const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

/** `#rrggbb` to a pdf-lib colour. Anything else is black — colours are validated upstream. */
function color(hex: string) {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return rgb(0, 0, 0);

  return rgb(
    Number.parseInt(match[1]!, 16) / 255,
    Number.parseInt(match[2]!, 16) / 255,
    Number.parseInt(match[3]!, 16) / 255,
  );
}

export type TextOptions = {
  size?: number;
  weight?: PdfWeight;
  color?: string;
  /** Right-aligns the text so it *ends* at `x`. */
  align?: "left" | "right";
};

/** Raster formats a logo may arrive in, matching the allowlist in `lib/brand-logo.ts`. */
export type PdfImageInput = { bytes: Uint8Array; contentType: string };

/**
 * A document being written.
 *
 * Still deliberately imperative: a cursor moves down the page and the caller says what to put at
 * it. That is all two business documents need, and it keeps the renderers readable as the documents
 * they describe.
 */
export class PdfDocument {
  private readonly doc: PDFDocument;
  private readonly regular: PDFFont;
  private readonly bold: PDFFont;
  private page: PDFPage;
  /** Distance from the top of the page; converted to PDF's bottom-up coordinates on write. */
  private cursor = MARGIN;
  /** Redrawn at the top of every page after the first — a table's column headings, typically. */
  private repeatHeader: ((pdf: PdfDocument) => void) | null = null;

  private constructor(doc: PDFDocument, regular: PDFFont, bold: PDFFont) {
    this.doc = doc;
    this.regular = regular;
    this.bold = bold;
    this.page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  }

  static async create(family: PdfFontFamily): Promise<PdfDocument> {
    const doc = await PDFDocument.create();
    // No creation or modification date: two renders of the same immutable version should differ
    // only where the version does.
    doc.setCreationDate(new Date(0));
    doc.setModificationDate(new Date(0));
    doc.setProducer("QuoteFlow");
    doc.setCreator("QuoteFlow");

    const regular = await doc.embedFont(PDF_FONTS[family].regular);
    const bold = await doc.embedFont(PDF_FONTS[family].bold);

    return new PdfDocument(doc, regular, bold);
  }

  private font(weight: PdfWeight): PDFFont {
    return weight === "bold" ? this.bold : this.regular;
  }

  get y(): number {
    return this.cursor;
  }

  set y(value: number) {
    this.cursor = value;
  }

  /** Content that should reappear at the top of each later page. */
  setRepeatingHeader(draw: ((pdf: PdfDocument) => void) | null): void {
    this.repeatHeader = draw;
  }

  /** Moves the cursor down, starting a new page when the current one is full. */
  space(amount: number): void {
    this.cursor += amount;
    if (this.cursor > PAGE_HEIGHT - MARGIN) this.newPage();
  }

  /** Whether `height` more still fits. Renderers use it to keep a block together. */
  fits(height: number): boolean {
    return this.cursor + height <= PAGE_HEIGHT - MARGIN;
  }

  /**
   * Starts a block that should not be split.
   *
   * If `height` will not fit on what is left of the page, the block starts on the next one — which
   * is what keeps a heading with its first line, and a line item with its description.
   */
  keepTogether(height: number): void {
    if (!this.fits(height)) this.newPage();
  }

  newPage(): void {
    this.page = this.doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    this.cursor = MARGIN;

    if (this.repeatHeader) {
      const draw = this.repeatHeader;
      // Cleared while drawing, so a header that overflows cannot recurse into another page.
      this.repeatHeader = null;
      draw(this);
      this.repeatHeader = draw;
    }
  }

  /** How wide this text is, for alignment and for deciding what fits. */
  width(value: string, size: number, weight: PdfWeight = "regular"): number {
    const font = this.font(weight);
    return font.widthOfTextAtSize(sanitize(value, font), size);
  }

  /** One line of text at the cursor. Does not move it — the caller controls spacing. */
  text(value: string, x: number, options: TextOptions = {}): void {
    const size = options.size ?? 10;
    const weight = options.weight ?? "regular";
    const font = this.font(weight);
    const safe = sanitize(value, font);
    const left =
      options.align === "right" ? x - font.widthOfTextAtSize(safe, size) : x;

    this.page.drawText(safe, {
      x: left,
      y: PAGE_HEIGHT - this.cursor - size,
      size,
      font,
      color: color(options.color ?? "#000000"),
    });
  }

  /** Splits text into lines that fit a width, breaking on words and honouring newlines. */
  wrap(value: string, maxWidth: number, size: number, weight: PdfWeight): string[] {
    const font = this.font(weight);
    const lines: string[] = [];

    for (const paragraph of value.split(/\r?\n/)) {
      if (paragraph.trim() === "") {
        lines.push("");
        continue;
      }

      let current = "";
      for (const word of paragraph.split(/\s+/)) {
        const candidate = current ? `${current} ${word}` : word;

        if (font.widthOfTextAtSize(sanitize(candidate, font), size) <= maxWidth) {
          current = candidate;
          continue;
        }

        if (current) lines.push(current);

        // A single word wider than the column is broken rather than allowed to run off the page.
        let remainder = word;
        while (font.widthOfTextAtSize(sanitize(remainder, font), size) > maxWidth) {
          let cut = remainder.length - 1;
          while (
            cut > 1 &&
            font.widthOfTextAtSize(sanitize(remainder.slice(0, cut), font), size) > maxWidth
          ) {
            cut -= 1;
          }
          lines.push(remainder.slice(0, cut));
          remainder = remainder.slice(cut);
        }
        current = remainder;
      }

      if (current) lines.push(current);
    }

    return lines;
  }

  /**
   * Text that wraps, flowing onto further pages as needed. Returns the line height used.
   *
   * A paragraph never straddles the bottom margin mid-line: each line is placed only where it
   * fits, so a long contract body stays readable across pages.
   */
  paragraph(value: string, x: number, width: number, options: TextOptions = {}): number {
    const size = options.size ?? 10;
    const weight = options.weight ?? "regular";
    const leading = size * 1.45;

    for (const line of this.wrap(value, width, size, weight)) {
      if (!this.fits(leading)) this.newPage();
      if (line !== "") this.text(line, x, options);
      this.cursor += leading;
    }

    return leading;
  }

  /** A horizontal rule at the cursor. */
  rule(hex = "#d4d4d8"): void {
    const y = PAGE_HEIGHT - this.cursor;

    this.page.drawLine({
      start: { x: MARGIN, y },
      end: { x: PAGE_WIDTH - MARGIN, y },
      thickness: 0.7,
      color: color(hex),
    });
  }

  /**
   * Draws an image at the cursor, scaled to fit a box, and advances past it.
   *
   * Returns false when the bytes are not a format this can embed, so a caller can carry on without
   * the image rather than failing a whole document for a header decoration.
   */
  async image(input: PdfImageInput, x: number, maxWidth: number, maxHeight: number): Promise<boolean> {
    let embedded: PDFImage;

    try {
      embedded =
        input.contentType === "image/png"
          ? await this.doc.embedPng(input.bytes)
          : await this.doc.embedJpg(input.bytes);
    } catch {
      return false;
    }

    const scale = Math.min(maxWidth / embedded.width, maxHeight / embedded.height, 1);
    const width = embedded.width * scale;
    const height = embedded.height * scale;

    this.keepTogether(height);
    this.page.drawImage(embedded, {
      x,
      y: PAGE_HEIGHT - this.cursor - height,
      width,
      height,
    });
    this.cursor += height;

    return true;
  }

  async toBytes(): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await this.doc.save());
  }
}
