"use client";

import { useActionState } from "react";

import { FormError, SubmitButton, TextAreaField } from "@/components/form";
import { EMPTY_ACTION_STATE } from "@/lib/form-state";

import {
  acceptQuoteAction,
  rejectQuoteAction,
  requestQuoteChangesAction,
} from "./actions";

const CARD = "rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900";

const QUIET_BUTTON =
  "inline-flex items-center justify-center rounded-md border border-zinc-300 px-4 py-2 text-sm " +
  "font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 " +
  "dark:text-zinc-300 dark:hover:bg-zinc-800";

/**
 * The three decisions, each its own form posting to its own action — nothing here tells the
 * server *what* is being decided or *which* quote it applies to beyond the share token the
 * client already holds. Everything else is re-derived server-side.
 *
 * `summary` states exactly what is being confirmed (this version, this total), which PRODUCT.md
 * requires of a consequential client action.
 */
export function QuoteDecisionForms({ token, summary }: { token: string; summary: string }) {
  const [acceptState, accept] = useActionState(acceptQuoteAction, EMPTY_ACTION_STATE);
  const [rejectState, reject] = useActionState(rejectQuoteAction, EMPTY_ACTION_STATE);
  const [changesState, requestChanges] = useActionState(
    requestQuoteChangesAction,
    EMPTY_ACTION_STATE,
  );

  return (
    <section className={`${CARD} space-y-4`}>
      <div>
        <h2 className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Your decision</h2>
        <p className="mt-1 text-sm text-zinc-500">{summary}</p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <form action={accept}>
          <input type="hidden" name="token" value={token} />
          <SubmitButton>Accept quote</SubmitButton>
        </form>

        <form action={reject}>
          <input type="hidden" name="token" value={token} />
          <button type="submit" className={QUIET_BUTTON}>
            Decline
          </button>
        </form>
      </div>

      <FormError state={acceptState} />
      <FormError state={rejectState} />

      <form action={requestChanges} className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <FormError state={changesState} />
        <input type="hidden" name="token" value={token} />
        <TextAreaField
          name="message"
          label="Or ask for changes"
          rows={3}
          placeholder="Tell us what you would like changed."
          hint="Your message goes to the person who sent this quote. They will follow up with an updated version."
          error={changesState.fieldErrors?.message}
        />
        <button type="submit" className={QUIET_BUTTON}>
          Request changes
        </button>
      </form>
    </section>
  );
}
