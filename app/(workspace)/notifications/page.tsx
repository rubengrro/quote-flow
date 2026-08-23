import Link from "next/link";

import { listNotifications } from "@/lib/data/notifications";
import { requireWorkspace } from "@/lib/data/workspace";
import { formatDateTime } from "@/lib/timezone";

import { markAllNotificationsReadAction, markNotificationReadAction } from "./actions";

/**
 * What clients have done, newest first.
 *
 * Each row is a record of something that happened, not a statement about what a document *is* — the
 * deal it links to is where the current state lives. Following one opens that page; marking it read
 * changes nothing but this list.
 */
export default async function NotificationsPage() {
  const workspace = await requireWorkspace();
  const notifications = await listNotifications(workspace.id);
  const unread = notifications.filter((notification) => !notification.read).length;

  return (
    <>
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Notifications</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {notifications.length === 0
              ? "Nothing yet. Client actions on your quotes and contracts show up here."
              : `${unread} unread of ${notifications.length}.`}
          </p>
        </div>

        {unread > 0 ? (
          <form action={markAllNotificationsReadAction}>
            <button
              type="submit"
              className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Mark all read
            </button>
          </form>
        ) : null}
      </div>

      {notifications.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-6 py-12 text-center text-sm text-zinc-500 dark:border-zinc-700">
          When a client accepts a quote, asks for changes, or signs a contract, you will see it here.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          {notifications.map((notification) => (
            <li key={notification.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
              {notification.read ? null : (
                <span
                  aria-label="Unread"
                  className="h-2 w-2 shrink-0 rounded-full bg-zinc-900 dark:bg-zinc-100"
                />
              )}
              <Link
                href={notification.href}
                className={`text-sm ${
                  notification.read
                    ? "text-zinc-600 dark:text-zinc-400"
                    : "font-medium text-zinc-900 dark:text-zinc-100"
                }`}
              >
                {notification.message}
              </Link>
              <span className="text-xs text-zinc-500">
                {formatDateTime(notification.createdAt, workspace.timezone)}
              </span>

              {notification.read ? null : (
                <form action={markNotificationReadAction} className="ml-auto">
                  <input type="hidden" name="notificationId" value={notification.id} />
                  <button
                    type="submit"
                    className="rounded-md border border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Mark read
                  </button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
