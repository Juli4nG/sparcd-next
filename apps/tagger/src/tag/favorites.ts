import type { Observation, Species } from '@sparcd/bucket';
import { speciesKey, tagKey } from '../data/tags';

/**
 * The species on the 1–n keys. A key keeps the species it has (`kept`, by species key), however common
 * others get. A free key takes the species tagged most at this site that has no key yet, and keeps it from
 * then on. Keys still free show the lab's keyboard species, then the rest of the list, without keeping them.
 * "Nothing" has its own key, 0.
 *
 * `shown[i]` is on key i + 1, undefined only when the list runs out; `kept` is what to save.
 */
export function numberKeys(
  species: Species[],
  observations: Observation[],
  siteCards: Set<string>,
  n: number,
  kept: (string | null)[],
): { shown: (Species | undefined)[]; kept: (string | null)[] } {
  const seen = new Map<string, number>();
  for (const o of observations) {
    if (!siteCards.has(o.deploymentID) || o.observationType === 'blank') continue;
    const key = tagKey(o.observationType as Species['observationType'], o.scientificName ?? '');
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const pickable = species.filter((s) => s.observationType !== 'blank');
  const byKey = new Map(pickable.map((s) => [speciesKey(s), s]));

  const slots: (Species | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const s = byKey.get(kept[i] ?? '');
    slots.push(s && !slots.includes(s) ? s : undefined);
  }
  const uses = (s: Species) => seen.get(speciesKey(s)) ?? 0;
  const ranked = pickable.filter((s) => seen.has(speciesKey(s)) && !slots.includes(s)).sort((a, b) => uses(b) - uses(a));
  for (const s of ranked) {
    const at = slots.indexOf(undefined);
    if (at === -1) break;
    slots[at] = s;
  }
  const fill = [...new Set([...pickable.filter((s) => s.keyBinding), ...pickable])].filter((s) => !slots.includes(s));
  return { shown: slots.map((s) => s ?? fill.shift()), kept: slots.map((s) => (s ? speciesKey(s) : null)) };
}

/** `kept` with `s` on key `i`; the key that had `s` takes what key `i` kept, so no species loses its key by surprise. */
export function withNumber(kept: (string | null)[], n: number, i: number, s: Species): (string | null)[] {
  const next = Array.from({ length: n }, (_, k) => kept[k] ?? null);
  const key = speciesKey(s);
  const was = next.indexOf(key);
  if (was !== -1) next[was] = next[i];
  next[i] = key;
  return next;
}
