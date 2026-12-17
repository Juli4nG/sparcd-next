// Number, date and coordinate text as the tables, summary and exports show it.
// Coordinates always pass through the display precision first.

import { formatDegrees, shownPosition, type Display, type PersonInfo, type Position } from '@/data';

export type { Display };

export const fmtN = (n: number): string => Math.round(n).toLocaleString('en-US');

export const plural = (n: number, one: string, many = `${one}s`): string => `${fmtN(n)} ${n === 1 ? one : many}`;

/** The viewer's name when the page shows only their own uploads; null when it shows the lab's. */
export const ownName = (people: PersonInfo[], viewer: string): string | null =>
  people.length === 1 && people[0].key === viewer ? people[0].name : null;

/**
 * The page's title: the viewer's name over their own uploads, else the lab's,
 * as for a helper or partner who has none, and how many people when more than
 * one. Old SPARC'd collections aren't people.
 */
export function pageTitle(people: PersonInfo[], lab: string, viewer: string): { title: string; more: string | null; old: string | null } {
  const next = people.filter((p) => !p.old).length;
  const old = people.length - next;
  return {
    title: ownName(people, viewer) ?? lab,
    more: next > 1 ? `${fmtN(next)} people` : null,
    old: old ? `+ ${plural(old, 'old collection')}` : null,
  };
}

/** What a row of people is called once old SPARC'd collections sit among them. */
export const whoLabel = (people: PersonInfo[]): string => (people.some((p) => p.old) ? 'Person or collection' : 'Person');

/** "3 people", or "1 person and 2 old collections" when some of them are old SPARC'd collections. */
export function whoCount(people: PersonInfo[], picked: number[] = people.map((_, i) => i)): string {
  const old = picked.filter((i) => people[i].old).length;
  const next = picked.length - old;
  if (!old) return plural(next, 'person', 'people');
  if (!next) return plural(old, 'old collection');
  return `${plural(next, 'person', 'people')} and ${plural(old, 'old collection')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2023-09-14` → `Sep 2023`. */
export const monthName = (date: string): string => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

/** `Sep 2023 to Nov 2023`, or `Sep 2023` when both fall in one month. */
export function monthSpan(first: string, last: string): string {
  const [a, b] = [monthName(first), monthName(last)];
  return a === b ? a : `${a} to ${b}`;
}

/** `2023-09-04` → `4 Sep 2023`. */
export const dayName = (date: string): string => `${Number(date.slice(8, 10))} ${monthName(date)}`;

/** One position as a single cell: `12.500, -100.250` or `12N 500000 3468600`. */
export function formatPosition(pos: Position | null, d: Display): string {
  if (!pos) return '—';
  const s = shownPosition(pos, d);
  if (d.coords === 'utm') return `${s.zone} ${s.easting} ${s.northing}`;
  return `${formatDegrees(s.lat, s.precision)}, ${formatDegrees(s.lon, s.precision)}`;
}
