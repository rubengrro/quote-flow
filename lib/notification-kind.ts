/**
 * SOT: notification kind, client activity, freelancer attention
 *
 * WHAT:
 * The client actions worth telling a freelancer about, how each reads in a sentence, and which
 * part of the deal each one points at.
 *
 * WHY:
 * PRODUCT.md §5 defines a notification as "an event requiring or potentially benefiting from the
 * freelancer's attention", and §8 asks the product to notify of *meaningful client actions*. That
 * is a short, deliberate list — accepting, rejecting, asking for changes, signing, returning a
 * signed copy — and not a log of everything that happens. Keeping it here means the stored column
 * type, the wording, and the link a notification opens all derive from one definition.
 *
 * A notification is never authoritative. The quote version's status is what a quote *is*; this
 * says only that something happened and when. Nothing in the product may branch on a notification.
 *
 * WHERE:
 * `lib/db/schema.ts` types `notifications.kind`; `lib/data/notifications.ts` renders the message
 * and the destination from it; the quote and contract client boundaries name a kind when they
 * record one.
 */

/**
 * `verb` completes the sentence "<client> …", so a message reads as the client's own action.
 * `target` is which of the deal's documents the freelancer should be taken to — the route itself
 * is built from stored ids, never from anything a client sent.
 */
export const NOTIFICATION_KINDS = {
  quote_accepted: { verb: "accepted the quote", target: "quote" },
  quote_rejected: { verb: "declined the quote", target: "quote" },
  quote_changes_requested: { verb: "asked for changes to the quote", target: "quote" },
  contract_changes_requested: { verb: "asked for changes to the contract", target: "contract" },
  contract_signed: { verb: "signed the contract", target: "contract" },
  contract_document_returned: { verb: "returned a signed contract", target: "contract" },
} as const;

export type NotificationKind = keyof typeof NOTIFICATION_KINDS;

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === "string" && value in NOTIFICATION_KINDS;
}

/** The sentence a freelancer reads. The subject is the client, snapshotted when it happened. */
export function notificationMessage(kind: NotificationKind, subject: string): string {
  return `${subject} ${NOTIFICATION_KINDS[kind].verb}`;
}

/**
 * Where clicking it goes.
 *
 * Built here from the deal id the notification stored and the kind's own target, so a destination
 * is always an internal route this application owns. No URL is ever stored, which is what makes an
 * external or `javascript:` destination impossible rather than merely filtered.
 */
export function notificationHref(kind: NotificationKind, dealId: string) {
  // The return type is inferred as the two literal shapes below, which is what lets `typedRoutes`
  // check the destination against routes that actually exist.
  return NOTIFICATION_KINDS[kind].target === "quote"
    ? (`/deals/${dealId}/quote` as const)
    : (`/deals/${dealId}/contract` as const);
}
