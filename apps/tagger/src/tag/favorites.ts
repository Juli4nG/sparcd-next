import type { Media, Observation, Species } from '@sparcd/bucket';
import { speciesKey, tagKey, type PhotoTag } from '../data/tags';

/**
 * How many photos have each species, by species key: those tagged at this site before, plus this upload's
 * as tagged now, so a species tagged this session counts at once. "Nothing" doesn't count.
 */
export function siteUses(observations: Observation[], siteCards: Set<string>, photos: Media[], tags: Map<string, PhotoTag[]>): Map<string, number> {
  const uses = new Map<string, number>();
  const add = (key: string) => uses.set(key, (uses.get(key) ?? 0) + 1);
  const here = new Set(photos.map((p) => p.mediaID));
  for (const o of observations) {
    if (!siteCards.has(o.deploymentID) || here.has(o.mediaID) || o.observationType === 'blank') continue;
    add(tagKey(o.observationType as Species['observationType'], o.scientificName ?? ''));
  }
  for (const p of photos) for (const t of tags.get(p.mediaID) ?? []) if (t.observationType !== 'blank') add(t.key);
  return uses;
}

/**
 * The species on the 1–n keys. A key keeps the species it has (`kept`, by species key), however common
 * others get. A free key takes the species used most (`uses`) that has no key yet, and keeps it from
 * then on. Keys still free show the lab's keyboard species, then the rest of the list, without keeping them.
 * "Nothing" has its own key, 0.
 *
 * `shown[i]` is on key i + 1, undefined only when the list runs out; `kept` is what to save.
 */
export function numberKeys(
  species: Species[],
  uses: Map<string, number>,
  n: number,
  kept: (string | null)[],
): { shown: (Species | undefined)[]; kept: (string | null)[] } {
  const pickable = species.filter((s) => s.observationType !== 'blank');
  const byKey = new Map(pickable.map((s) => [speciesKey(s), s]));

  const slots: (Species | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const s = byKey.get(kept[i] ?? '');
    slots.push(s && !slots.includes(s) ? s : undefined);
  }
  const used = (s: Species) => uses.get(speciesKey(s)) ?? 0;
  const ranked = pickable.filter((s) => used(s) > 0 && !slots.includes(s)).sort((a, b) => used(b) - used(a));
  for (const s of ranked) {
    const at = slots.indexOf(undefined);
    if (at === -1) break;
    slots[at] = s;
  }
  const fill = [...new Set([...pickable.filter((s) => s.keyBinding), ...pickable])].filter((s) => !slots.includes(s));
  return { shown: slots.map((s) => s ?? fill.shift()), kept: slots.map((s) => (s ? speciesKey(s) : null)) };
}

/**
 * `kept` with species `key` on key `i`. The swap goes by what the keys show: the key that showed it, even
 * "for now", takes what key `i` showed, so no species loses its key by surprise.
 */
export function withNumber(kept: (string | null)[], shown: (string | undefined)[], n: number, i: number, key: string): (string | null)[] {
  const next = Array.from({ length: n }, (_, k) => (kept[k] === key ? null : (kept[k] ?? null)));
  const was = shown.indexOf(key);
  if (was !== -1 && was !== i) next[was] = shown[i] ?? null;
  next[i] = key;
  return next;
}

/** The layout `kept` gives: what each key shows, by species key. */
export const shownKeys = (species: Species[], uses: Map<string, number>, n: number, kept: (string | null)[]): (string | undefined)[] =>
  numberKeys(species, uses, n, kept).shown.map((s) => s && speciesKey(s));
