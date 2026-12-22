// Capture times are the camera's own wall clock. Dates, years, months and
// hours come straight from the timestamp text, never through a UTC
// conversion, so a photo taken at 23:30 stays on its own day.

export type LocalTime = {
  date: string; // YYYY-MM-DD
  day: number; // days since 1970-01-01, for fast range checks
  year: number;
  month: number; // 1-12
  hour: number | null; // null when the text carries a date only
  /** Sorts in camera-clock order; see `localTimeKey`. */
  key: number;
  /** Seconds since 1970-01-01 on the camera's wall clock, for gaps between photos. */
  clock: number;
};

const DAY_MS = 86_400_000;

export function dayNumber(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / DAY_MS;
}

const dates = new Map<number, string>();

/** The `YYYY-MM-DD` of a day number. */
export function dateOf(day: number): string {
  let date = dates.get(day);
  if (!date) dates.set(day, (date = new Date(day * DAY_MS).toISOString().slice(0, 10)));
  return date;
}

/** The first and last day of some photos as dates; nulls from Infinity and -Infinity, when none has a readable one. */
export const spanOf = (first: number, last: number): [first: string | null, last: string | null] => (first <= last ? [dateOf(first), dateOf(last)] : [null, null]);

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isLeap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);

/** Days since 1970-01-01 in the Gregorian calendar (Howard Hinnant's days_from_civil), for years from 0 on. */
function daysFromCivil(year: number, month: number, day: number): number {
  // Years start in March, so a leap day is the last day of one.
  const y = month > 2 ? year : year - 1;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const dayOfYear = Math.floor((153 * (month > 2 ? month - 3 : month + 9) + 2) / 5) + day - 1;
  return era * 146_097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear - 719_468;
}

const [DASH, COLON, DOT, PLUS, SPACE, T, Z] = [...'-:.+ TZ'].map((c) => c.charCodeAt(0));

const isDigit = (code: number) => code >= 48 && code <= 57;

/** The two digits at `at` as a number up to `max`, or -1. */
function two(text: string, at: number, max: number): number {
  const a = text.charCodeAt(at);
  const b = text.charCodeAt(at + 1);
  if (!isDigit(a) || !isDigit(b)) return -1;
  const n = (a - 48) * 10 + b - 48;
  return n <= max ? n : -1;
}

/** Whether the text ends at `at`, or with a Z or ±hh:mm offset there. */
function endsAt(text: string, at: number): boolean {
  if (text.length === at) return true;
  const c = text.charCodeAt(at);
  if (c === Z) return text.length === at + 1;
  return (c === PLUS || c === DASH) && text.length === at + 6 && two(text, at + 1, 23) >= 0 && text.charCodeAt(at + 3) === COLON && two(text, at + 4, 59) >= 0;
}

/**
 * The wall-clock fields of a timestamp, or null when it doesn't parse. The
 * whole text must match: a date, optionally a time (seconds and a fraction
 * optional) with an optional Z or ±hh:mm offset. The offset is never applied.
 * Read by character code, as a regex and a Date for each of half a million
 * photos made up much of the model's build.
 */
export function parseLocalTimestamp(timestamp: string): LocalTime | null {
  const text = timestamp.trim();
  const century = two(text, 0, 99);
  const yearOfCentury = two(text, 2, 99);
  const month = two(text, 5, 12);
  const dayOfMonth = two(text, 8, 31);
  // Years before 100 are a camera's unset clock, not a date.
  if (century < 1 || yearOfCentury < 0 || month < 1 || dayOfMonth < 1) return null;
  if (text.charCodeAt(4) !== DASH || text.charCodeAt(7) !== DASH) return null;
  const year = century * 100 + yearOfCentury;
  if (dayOfMonth > MONTH_DAYS[month - 1] && !(month === 2 && dayOfMonth === 29 && isLeap(year))) return null;

  let hour: number | null = null;
  let minute = 0;
  let second = 0;
  // 0 for a date alone, 1 with minutes, 2 with seconds.
  let detail = 0;
  if (text.length > 10) {
    const separator = text.charCodeAt(10);
    if ((separator !== T && separator !== SPACE) || text.charCodeAt(13) !== COLON) return null;
    hour = two(text, 11, 23);
    minute = two(text, 14, 59);
    if (hour < 0 || minute < 0) return null;
    detail = 1;
    let at = 16;
    if (text.charCodeAt(at) === COLON) {
      second = two(text, 17, 59);
      if (second < 0) return null;
      detail = 2;
      at = 19;
      if (text.charCodeAt(at) === DOT) {
        at++;
        if (!isDigit(text.charCodeAt(at))) return null;
        while (isDigit(text.charCodeAt(at))) at++;
      }
    }
    if (!endsAt(text, at)) return null;
  }

  const day = daysFromCivil(year, month, dayOfMonth);
  const h = hour ?? 0;
  const digits = ((((year * 100 + month) * 100 + dayOfMonth) * 100 + h) * 100 + minute) * 100 + second;
  return { date: text.slice(0, 10), day, year, month, hour, key: digits * 3 + detail, clock: day * 86_400 + h * 3600 + minute * 60 + second };
}

/**
 * A timestamp as one number in camera-clock order, for sorting: date, hour,
 * minute and second, then a date alone before one with minutes before one
 * with seconds. Null when it doesn't parse. Fractions and offsets are ignored,
 * as everywhere else.
 */
export function localTimeKey(timestamp: string): number | null {
  return parseLocalTimestamp(timestamp)?.key ?? null;
}

/** A stored timestamp as `YYYY-MM-DD HH:MM:SS`, 24-hour, with no locale AM/PM. */
export function formatTimestamp24(timestamp: string | null | undefined): string {
  return (timestamp ?? '').slice(0, 19).replace('T', ' ');
}
