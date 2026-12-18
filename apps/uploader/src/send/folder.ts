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
  const site = sites
    .filter((s) => name.startsWith(s.locationID.toLowerCase()) && endsID(name.slice(s.locationID.length)))
    .sort((a, b) => b.locationID.length - a.locationID.length)[0];
  const rest = site ? name.slice(site.locationID.length) : name;
  const usual = /^(?:[^_]+)?_(\d{2})\.(\d{2})\.(\d{2})(?:_|\.|$)/.exec(rest);
  if (usual) return { site, date: pastDay(usual[3], usual[1], usual[2]) };
  const found = [...rest.matchAll(new RegExp(`(?:^|[^a-z0-9])(?=${DATE})`, 'g'))].map((m) => pastDay(m[4], m[1], m[3])).filter((d) => d !== undefined);
  // Numbers beside the date can make a second one, as in "1-05-12-26". Which is the card's is then anyone's guess.
  return { site, date: found.length === 1 ? found[0] : undefined };
}

const DATE = String.raw`(\d{1,2})([._ -])(\d{1,2})\2(\d{4}|\d{2})(?![a-z0-9])`;

/** Whether a Site ID is over where `rest` begins: WHE190 isn't WHE19, and WHE19-B is a site of its own. */
const endsID = (rest: string) => !/^[a-z0-9]/.test(rest) && (!/^-[a-z0-9]/.test(rest) || new RegExp(`^-${DATE}`).test(rest));

/** The day as stored, unless it's still to come or doesn't exist: Date would roll 02.31 into March. */
function pastDay(year: string, month: string, day: string): string | undefined {
  const iso = `${year.padStart(4, '20')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  const d = new Date(`${iso}T12:00:00`);
  return !Number.isNaN(d.getTime()) && isoDay(d) === iso && iso <= daysAgo(0) ? iso : undefined;
}
