import type { Media, Observation, Species } from '@sparcd/bucket';
import { speciesKey, tagKey, type PhotoTag } from '../data/tags';

/**
 * How many photos have each species, by species key: those in `observations`, with this upload's as tagged now, so a
 * species tagged this session counts at once. "Nothing" doesn't count.
 */
export function tagUses(observations: Observation[], photos: Media[], tags: Map<string, PhotoTag[]>): Map<string, number> {
  const uses = new Map<string, number>();
  const add = (key: string) => uses.set(key, (uses.get(key) ?? 0) + 1);
  const here = new Set(photos.map((p) => p.mediaID));
  for (const o of observations) {
    if (here.has(o.mediaID) || o.observationType === 'blank') continue;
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
