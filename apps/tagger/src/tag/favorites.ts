import type { Observation, Species } from '@sparcd/bucket';
import { speciesKey, tagKey } from '../data/tags';

/**
 * The species on the 1–n keys at this site. `kept` is what the keys held last
 * time, by species key: a species keeps its key, so the keys a volunteer has
 * learned keep working. A species tagged here takes a free key, or the key of
 * the species used least here (the highest such key) once it is used more.
 * The lab's keyboard species, then the rest of the list, fill any key still free.
 * "Nothing" has its own button.
 */
export function siteFavorites(species: Species[], observations: Observation[], siteCards: Set<string>, n: number, kept: string[] = []): Species[] {
  const seen = new Map<string, number>();
  for (const o of observations) {
    if (!siteCards.has(o.deploymentID) || o.observationType === 'blank') continue;
    const key = tagKey(o.observationType as Species['observationType'], o.scientificName ?? '');
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const uses = (s: Species | undefined) => (s ? (seen.get(speciesKey(s)) ?? 0) : 0);
  const pickable = species.filter((s) => s.observationType !== 'blank');
  const byKey = new Map(pickable.map((s) => [speciesKey(s), s]));

  const slots: (Species | undefined)[] = [];
  for (let i = 0; i < n; i++) {
    const s = byKey.get(kept[i]);
    slots.push(s && !slots.includes(s) ? s : undefined);
  }
  const ranked = pickable.filter((s) => seen.has(speciesKey(s))).sort((a, b) => uses(b) - uses(a));
  for (const s of ranked) {
    if (slots.includes(s)) continue;
    let at = slots.indexOf(undefined);
    if (at === -1) {
      at = slots.length - 1;
      for (let i = slots.length - 2; i >= 0; i--) if (uses(slots[i]) < uses(slots[at])) at = i;
      // Most used first, so no species after this one would win a key either.
      if (uses(s) <= uses(slots[at])) break;
    }
    slots[at] = s;
  }
  const fill = [...new Set([...pickable.filter((s) => s.keyBinding), ...pickable])].filter((s) => !slots.includes(s));
  return slots.map((s) => s ?? fill.shift()).filter((s): s is Species => !!s);
}
