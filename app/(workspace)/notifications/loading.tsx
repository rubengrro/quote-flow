/** Same reasoning as the dashboard: a list page that resolves no id from the URL. */
export default function NotificationsLoading() {
  return (
    <div className="animate-pulse" aria-hidden="true">
      <div className="mb-6 h-6 w-40 rounded bg-zinc-200 dark:bg-zinc-800" />
      <div className="h-64 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
      <span className="sr-only">Loading notifications…</span>
    </div>
  );
}
