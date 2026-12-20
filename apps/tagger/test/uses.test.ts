import { describe, expect, it } from 'vitest';
import type { Media, Observation, Species } from '@sparcd/bucket';
import { byUse, tagUses } from '../src/tag/uses';

const sp = (name: string, scientificName: string, keyBinding: string | null, observationType: Species['observationType'] = 'animal'): Species => ({
  name, scientificName, speciesIconURL: '', keyBinding, observationType,
});
const coyote = sp('Coyote', 'Canis latrans', 'Y');
const bobcat = sp('Bobcat', 'Lynx rufus', 'L');
const deer = sp('Deer', 'Odocoileus hemionus', null);
const fox = sp('Fox', 'Vulpes vulpes', null);
const nothing = sp('Nothing', '', 'Shift', 'blank');
const unknown = sp('Unknown', '', null, 'unknown');
const all = [coyote, bobcat, deer, fox, nothing, unknown];

const obs = (deploymentID: string, observationType: string, scientificName: string): Observation => ({
  observationID: `${deploymentID}-${scientificName}-${Math.random()}`, deploymentID, mediaID: `m-${Math.random()}`, eventStart: 'x', eventEnd: 'x', observationLevel: 'media', observationType, scientificName,
});
const times = (n: number, ...args: [string, string, string]) => Array.from({ length: n }, () => obs(...args));
const names = (list: Species[]) => list.map((s) => s.name);
const uses = (rows: Observation[]) => tagUses(rows, [], new Map());

describe('tagUses', () => {
  const rows = [...times(3, 'juniper_1', 'animal', 'Odocoileus hemionus'), ...times(5, 'owl_1', 'animal', 'Vulpes vulpes'), ...times(9, 'juniper_2', 'blank', '')];

  it('counts every card, and never "Nothing"', () => {
    expect([...uses(rows)]).toEqual([['Odocoileus hemionus', 3], ['Vulpes vulpes', 5]]);
  });

  it('counts this upload as tagged now, in place of its rows as loaded', () => {
    const photo = { mediaID: 'm' } as Media;
    const loaded = [{ ...obs('juniper_1', 'animal', 'Lynx rufus'), mediaID: 'm' }];
    const tags = new Map([['m', [{ key: 'Vulpes vulpes', observationType: 'animal' as const, scientificName: 'Vulpes vulpes', count: 1 }]]]);
    expect([...tagUses(loaded, [photo], tags)]).toEqual([['Vulpes vulpes', 1]]);
  });

  it('ranks a species with no scientific name by its type', () => {
    expect([...uses(times(2, 'juniper_1', 'unknown', ''))]).toEqual([['unknown', 2]]);
  });
});

describe('byUse', () => {
  it('puts the species used most first, ties in list order, then the rest in list order', () => {
    const rows = [...times(1, 'juniper_1', 'animal', 'Vulpes vulpes'), ...times(4, 'juniper_1', 'animal', 'Odocoileus hemionus'), ...times(1, 'juniper_1', 'animal', 'Canis latrans')];
    const { often, rest } = byUse(all, uses(rows));
    expect(names(often)).toEqual(['Deer', 'Coyote', 'Fox']);
    expect(names(rest)).toEqual(['Bobcat', 'Nothing', 'Unknown']);
  });
});
