import {
  MAX_LOGO_BYTES,
  SUPPORTED_LOGO_LABELS,
  SUPPORTED_LOGO_TYPES,
} from "@/lib/brand-logo";
import { DANGER_BUTTON } from "@/components/form";
import { BRAND_TYPOGRAPHIES, brandStyle } from "@/lib/branding";
import { getBranding } from "@/lib/data/branding";
import { requireWorkspace } from "@/lib/data/workspace";

import { clearBrandLogoAction } from "./actions";
import { BrandingForm, BrandLogoForm } from "./branding-forms";

const CARD = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900";

/**
 * The workspace's branding.
 *
 * One configuration per workspace, created with sensible defaults the first time this page is
 * opened. Everything here describes *future* documents: a quote or contract already sent carries
 * the branding it was presented with, and nothing on this page can reach it.
 */
export default async function BrandingSettingsPage() {
  const workspace = await requireWorkspace();
  const branding = await getBranding(workspace.id);

  const preview = {
    name: branding.name,
    logoUrl: branding.logoKey ? "/settings/branding/logo" : null,
    primaryColor: branding.primaryColor,
    accentColor: branding.accentColor,
    typography: branding.typography,
  };

  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Branding</h1>
      <p className="mt-1 mb-6 text-sm text-zinc-500">
        How your business appears on the quotes and contracts your clients open. Changes apply to
        documents you send from now on — anything already sent keeps the branding it was sent with.
      </p>

      <section className={`${CARD} mb-6`}>
        <h2 className="mb-4 text-sm font-medium text-zinc-900 dark:text-zinc-100">Identity</h2>
        <BrandingForm
          branding={{
            name: branding.name,
            primaryColor: branding.primaryColor,
            accentColor: branding.accentColor,
            typography: branding.typography,
          }}
        />
      </section>

      <section className={`${CARD} mb-6`}>
        {preview.logoUrl ? (
          <div className="mb-4 flex items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element -- served from a private route, not an optimizable asset */}
            <img
              src={preview.logoUrl}
              alt={`${branding.name} logo`}
              className="h-12 w-auto max-w-40 object-contain"
            />
            <form action={clearBrandLogoAction}>
              <button type="submit" className={DANGER_BUTTON}>
                Remove logo
              </button>
              <p className="mt-2 text-xs text-zinc-500">
                Documents already sent keep the logo they were sent with.
              </p>
            </form>
          </div>
        ) : null}

        <BrandLogoForm
          accept={SUPPORTED_LOGO_TYPES.join(",")}
          supportedLabels={SUPPORTED_LOGO_LABELS}
          maxKilobytes={MAX_LOGO_BYTES / 1024}
        />
      </section>

      <section className={CARD}>
        <h2 className="mb-3 text-sm font-medium text-zinc-900 dark:text-zinc-100">Preview</h2>
        <div
          style={brandStyle(preview)}
          className="rounded-md border border-zinc-200 p-4 dark:border-zinc-800"
        >
          <p
            className="text-base font-semibold"
            style={{ color: "var(--brand-primary)", fontFamily: "var(--brand-font)" }}
          >
            {branding.name}
          </p>
          <p
            className="mt-1 text-sm"
            style={{ color: "var(--brand-accent)", fontFamily: "var(--brand-font)" }}
          >
            Quote · {BRAND_TYPOGRAPHIES[branding.typography].label}
          </p>
        </div>
      </section>
    </div>
  );
}
