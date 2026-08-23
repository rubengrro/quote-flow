import "server-only";

import { randomUUID } from "node:crypto";

import { and, count, desc, eq, isNull } from "drizzle-orm";

import { db } from "../db";
import { notifications, type Notification } from "../db/schema";
import {
  notificationHref,
  notificationMessage,
  type NotificationKind,
} from "../notification-kind";

/** What a client action needs to say to record one. Every field comes from resolved server state. */
export type NotificationEvent = {
  workspaceId: string;
  kind: NotificationKind;
  /** The client's name as it stands now, snapshotted for display. */
  subject: string;
  dealId: string;
  /** The id of the row that caused it — what makes a retry produce one notification, not two. */
  sourceId: string;
  createdAt: Date;
};

/**
 * The row a client action inserts, built here so both boundaries record one the same way.
 *
 * Deliberately a *value builder*, not a dispatcher: there is no bus, no queue, no listener, and no
 * inversion of control. Each action inserts this inside the transaction it is already running, so
 * a notification exists exactly when the event it describes does — and never when that action is
 * refused or rolled back.
 *
 * The workspace is a parameter because the caller has already resolved it from the share and the
 * document. Nothing a client sends reaches this.
 */
export function notificationValues(event: NotificationEvent): Notification {
  return {
    id: randomUUID(),
    workspaceId: event.workspaceId,
    kind: event.kind,
    subject: event.subject,
    dealId: event.dealId,
    sourceId: event.sourceId,
    createdAt: event.createdAt,
    readAt: null,
  };
}

/** One notification as the workspace reads it: the sentence, when, whether read, and where to go. */
export type NotificationSummary = {
  id: string;
  message: string;
  href: ReturnType<typeof notificationHref>;
  createdAt: Date;
  read: boolean;
};

function toSummary(row: Notification): NotificationSummary {
  return {
    id: row.id,
    // Rendered from the kind's own wording plus the stored subject, so the text is derived rather
    // than being a second copy of what happened.
    message: notificationMessage(row.kind, row.subject),
    // Built from stored ids and the kind. No URL was ever stored, so none can be arbitrary.
    href: notificationHref(row.kind, row.dealId),
    createdAt: row.createdAt,
    read: row.readAt !== null,
  };
}

/** Newest first, scoped to the workspace like every owned read. */
export async function listNotifications(
  workspaceId: string,
  limit = 50,
): Promise<NotificationSummary[]> {
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.workspaceId, workspaceId))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);

  return rows.map(toSummary);
}

/** What the indicator shows. Zero for a workspace with nothing waiting. */
export async function countUnreadNotifications(workspaceId: string): Promise<number> {
  const row = (
    await db
      .select({ unread: count() })
      .from(notifications)
      .where(
        and(eq(notifications.workspaceId, workspaceId), isNull(notifications.readAt)),
      )
  ).at(0);

  return row?.unread ?? 0;
}

/**
 * Marks one notification read.
 *
 * The id arrived from a form, so it is matched against the workspace as well: another workspace's
 * id updates nothing, and the caller cannot tell whether it existed. Read state is the only thing
 * this writes — the deal, the quote, and the contract are untouched.
 *
 * Already-read is success: the freelancer asked for it to be read, and it is.
 */
export async function markNotificationRead(
  workspaceId: string,
  notificationId: string,
  now: Date = new Date(),
): Promise<{ ok: true } | { ok: false; reason: "unknown-notification" }> {
  const updated = await db
    .update(notifications)
    .set({ readAt: now })
    .where(
      and(
        eq(notifications.workspaceId, workspaceId),
        eq(notifications.id, notificationId),
        isNull(notifications.readAt),
      ),
    )
    .returning({ id: notifications.id });

  if (updated.length > 0) return { ok: true };

  // Nothing was updated: either it is already read, or it is not this workspace's to read.
  const existing = (
    await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(eq(notifications.workspaceId, workspaceId), eq(notifications.id, notificationId)),
      )
      .limit(1)
  ).at(0);

  return existing ? { ok: true } : { ok: false, reason: "unknown-notification" };
}

/** Marks everything currently unread in *this* workspace read. Never reaches another's. */
export async function markAllNotificationsRead(
  workspaceId: string,
  now: Date = new Date(),
): Promise<{ ok: true; count: number }> {
  const updated = await db
    .update(notifications)
    .set({ readAt: now })
    .where(and(eq(notifications.workspaceId, workspaceId), isNull(notifications.readAt)))
    .returning({ id: notifications.id });

  return { ok: true, count: updated.length };
}
