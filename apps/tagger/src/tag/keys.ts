import type { Species } from '@sparcd/bucket';

/**
 * The lab's letter keys, lower-cased: a species whose keyBinding is one letter tags it, whatever the case.
 * A binding on a digit or / is left out, since those keys pick a favourite or open the filter. The first species wins a shared letter.
 */
export function letterKeys(species: Species[]): Map<string, Species> {
  const keys = new Map<string, Species>();
  for (const s of species) {
    const key = s.keyBinding?.toLowerCase();
    if (key && /^\p{L}$/u.test(key) && !keys.has(key)) keys.set(key, s);
  }
  return keys;
}

/** The key to show for a species, as the lab wrote it but upper-case; null when it has no letter key. */
export const letterOf = (s: Species, keys: Map<string, Species>): string | null => {
  const key = s.keyBinding?.toLowerCase();
  return key && keys.get(key) === s ? key.toUpperCase() : null;
};
