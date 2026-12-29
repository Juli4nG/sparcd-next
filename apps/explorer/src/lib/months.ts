// One month axis for the effort strip, the Activity column and its header:
// months count as `year * 12 + month - 1`, from the first month of the opened
// data to the last, so every strip lines up with every other.

import { applyFilters, type FilterState, type Model } from '@/data';

export type MonthAxis = { first: number; count: number };
/** Per month: [photos, untagged photos, matching photos]. */
export type MonthCounts = Map<number, [number, number, number]>;

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

export const monthIndex = (date: string): number => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
export const yearOf = (m: number): number => Math.floor(m / 12);
/** `2024-04` */
export const monthKey = (m: number): string => `${yearOf(m)}-${pad((m % 12) + 1)}`;
/** `Apr 2024` */
export const monthLabel = (m: number): string => `${MONTHS[m % 12]} ${yearOf(m)}`;

/** The span of the opened data, or null when no photo has a readable date. */
export function monthAxis(model: Model): MonthAxis | null {
  if (!model.dateSpan) return null;
  const first = monthIndex(model.dateSpan.first);
  return { first, count: monthIndex(model.dateSpan.last) - first + 1 };
}

/** The month of photo `i`, or null when its timestamp doesn't parse. */
export const monthOf = ({ photos }: Model, i: number): number | null => (photos.month[i] ? photos.year[i] * 12 + photos.month[i] - 1 : null);

/**
 * Camera effort per month: the `effort` photos, tagged and untagged, and how
 * many of them are in `match` (the photos a species filter or the tag switch
 * keeps, a subset of `effort`).
 */
export function countByMonth(model: Model, effort: number[], match: number[] = []): MonthCounts {
  const counts: MonthCounts = new Map();
  for (const i of effort) {
    const m = monthOf(model, i);
    if (m === null) continue;
    const c = counts.get(m) ?? [0, 0, 0];
    c[0]++;
    if (!model.photos.tagged[i]) c[1]++;
    counts.set(m, c);
  }
  for (const i of match) {
    const m = monthOf(model, i);
    if (m !== null) counts.get(m)![2]++;
  }
  return counts;
}

/** The camera-local dates a run of months covers, from its first day to its last. */
export function monthsToDates(a: number, b: number): { dateFrom: string; dateTo: string } {
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  const last = new Date(Date.UTC(yearOf(hi), (hi % 12) + 1, 0)).getUTCDate();
  return { dateFrom: `${monthKey(lo)}-01`, dateTo: `${monthKey(hi)}-${pad(last)}` };
}

/** A year pressed or let go. The From and To range goes, so the two never contradict each other. */
export function toggleYear(f: FilterState, year: number): FilterState {
  const years = f.years.includes(year) ? f.years.filter((y) => y !== year) : [...f.years, year].sort((a, b) => a - b);
  return { ...f, years, dateFrom: null, dateTo: null };
}

/** The first and last month of the picked years. */
const yearsSpan = (years: number[]): [number, number] => [Math.min(...years) * 12, Math.max(...years) * 12 + 11];

/**
 * A From or To month picked, or null to leave that end open. The years go,
 * and the range becomes what From and To showed with this end changed: an
 * end the years gave stays. The end picked keeps its month; an other end it
 * passes moves to meet it. From stays on its month's first day and To on its
 * last.
 */
export function enterDate(f: FilterState, end: 'from' | 'to', month: number | null): FilterState {
  const set = end === 'from' ? f.dateTo : f.dateFrom;
  let other = f.years.length ? yearsSpan(f.years)[end === 'from' ? 1 : 0] : set ? monthIndex(set) : null;
  if (month !== null && other !== null && (end === 'from' ? other < month : other > month)) other = month;
  const [from, to] = end === 'from' ? [month, other] : [other, month];
  return {
    ...f,
    dateFrom: from === null ? null : `${monthKey(from)}-01`,
    dateTo: to === null ? null : monthsToDates(to, to).dateTo,
    years: [],
    months: [],
  };
}

/** Lets the dates, years and months go, as the effort strip's Clear does. An hour picked in Charts stays. */
export const clearDates = (f: FilterState): FilterState => ({ ...f, dateFrom: null, dateTo: null, years: [], months: [] });

export type DatesOffer = {
  /** Per year: [photos, untagged photos]. */
  perYear: Map<number, [number, number]>;
  /** The years with photos, and any picked. */
  years: number[];
  /** The first and last month with photos; null when none has a date. */
  span: [number, number] | null;
  /** The months From and To show: the range set, else the picked years' first and last; null for an end left open. */
  from: number | null;
  to: number | null;
  /** Whether any photo passes the Dates filter as well; true while it is off. */
  matches: boolean;
};

/**
 * What the Dates picker offers, from the photos every other filter keeps. An
 * hour picked in Charts counts too, as it still does once a year is picked.
 */
