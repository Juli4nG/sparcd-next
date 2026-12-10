import type { Bucket, Species } from '@sparcd/bucket';
import { speciesKey } from '../data/tags';

/**
 * A person's own keys, `keys.json` in their bucket (FORMAT.md), so they follow them to any computer.
 * Species are named by species key. `numbers[i]` is what key i + 1 keeps; null is a key still free.
 * `letters` are their own letter keys over the lab's; null turns one of the lab's off.
 */
export type SavedKeys = { numbers: (string | null)[]; letters: Record<string, string | null> };

const KEYS_FILE = 'keys.json';

/** Null when the person has no keys of their own yet. */
export const readKeys = (bucket: Bucket): Promise<SavedKeys | null> => bucket.getCached(KEYS_FILE, (text) => JSON.parse(text) as SavedKeys);

export const writeKeys = (bucket: Bucket, keys: SavedKeys): Promise<void> => bucket.putCached(KEYS_FILE, JSON.stringify(keys), keys);

/** One letter, lower-cased. Digits and / are left out, since those keys pick a favourite or open the filter. */
const isLetter = (key: string) => /^\p{L}$/u.test(key);

/**
 * The letter keys, lower-cased: the lab's (a species whose keyBinding is one letter, whatever the case; the first
 * species wins a shared letter), then the person's own on top.
 */
export function letterKeys(species: Species[], own: SavedKeys['letters'] = {}): Map<string, Species> {
  const keys = new Map<string, Species>();
  for (const s of species) {
    const key = s.keyBinding?.toLowerCase();
    if (key && isLetter(key) && !keys.has(key)) keys.set(key, s);
  }
  const byKey = new Map(species.map((s) => [speciesKey(s), s]));
  for (const [letter, key] of Object.entries(own)) {
    const s = key === null ? undefined : byKey.get(key);
    if (s) keys.set(letter, s);
    else keys.delete(letter);
  }
  return keys;
}

/** The key to show for a species, upper-case: the first letter that tags it, or null when none does. */
export const letterOf = (s: Species, keys: Map<string, Species>): string | null => {
  let first: string | null = null;
  for (const [key, to] of keys) if (to === s && (first === null || key < first)) first = key;
  return first?.toUpperCase() ?? null;
};

/** The letters the Keys panel lists: A to Z, and any other letter the lab uses. */
export const panelLetters = (lab: Map<string, Species>): string[] =>
  [...new Set([...'abcdefghijklmnopqrstuvwxyz', ...lab.keys()])].sort((a, b) => a.localeCompare(b));
