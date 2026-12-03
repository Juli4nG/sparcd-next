// Number, date and coordinate text as the tables, summary and exports show it.
// Coordinates always pass through the display precision first.

import { formatDegrees, shownPosition, type Display, type Position } from '@/data';

export type { Display };

export const fmtN = (n: number): string => Math.round(n).toLocaleString('en-US');

export const plural = (n: number, one: string, many = `${one}s`): string => `${fmtN(n)} ${n === 1 ? one : many}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2023-09-14` → `Sep 2023`. */
export const monthName = (date: string): string => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

/** One position as a single cell: `12.500, -100.250` or `12N 500000 3468600`. */
export function formatPosition(pos: Position | null, d: Display): string {
  if (!pos) return '—';
  const s = shownPosition(pos, d);
  if (d.coords === 'utm') return `${s.zone} ${s.easting} ${s.northing}`;
  return `${formatDegrees(s.lat, s.precision)}, ${formatDegrees(s.lon, s.precision)}`;
}
