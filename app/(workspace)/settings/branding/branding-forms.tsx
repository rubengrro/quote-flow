"use client";

import { useActionState } from "react";

import { FormError, FormNotice, SelectField, SubmitButton, TextField } from "@/components/form";
import { BRAND_TYPOGRAPHIES, BRAND_TYPOGRAPHY_CODES } from "@/lib/branding";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import { saveBrandingAction, uploadBrandLogoAction } from "./actions";

const TYPOGRAPHY_OPTIONS = BRAND_TYPOGRAPHY_CODES.map((code) => ({
  value: code,
  label: BRAND_TYPOGRAPHIES[code].label,
}));

/**
 * The whole of what a freelancer may customize: a name, two colours, and a typeface from a fixed
 * list. Deliberately not a design tool — PRODUCT.md keeps branding to supported options.
 */
export function BrandingForm({
  branding,
}: {
  branding: { name: string; primaryColor: string; accentColor: string; typography: string };
}) {
  const [state, action] = useActionState(saveBrandingAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />
      <FormNotice state={state} />

      <TextField
        name="name"
        label="Business name"
        defaultValue={branding.name}
        hint="Shown at the top of every quote and contract a client opens."
        error={state.fieldErrors?.name}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          name="primaryColor"
          label="Primary colour"
          type="color"
          defaultValue={branding.primaryColor}
          error={state.fieldErrors?.primaryColor}
        />
        <TextField
          name="accentColor"
          label="Accent colour"
          type="color"
          defaultValue={branding.accentColor}
          error={state.fieldErrors?.accentColor}
        />
      </div>

      <SelectField
        name="typography"
        label="Typeface"
        defaultValue={branding.typography}
        options={TYPOGRAPHY_OPTIONS}
        hint="One of the supported typefaces. Custom fonts are not supported."
        error={state.fieldErrors?.typography}
      />

      <SubmitButton>Save branding</SubmitButton>
    </form>
  );
}

/** The logo upload, kept separate so saving a colour never has to carry an image with it. */
export function BrandLogoForm({
  accept,
  supportedLabels,
  maxKilobytes,
}: {
  accept: string;
  supportedLabels: string;
  maxKilobytes: number;
}) {
  const [state, action] = useActionState(uploadBrandLogoAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <FormNotice state={state} />

      <div className="space-y-1.5">
        <label htmlFor="logo" className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Logo
        </label>
        <input
          id="logo"
          name="logo"
          type="file"
          accept={accept}
          aria-invalid={state.fieldErrors?.logo ? true : undefined}
          className="block w-full text-sm text-zinc-700 file:mr-3 file:rounded-md file:border file:border-zinc-300 file:bg-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-zinc-700 dark:text-zinc-300 dark:file:border-zinc-700 dark:file:bg-zinc-900 dark:file:text-zinc-300"
        />
        <p className="text-xs text-zinc-500">
          {supportedLabels}, up to {maxKilobytes}KB. Replacing it does not change documents you
          have already sent.
        </p>
        {state.fieldErrors?.logo ? (
          <p className="text-xs text-red-600 dark:text-red-400" role="alert">
            {state.fieldErrors.logo}
          </p>
        ) : null}
      </div>

      <SubmitButton>Upload logo</SubmitButton>
    </form>
  );
}
