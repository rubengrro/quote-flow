"use client";

import { useActionState } from "react";

import { FormError, FormNotice, SelectField, SubmitButton } from "@/components/form";
import { CURRENCIES, CURRENCY_CODES } from "@/lib/currency";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import { saveWorkspaceSettingsAction } from "./actions";

const CURRENCY_OPTIONS = CURRENCY_CODES.map((code) => ({
  value: code,
  label: `${code} — ${CURRENCIES[code].label}`,
}));

/**
 * Two workspace-level preferences.
 *
 * The timezone list comes from the runtime rather than a maintained copy, so it is whatever the
 * platform's tz database currently knows.
 */
export function WorkspaceSettingsForm({
  settings,
  timezones,
}: {
  settings: { timezone: string; defaultCurrency: string };
  timezones: string[];
}) {
  const [state, action] = useActionState(saveWorkspaceSettingsAction, EMPTY_ACTION_STATE);

  return (
    <form action={action} className="space-y-5">
      <FormError state={state} />
      <FormNotice state={state} />

      <SelectField
        name="timezone"
        label="Timezone"
        defaultValue={settings.timezone}
        options={timezones.map((zone) => ({ value: zone, label: zone }))}
        hint="Decides what a date means: quote validity, link expiry, and the dashboard week. Times already recorded do not move."
        error={state.fieldErrors?.timezone}
      />

      <SelectField
        name="defaultCurrency"
        label="Default currency"
        defaultValue={settings.defaultCurrency}
        options={CURRENCY_OPTIONS}
        hint="Preselected when you create a deal, service, tax or fee, or template. Nothing that already exists changes."
        error={state.fieldErrors?.defaultCurrency}
      />

      <SubmitButton>Save settings</SubmitButton>
    </form>
  );
}
