// Number, date and coordinate text as the tables, summary and exports show it.
// Coordinates always pass through the display precision first.

import { formatDegrees, shownPosition, type Display, type PersonInfo, type Position } from '@/data';

export type { Display };

export const fmtN = (n: number): string => Math.round(n).toLocaleString('en-US');

export const plural = (n: number, one: string, many = `${one}s`): string => `${fmtN(n)} ${n === 1 ? one : many}`;

/**
 * The page's title: the one person's or collection's name, else the lab's,
 * and how many people when more than one. Old SPARC'd collections aren't people.
 */
export function pageTitle(people: PersonInfo[], lab: string): { title: string; more: string | null; old: string | null } {
  const next = people.filter((p) => !p.old).length;
  const old = people.length - next;
  return {
    title: people.length > 1 ? lab : people[0].name,
    more: next > 1 ? `${fmtN(next)} people` : null,
    old: old ? `+ ${plural(old, 'old collection')}` : null,
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2023-09-14` → `Sep 2023`. */
export const monthName = (date: string): string => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

/** `2023-09-04` → `4 Sep 2023`. */
export const dayName = (date: string): string => `${Number(date.slice(8, 10))} ${monthName(date)}`;

/** One position as a single cell: `12.500, -100.250` or `12N 500000 3468600`. */
export function formatPosition(pos: Position | null, d: Display): string {
  if (!pos) return '—';
  const s = shownPosition(pos, d);
  if (d.coords === 'utm') return `${s.zone} ${s.easting} ${s.northing}`;
  return `${formatDegrees(s.lat, s.precision)}, ${formatDegrees(s.lon, s.precision)}`;
}
