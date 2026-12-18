import type { Site } from '@sparcd/bucket';
import type { CardFile } from './scan';

const pad = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 86_400_000));

/** The folder the photos came from: the first part of their path, when they sit in one. */
export function folderOf(card: CardFile[]): string {
  const first = card[0]?.path ?? '';
  return first.includes('/') ? first.slice(0, first.indexOf('/')) : '';
}

/**
 * Liz's folders read "WHE19_09.28.26_119.images": Site ID, the day the card came out (month first), photo count.
 * Real ones vary: "WHE19_9.8.26", "WHE19_09.28.2026", "WHE19.09.28.26", "WHE19 09-28-26", a word before the date.
 * So the site is the Site ID the name starts with, and the date is read from whatever follows it.
 */
export function guessFromFolder(folder: string, sites: Site[]): { site?: Site; date?: string } {
  const name = folder.toLowerCase();
  // The ID has to end there, so WHE190 isn't WHE19. The longest wins, so WHE19-B isn't WHE19 either.
  const site = sites
    .filter((s) => name.startsWith(s.locationID.toLowerCase()) && !/^[a-z0-9]/.test(name.slice(s.locationID.length)))
    .sort((a, b) => b.locationID.length - a.locationID.length)[0];
  const rest = site ? name.slice(site.locationID.length) : name;
  // Numbers beside the date can make a second one: "1-05-12-26" holds 2012-01-05 and 2026-05-12. The latest is the card's.
  const date = [...rest.matchAll(/(?:^|[^a-z0-9])(?=(\d{1,2})([._ -])(\d{1,2})\2(\d{4}|\d{2})(?!\d))/g)]
    .map(([, month, , day, year]) => `${year.padStart(4, '20')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`)
    .filter((d) => isDay(d) && d <= daysAgo(0))
    .sort()
    .pop();
  return { site, date };
}

/** False for 02.31, which Date would roll into March. */
function isDay(iso: string) {
  const d = new Date(`${iso}T12:00:00`);
  return !Number.isNaN(d.getTime()) && isoDay(d) === iso;
}
