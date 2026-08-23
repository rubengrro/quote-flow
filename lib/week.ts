/**
 * SOT: reporting period, week, dashboard period, period navigation
 *
 * WHAT:
 * The one reporting period the product has: a calendar week, starting Monday, in the workspace's
 * own timezone.
 *
 * WHY:
 * PRODUCT.md §8 asks the freelancer to navigate reporting periods and update KPIs against them.
 * Every metric that is "during the period" compares a stored timestamp to these two boundaries, so
 * a second idea of where a week starts would quietly put the same event in two different weeks.
 *
 * A week is a *calendar* week in the workspace's own timezone (`lib/timezone.ts`), resolved to the
 * two absolute instants that bound it. Monday, because that is what a working week means in the
 * commercial contexts PRODUCT.md describes.
 *
 * The boundaries move with the timezone; the events do not. Nothing here reinterprets a stored
 * instant — a week is a window, and comparing an instant to it is the same comparison it always
 * was.
 *
 * WHERE:
 * `lib/data/dashboard.ts` bounds every period query with it; the dashboard route parses `?week=`
 * with `parseWeekStart` and links to the neighbouring weeks with `shiftWeek`.
 */
import {
  addCalendarDays,
  formatCalendarDate,
  localDateOf,
  mondayBasedWeekday,
  parseCalendarDate,
  startOfLocalDay,
  type CalendarDate,
} from "./timezone";

/**
 * A half-open interval: `[start, end)`, so an instant belongs to exactly one week. `startDate` is
 * the Monday it represents, kept so navigation is calendar arithmetic rather than adding 168 hours
 * — a week containing a DST change is not seven times twenty-four.
 */
export type Week = { start: Date; end: Date; startDate: CalendarDate };

function weekFromMonday(monday: CalendarDate, timezone: string): Week {
  return {
    start: startOfLocalDay(monday, timezone),
    end: startOfLocalDay(addCalendarDays(monday, 7), timezone),
    startDate: monday,
  };
}

/** The Monday of the local week containing this instant. */
export function startOfWeek(instant: Date, timezone: string): CalendarDate {
  const today = localDateOf(instant, timezone);
  return addCalendarDays(today, -mondayBasedWeekday(today));
}

export function weekOf(instant: Date, timezone: string): Week {
  return weekFromMonday(startOfWeek(instant, timezone), timezone);
}

/** The week `offset` weeks away — negative for earlier, positive for later. */
export function shiftWeek(week: Week, offset: number, timezone: string): Week {
  return weekFromMonday(addCalendarDays(week.startDate, offset * 7), timezone);
}

/** How a week travels in a URL: the date of its Monday. */
export function formatWeekStart(week: Week): string {
  return formatCalendarDate(week.startDate);
}

/**
 * Reads a week from `?week=YYYY-MM-DD`.
 *
 * Anything unparseable is not an error — it is simply not a period, and the caller falls back to
 * the current week. A URL parameter decides which week is *shown*, never which workspace's data is
 * read, and never which timezone it is read in.
 */
export function parseWeekStart(
  value: string | string[] | undefined,
  timezone: string,
): Week | null {
  if (typeof value !== "string") return null;

  const date = parseCalendarDate(value);
  if (!date) return null;

  return weekFromMonday(addCalendarDays(date, -mondayBasedWeekday(date)), timezone);
}

/** Whether an instant falls in the week. Half-open, so midnight Monday starts the new week. */
export function isWithinWeek(instant: Date, week: Week): boolean {
  return instant.getTime() >= week.start.getTime() && instant.getTime() < week.end.getTime();
}
