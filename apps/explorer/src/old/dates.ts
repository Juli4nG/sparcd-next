// The dates old SPARC'd data is read for: the dialog's presets, and whether
// the Dates filter looks past them.

import { isoDate, type FilterState } from '@/data';

export type Preset = { label: string; from: string; to: string };

/** The last 12 months, then each of the last five calendar years, newest first. */
export function datePresets(today = new Date()): Preset[] {
  const year = today.getFullYear();
  const yearAgo = new Date(today);
  yearAgo.setFullYear(year - 1);
  const years = Array.from({ length: 5 }, (_, i) => String(year - i));
  return [{ label: 'Last 12 months', from: isoDate(yearAgo), to: isoDate(today) }, ...years.map((y) => ({ label: y, from: `${y}-01-01`, to: `${y}-12-31` }))];
}

/**
 * The Dates filter takes in days outside `from` to `to`, the dates old data
 * was read for. An open end reaches as far as the photos shown do.
 */
export function reachesPast(filters: FilterState, span: { first: string; last: string } | null, from: string, to: string): boolean {
  const { dateFrom, dateTo, years } = filters;
  if (!span || (!dateFrom && !dateTo && !years.length)) return false;
  const lows = [dateFrom, years.length ? `${Math.min(...years)}-01-01` : null].filter((d) => d !== null);
  const highs = [dateTo, years.length ? `${Math.max(...years)}-12-31` : null].filter((d) => d !== null);
  const low = lows.length ? lows.sort().at(-1)! : span.first;
  const high = highs.length ? highs.sort()[0] : span.last;
  return low < from || high > to;
}