export function datesOffered(model: Model, f: FilterState): DatesOffer {
  const perYear = new Map<number, [number, number]>();
  let first = Infinity;
  let last = -Infinity;
  for (const i of applyFilters(model, clearDates(f)).photos) {
    const m = monthOf(model, i);
    if (m === null) continue;
    const c = perYear.get(yearOf(m)) ?? [0, 0];
    c[0]++;
    if (!model.photos.tagged[i]) c[1]++;
    perYear.set(yearOf(m), c);
    first = Math.min(first, m);
    last = Math.max(last, m);
  }
  const picked = f.years.length ? yearsSpan(f.years) : null;
  const on = Boolean(f.years.length || f.dateFrom || f.dateTo);
  return {
    perYear,
    years: [...new Set([...perYear.keys(), ...f.years])].sort((a, b) => a - b),
    span: perYear.size ? [first, last] : null,
    from: f.dateFrom ? monthIndex(f.dateFrom) : (picked?.[0] ?? null),
    to: f.dateTo ? monthIndex(f.dateTo) : (picked?.[1] ?? null),
    matches: !on || (perYear.size > 0 && applyFilters(model, f).photos.length > 0),
  };
}

const listed = (items: string[]): string => (items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

/** What the Dates filter shows, in words: "Showing Mar 2024 to Jun 2025". */
export function datesWords(f: FilterState, offer: DatesOffer): string {
  const from = f.dateFrom && monthLabel(monthIndex(f.dateFrom));
  const to = f.dateTo && monthLabel(monthIndex(f.dateTo));
  const shown = f.years.length
    ? `Showing ${listed([...f.years].sort((a, b) => a - b).map(String))}`
    : from && to
      ? `Showing ${from === to ? from : `${from} to ${to}`}`
      : from
        ? `Showing ${from} and later`
        : to
          ? `Showing ${to} and earlier`
          : null;
  if (!offer.span) return shown ? `${shown}. No dated photos in view.` : 'No dated photos in view.';
  if (!shown) {
    const [a, b] = offer.span.map(monthLabel);
    return `Showing all dates, ${a === b ? a : `${a} to ${b}`}`;
  }
  return offer.matches ? shown : `${shown}. No photos in view are from these dates.`;
}

/** A date range as months on an axis: the months it touches, `none` when it misses the axis, null when no range is set. */
export type MonthRange = [number, number] | 'none' | null;

/** The months a date range touches, clamped to the axis. */
export function datesToMonths(from: string | null, to: string | null, axis: MonthAxis): MonthRange {
  if (!from && !to) return null;
  const end = axis.first + axis.count - 1;
  const lo = Math.max(axis.first, from ? monthIndex(from) : axis.first);
  const hi = Math.min(end, to ? monthIndex(to) : end);
  return lo <= hi ? [lo, hi] : 'none';
}

/** Whether a month survives the Dates filter's years, months and range (from `datesToMonths`). */
export function monthPasses(f: FilterState, m: number, range: MonthRange): boolean {
  if (range === 'none') return false;
  if (f.years.length && !f.years.includes(yearOf(m))) return false;
  if (f.months.length && !f.months.includes((m % 12) + 1)) return false;
  return !range || (m >= range[0] && m <= range[1]);
}

/** A year label on an axis: its month, `x` px from the axis start, and its text starting there or ending at the axis end. */
export type AxisTick = { month: number; year: number; x: number; anchor: 'start' | 'end' };

/** The least room, in px, from one year label's start to the next. */
export const TICK_GAP = 36;

/**
 * Year labels that fit an axis `width` px wide, at least `gap` px apart: the
 * first month and every January if they fit, else every 2nd or 5th year,
 * else only the first year and the last ("2013 … 2026"). The first label
 * always stays; a January that would crowd it goes, and a label too near the
 * end ends at the end.
 */
export function axisTicks(axis: MonthAxis, width: number, gap = TICK_GAP): AxisTick[] {
  const last = axis.first + axis.count - 1;
  const tick = (month: number, x: number): AxisTick => ({ month, year: yearOf(month), x, anchor: x + gap > width ? 'end' : 'start' });
  const first = tick(axis.first, 0);
  const left = (t: AxisTick) => (t.anchor === 'end' ? width - gap : t.x);
  for (const step of [1, 2, 5]) {
    const ticks = [first];
    for (let y = yearOf(axis.first) + 1; y <= yearOf(last); y++) {
      const x = ((y * 12 - axis.first) / axis.count) * width;
      if (y % step === 0 && x >= gap) ticks.push(tick(y * 12, x));
    }
    if (ticks.every((t, i) => i === 0 || left(t) >= left(ticks[i - 1]) + gap)) return ticks;
  }
  return yearOf(last) === yearOf(axis.first) || width < 2 * gap ? [first] : [first, { month: last, year: yearOf(last), x: width, anchor: 'end' }];
}

/** How dark a month's bar is, from 0.25 for the quietest to 1 for the busiest. */
export const monthShade = (photos: number, max: number): number => 0.25 + 0.75 * Math.sqrt(photos / Math.max(1, max));

/** A month bar's fill: busier months darker, and every one lighter while inner bars sit on top. */
export const barFill = (photos: number, max: number, behind: boolean): string =>
  `color-mix(in srgb, var(--accent) ${Math.round(monthShade(photos, max) * (behind ? 40 : 100))}%, var(--accentSoft))`;
