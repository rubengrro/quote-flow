/**
 * SOT: timezone, workspace timezone, calendar date, local day, IANA
 *
 * WHAT:
 * What counts as a valid timezone, and how a *calendar date* in that timezone becomes the absolute
 * instants the database stores.
 *
 * WHY:
 * QuoteFlow has two kinds of time and they must not be confused. An event — sent, signed, closed —
 * is an instant, stored as one, and never reinterpreted. A *date* the freelancer picks — "valid
 * until the 31st", "this link expires on the 5th", "this week" — is a calendar day from where they
 * are sitting, and it only becomes an instant once you know which timezone that is.
 *
 * Every place that turns a `YYYY-MM-DD` into a moment goes through here, so a quote's validity, a
 * share's expiry, and the dashboard's week cannot each pick a different idea of when a day ends.
 *
 * There is no list of timezones in this file, and there must not be one. The runtime already knows
 * every IANA identifier through `Intl`, and a hand-maintained copy would be wrong the first time
 * the tz database changed. `isTimezone` asks the platform; nothing else is trusted.
 *
 * WHERE:
 * `lib/db/schema.ts` types `workspaces.timezone`; `lib/data/workspace-settings.ts` validates a
 * submission with `isTimezone`; quote validity, share expiry, and `lib/week.ts` convert dates with
 * `endOfLocalDay` and `startOfLocalDay`.
 */

/** What a workspace gets before anyone chooses: absolute time, and no surprises. */
export const DEFAULT_TIMEZONE = "UTC";

/**
 * Whether the runtime recognises this identifier.
 *
 * `Intl.DateTimeFormat` throws a `RangeError` for anything it cannot resolve, which is exactly the
 * check we want: a value that survives this can be used to format and to compute offsets, and one
 * that does not could not have been used for anything.
 */
export function isTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;

  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The identifiers to offer in a picker, from the platform rather than a maintained list. */
export function supportedTimezones(): string[] {
  const supported = Intl.supportedValuesOf?.("timeZone");
  return supported && supported.length > 0 ? [...supported] : [DEFAULT_TIMEZONE];
}

const PARTS_FORMAT_CACHE = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timezone: string): Intl.DateTimeFormat {
  const cached = PARTS_FORMAT_CACHE.get(timezone);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  PARTS_FORMAT_CACHE.set(timezone, formatter);
  return formatter;
}

/** The wall-clock reading of an instant in a timezone, as numbers. */
export type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

export function localParts(instant: Date, timezone: string): LocalParts {
  const parts = partsFormatter(timezone).formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? "0");

  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
    minute: read("minute"),
    second: read("second"),
  };
}

/** How far the timezone is from UTC at a given instant, in milliseconds. */
function offsetAt(instant: Date, timezone: string): number {
  const local = localParts(instant, timezone);
  const asUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second,
    instant.getUTCMilliseconds(),
  );

  return asUtc - instant.getTime();
}

/**
 * The instant at which a given wall-clock time occurs in a timezone.
 *
 * Offsets depend on the instant, and the instant is what we are solving for, so this guesses once
 * and corrects: take the naive UTC reading, find the offset near it, and re-check the offset at the
 * corrected instant. Two passes settle every ordinary case including a DST boundary; the rare
 * ambiguous hour resolves to one side rather than throwing, which is the right behaviour for a
 * date a freelancer picked out of a calendar.
 */
export function instantFromLocal(
  parts: LocalParts & { millisecond?: number },
  timezone: string,
): Date {
  const naive = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    parts.millisecond ?? 0,
  );

  const firstGuess = new Date(naive - offsetAt(new Date(naive), timezone));
  return new Date(naive - offsetAt(firstGuess, timezone));
}

/** `YYYY-MM-DD`, and nothing else. A date is a date; it carries no time and no zone. */
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export type CalendarDate = { year: number; month: number; day: number };

/**
 * Reads a calendar date, or null.
 *
 * The round-trip check is what rejects `2026-02-31`: JavaScript happily rolls it into March, and a
 * date the freelancer did not pick must not silently become one they did not mean.
 */
export function parseCalendarDate(raw: string): CalendarDate | null {
  const match = DATE_PATTERN.exec(raw);
  if (!match) return null;

  const [, yearRaw, monthRaw, dayRaw] = match;
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);

  const rolled = new Date(Date.UTC(year, month - 1, day));
  if (
    rolled.getUTCFullYear() !== year ||
    rolled.getUTCMonth() + 1 !== month ||
    rolled.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

/** Midnight at the start of that calendar day, in the workspace's timezone. */
export function startOfLocalDay(date: CalendarDate, timezone: string): Date {
  return instantFromLocal({ ...date, hour: 0, minute: 0, second: 0 }, timezone);
}

/**
 * The last instant of that calendar day, in the workspace's timezone.
 *
 * "Valid until the 31st" means the whole of the 31st where the freelancer is — this is the moment
 * that stops being true. Stored as the absolute instant it resolves to, so no consumer has to know
 * about timezones to compare against it.
 */
export function endOfLocalDay(date: CalendarDate, timezone: string): Date {
  return instantFromLocal(
    { ...date, hour: 23, minute: 59, second: 59, millisecond: 999 },
    timezone,
  );
}

/** The calendar date an instant falls on, in the workspace's timezone. */
export function localDateOf(instant: Date, timezone: string): CalendarDate {
  const parts = localParts(instant, timezone);
  return { year: parts.year, month: parts.month, day: parts.day };
}

/** `YYYY-MM-DD`, for a URL or a date input. */
export function formatCalendarDate(date: CalendarDate): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

/** The weekday of a calendar date, 0 = Monday, so a week can start where the product says. */
export function mondayBasedWeekday(date: CalendarDate): number {
  const utc = new Date(Date.UTC(date.year, date.month - 1, date.day));
  return (utc.getUTCDay() + 6) % 7;
}

/** The calendar date `days` after this one. Calendar arithmetic, not clock arithmetic. */
export function addCalendarDays(date: CalendarDate, days: number): CalendarDate {
  const utc = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
  };
}

const DISPLAY_FORMAT_CACHE = new Map<string, Intl.DateTimeFormat>();

function displayFormatter(timezone: string, withTime: boolean): Intl.DateTimeFormat {
  const key = `${withTime ? "t" : "d"}:${timezone}`;
  const cached = DISPLAY_FORMAT_CACHE.get(key);
  if (cached) return cached;

  const formatter = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    dateStyle: "medium",
    ...(withTime ? { timeStyle: "short" as const } : {}),
  });

  DISPLAY_FORMAT_CACHE.set(key, formatter);
  return formatter;
}

/**
 * A stored instant, read back as the day it is in the workspace's timezone.
 *
 * The reverse of `endOfLocalDay`: "valid until the 31st" was stored as the last instant of the
 * 31st where the freelancer is, and only that timezone reads it back as the 31st. Formatting it
 * anywhere else — the server's zone, the viewer's — can show the wrong day, which for a validity
 * date or a link expiry is a commercial statement that is simply untrue. Every surface that shows
 * a date goes through here, including the client-facing pages and the generated PDFs, so a quote
 * cannot say one day on screen and another on paper.
 */
export function formatDate(instant: Date, timezone: string): string {
  return displayFormatter(timezone, false).format(instant);
}

/** The same, for an event whose time of day matters — an activity entry, a notification. */
export function formatDateTime(instant: Date, timezone: string): string {
  return displayFormatter(timezone, true).format(instant);
}
