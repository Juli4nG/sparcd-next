import type { Observation, ObservationType, Species } from '@sparcd/bucket';

export type SpeciesName = { key: string; scientificName: string; commonName: string; name: string };

/**
 * Names an observation by the lab's species list, else by its scientific name.
 * An unknown animal, and a photo with nothing in it, take the names the list
 * gives those ("Unknown", "Ghost"), so they can be filtered like a species.
 */
export function speciesNamer(list: Species[]) {
  const bySci = new Map<string, Species>();
  for (const s of list) if (s.scientificName && !bySci.has(s.scientificName)) bySci.set(s.scientificName, s);
  const entryOf = (type: ObservationType, otherwise: string): SpeciesName => {
    const name = list.find((s) => s.observationType === type)?.name ?? otherwise;
    return { key: name, scientificName: '', commonName: name, name };
  };
  const unknown = entryOf('unknown', 'Unknown');
  const blank = entryOf('blank', 'Nothing in it');
  return ({ observationType, scientificName = '' }: Pick<Observation, 'observationType' | 'scientificName'>): SpeciesName => {
    if (observationType === 'blank') return blank;
    const sci = scientificName.trim();
    if (observationType === 'unknown' || !sci) return unknown;
    const commonName = bySci.get(sci)?.name ?? '';
    return { key: sci, scientificName: sci, commonName, name: commonName || sci };
  };
}
