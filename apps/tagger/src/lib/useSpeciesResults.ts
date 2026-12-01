import { useMemo } from 'react';
import Fuse from 'fuse.js';
import type { Species } from '@sparcd/bucket';

export const speciesFuse = (species: Species[]) => new Fuse(species, { keys: ['name', 'scientificName'], threshold: 0.34, ignoreLocation: true });

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Fuse's matches, with names that start with the text, or have a word that does, first:
 * fuzzy scores alone put Skunk before Unknown for "unk". Common name before scientific name.
 */
export function speciesMatches(fuse: Fuse<Species>, query: string): Species[] {
  const q = query.toLowerCase();
  const wordStarts = new RegExp(`(^|[^\\p{L}\\p{N}])${escape(q)}`, 'u');
  const rank = (s: Species) => {
    const name = s.name.toLowerCase();
    return name.startsWith(q) ? 0 : wordStarts.test(name) ? 1 : wordStarts.test(s.scientificName.toLowerCase()) ? 2 : 3;
  };
  return fuse
    .search(query)
    .map((r) => r.item)
    .map((s, i) => ({ s, i, rank: rank(s) }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map(({ s }) => s);
}

/** One result list shared by the visible panel and the search's Enter action (#627). */
export function useSpeciesResults(species: Species[], search: string): Species[] {
  const fuse = useMemo(() => speciesFuse(species), [species]);
  return useMemo(() => {
    const query = search.trim();
    if (query) return speciesMatches(fuse, query);
    return [...species].sort((a, b) => a.name.localeCompare(b.name));
  }, [species, search, fuse]);
}
