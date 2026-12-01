import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseSpecies } from '@sparcd/bucket';
import { speciesFuse, speciesMatches } from '../src/lib/useSpeciesResults';

// The example lab list, as the species panel holds it: no Blank, sorted by name.
const species = parseSpecies(readFileSync(new URL('../../gate/settings-example/species.json', import.meta.url), 'utf8'))
  .filter((s) => s.observationType !== 'blank')
  .sort((a, b) => a.name.localeCompare(b.name));
const fuse = speciesFuse(species);
const top = (query: string, n = 1) => speciesMatches(fuse, query).slice(0, n).map((s) => s.name);

it.each([
  ['unk', 'Unknown'],
  ['ow', 'Owl'],
  ['rab', 'Rabbit (Desert Cottontail)'],
  ['coy', 'Coyote'],
  ['hum', 'Human'],
  ['bob', 'Bobcat'],
])('Enter on "%s" tags %s', (query, name) => {
  expect(top(query)).toEqual([name]);
});

it('puts a name with a word that starts with the text before other matches', () => {
  // "Jackrabbit" has "rab" inside a word, so the Hares come after Rabbit.
  expect(top('rab', 4)[0]).toBe('Rabbit (Desert Cottontail)');
  expect(top('cottontail')).toEqual(['Rabbit (Desert Cottontail)']);
});

it('ranks a scientific name that starts with the text after common names that do', () => {
  const lynx = speciesMatches(fuse, 'lynx');
  expect(lynx[0].scientificName).toMatch(/^Lynx/);
  const canis = speciesMatches(fuse, 'canis').map((s) => s.scientificName);
  expect(canis.slice(0, 2).every((n) => /\bCanis/i.test(n))).toBe(true);
});

it('keeps every fuzzy match, only in a different order', () => {
  expect(new Set(speciesMatches(fuse, 'unk'))).toEqual(new Set(fuse.search('unk').map((r) => r.item)));
});
