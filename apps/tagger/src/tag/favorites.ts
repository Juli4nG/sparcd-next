import type { Media, Observation, Species } from '@sparcd/bucket';
import { speciesKey, tagKey, type PhotoTag } from '../data/tags';

/**
 * How many photos have each species, by species key: those tagged on `cards` before (every card when null),
 * plus this upload's as tagged now, so a species tagged this session counts at once. "Nothing" doesn't count.
 */
export function tagUses(observations: Observation[], cards: Set<string> | null, photos: Media[], tags: Map<string, PhotoTag[]>): Map<string, number> {
  const uses = new Map<string, number>();
  const add = (key: string) => uses.set(key, (uses.get(key) ?? 0) + 1);
  const here = new Set(photos.map((p) => p.mediaID));
  for (const o of observations) {
    if ((cards && !cards.has(o.deploymentID)) || here.has(o.mediaID) || o.observationType === 'blank') continue;
    add(tagKey(o.observationType as Species['observationType'], o.scientificName ?? ''));
  }
  for (const p of photos) for (const t of tags.get(p.mediaID) ?? []) if (t.observationType !== 'blank') add(t.key);
  return uses;
}

/** `species` split into those used, most used first, and the rest in list order. */
export function byUse(species: Species[], uses: Map<string, number>): { often: Species[]; rest: Species[] } {
  const used = (s: Species) => uses.get(speciesKey(s)) ?? 0;
  return { often: species.filter((s) => used(s) > 0).sort((a, b) => used(b) - used(a)), rest: species.filter((s) => used(s) === 0) };
}

/**
 * Up to n species for the buttons above the list: those used most, then those with a key, then the rest.
 * "Nothing" has its own button.
 */
export function commonSpecies(species: Species[], uses: Map<string, number>, n: number, keys: Map<string, Species>): Species[] {
  const pickable = species.filter((s) => s.observationType !== 'blank');
  const keyed = new Set(keys.values());
  return [...new Set([...byUse(pickable, uses).often, ...pickable.filter((s) => keyed.has(s)), ...pickable])].slice(0, n);
}
