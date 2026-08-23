/**
 * The dashboard runs several aggregate queries before it can render anything, so it is the one
 * page where the wait is worth showing.
 *
 * The boundary is on this segment rather than on the whole workspace on purpose: a `loading.tsx`
 * above a route makes it stream, and a streamed response has already sent its status line by the
 * time `notFound()` runs. Every page that resolves an id from the URL must be able to answer 404,
 * so those keep no loading boundary.
 */
export default function DashboardLoading() {
  return (
    <div className="animate-pulse" aria-hidden="true">
      <div className="mb-6 h-6 w-40 rounded bg-zinc-200 dark:bg-zinc-800" />
      <div className="mb-6 grid grid-cols-1 gap-px overflow-hidden rounded-lg bg-zinc-200 sm:grid-cols-2 lg:grid-cols-3 dark:bg-zinc-800">
        {Array.from({ length: 9 }, (_, index) => (
          <div key={index} className="h-24 bg-zinc-50 dark:bg-zinc-900" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="h-40 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
        <div className="h-40 rounded-lg bg-zinc-200 dark:bg-zinc-800" />
      </div>
      <span className="sr-only">Loading the dashboard…</span>
    </div>
  );
}
