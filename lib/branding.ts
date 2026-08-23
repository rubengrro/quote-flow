/**
 * SOT: branding, business identity, brand colors, typography, logo, client-facing presentation
 *
 * WHAT:
 * What a freelancer may customize about how their client-facing documents look — the display name,
 * the two colors, and the typeface — and what counts as a valid value for each.
 *
 * WHY:
 * PRODUCT.md §5 makes branding "intentionally constrained and not a general-purpose page builder",
 * and §17 limits it to supported presentation options. That constraint only holds if there is one
 * place that says what is supported: a second list of fonts, or a second idea of what a colour may
 * be, is how an allowlist becomes arbitrary CSS.
 *
 * Colours are hex triplets and nothing else. No `rgb()`, no `var()`, no `url()`, no keywords — a
 * branding value is interpolated into a stylesheet, and the only safe way to do that with untrusted
 * input is to accept a shape that cannot express anything but a colour.
 *
 * Typefaces are chosen from this list by key, and the stack is ours. Nothing accepts a font name or
 * a font file, so no client-facing page can be made to load one.
 *
 * WHERE:
 * `lib/db/schema.ts` types the stored columns from it; `lib/data/branding.ts` validates a
 * submission against it; the branding settings form renders the options from it; the client-facing
 * quote and contract pages turn a snapshot into CSS custom properties with it.
 */

/**
 * The supported typefaces. Each is a self-contained stack of families a browser already has —
 * PRODUCT.md forbids font uploads, and loading a webfont would mean a client-facing page fetching
 * from somewhere else.
 */
export const BRAND_TYPOGRAPHIES = {
  sans: {
    label: "Sans",
    stack: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
  },
  serif: {
    label: "Serif",
    stack: "ui-serif, Georgia, Cambria, 'Times New Roman', Times, serif",
  },
  mono: {
    label: "Monospace",
    stack: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
  },
} as const;

export type BrandTypography = keyof typeof BRAND_TYPOGRAPHIES;

export const BRAND_TYPOGRAPHY_CODES = Object.keys(BRAND_TYPOGRAPHIES) as BrandTypography[];

export function isBrandTypography(value: unknown): value is BrandTypography {
  return typeof value === "string" && value in BRAND_TYPOGRAPHIES;
}

/** A six-digit hex colour, and nothing else. The shape *is* the safety property. */
const COLOR_PATTERN = /^#[0-9a-f]{6}$/;

export function isBrandColor(value: string): boolean {
  return COLOR_PATTERN.test(value);
}

/** Normalizes a submitted colour before validating, so `#AABBCC` and `#aabbcc` are one value. */
export function normalizeBrandColor(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * What every workspace starts with, and what a document falls back to if it was sent before
 * branding existed. Deliberately plain: a freelancer who never opens the settings page still gets
 * a coherent document.
 */
export const DEFAULT_BRAND_PRIMARY_COLOR = "#18181b";
export const DEFAULT_BRAND_ACCENT_COLOR = "#4f46e5";
export const DEFAULT_BRAND_TYPOGRAPHY: BrandTypography = "sans";

/**
 * The presentation a client-facing document is rendered with: a snapshot when the document has
 * one, the workspace's current settings while it is still a draft.
 *
 * `logoUrl` is a route, never a storage path — the caller decides which credential opens it.
 */
export type BrandPresentation = {
  name: string;
  logoUrl: string | null;
  primaryColor: string;
  accentColor: string;
  typography: BrandTypography;
};

/**
 * Black or white, whichever stays legible on a given brand colour.
 *
 * The accent is used as a *background* on client-facing documents, and a freelancer may choose any
 * hex triplet — including a pale one, on which fixed white text disappears. This is the sRGB
 * relative luminance from WCAG 2, compared against the threshold where white and black swap places
 * for contrast, so the text colour follows the colour someone actually picked rather than assuming
 * it is dark.
 */
export function readableTextColor(hex: string): string {
  if (!isBrandColor(hex)) return "#ffffff";

  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };

  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.179 ? "#000000" : "#ffffff";
}

/**
 * The CSS custom properties a branded page sets.
 *
 * Every value here has been through this module's validation, which is what makes interpolating
 * them into a `style` attribute safe: a colour that reached this point cannot contain anything but
 * `#` and six hex digits, and the font stack is one of ours rather than anything submitted.
 */
export function brandStyle(brand: BrandPresentation): Record<string, string> {
  const accent = isBrandColor(brand.accentColor)
    ? brand.accentColor
    : DEFAULT_BRAND_ACCENT_COLOR;

  return {
    "--brand-primary": isBrandColor(brand.primaryColor)
      ? brand.primaryColor
      : DEFAULT_BRAND_PRIMARY_COLOR,
    "--brand-accent": accent,
    // Derived, so text on the accent stays readable whatever colour was chosen.
    "--brand-on-accent": readableTextColor(accent),
    "--brand-font": BRAND_TYPOGRAPHIES[brand.typography].stack,
  };
}
