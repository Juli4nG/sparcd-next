import type { Observation, ObservationType, Species } from '@sparcd/bucket';

/** What a tag names. Only an `animal` is a species; the others can be filtered like one. */
export type SpeciesName = { key: string; scientificName: string; commonName: string; name: string; observationType: ObservationType };

export const isSpecies = (s: SpeciesName) => s.observationType === 'animal';

/**
 * Names an observation by the lab's species list, else by its scientific name.
 * An unknown animal, a person, and a photo with nothing in it take the names
 * the list gives those.
 */
export function speciesNamer(list: Species[]) {
  const bySci = new Map<string, Species>();
  for (const s of list) if (s.scientificName && !bySci.has(s.scientificName)) bySci.set(s.scientificName, s);
  const entryOf = (observationType: ObservationType, otherwise: string, scientificName = ''): SpeciesName => {
    const name = list.find((s) => s.observationType === observationType)?.name ?? otherwise;
    return { key: `${observationType}:`, scientificName, commonName: name, name, observationType };
  };
  const unknown = entryOf('unknown', 'Unknown');
  const human = entryOf('human', 'Human', 'Homo sapiens');
  const blank = entryOf('blank', 'Nothing in it');
  return ({ observationType, scientificName = '' }: Pick<Observation, 'observationType' | 'scientificName'>): SpeciesName => {
    if (observationType === 'blank') return blank;
    if (observationType === 'human') return human;
    const sci = scientificName.trim();
    if (observationType === 'unknown' || !sci) return unknown;
    const commonName = bySci.get(sci)?.name ?? '';
    return { key: sci, scientificName: sci, commonName, name: commonName || sci, observationType: 'animal' };
  };
}
