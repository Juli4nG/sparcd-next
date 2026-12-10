import { describe, expect, it } from 'vitest';
import type { Media, Observation, Species } from '@sparcd/bucket';
import { numberKeys as fromUses, siteUses, withNumber } from '../src/tag/favorites';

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
  observationID: `${deploymentID}-${scientificName}-${Math.random()}`, deploymentID, mediaID: 'm', eventStart: 'x', eventEnd: 'x', observationLevel: 'media', observationType, scientificName,
});
const times = (n: number, ...args: [string, string, string]) => Array.from({ length: n }, () => obs(...args));
const names = (list: (Species | undefined)[]) => list.map((s) => s?.name);
const numberKeys = (species: Species[], rows: Observation[], cards: Set<string>, n: number, kept: (string | null)[] = []) =>
  fromUses(species, siteUses(rows, cards, [], new Map()), n, kept);
const siteFavorites = (species: Species[], rows: Observation[], cards: Set<string>, n: number, kept: (string | null)[] = []) =>
  numberKeys(species, rows, cards, n, kept).shown.filter((s) => s);

describe('siteFavorites', () => {
  const site = new Set(['juniper_1', 'juniper_2']);

  it('puts what this site tags most often first, then the lab\'s keyboard species, then the rest', () => {
    const rows = [...times(3, 'juniper_1', 'animal', 'Odocoileus hemionus'), ...times(1, 'juniper_2', 'animal', 'Lynx rufus')];
    expect(names(siteFavorites(all, rows, site, 10))).toEqual(['Deer', 'Bobcat', 'Coyote', 'Fox', 'Unknown']);
  });

  it('stops at n', () => {
    const rows = [...times(3, 'juniper_1', 'animal', 'Odocoileus hemionus'), ...times(1, 'juniper_2', 'animal', 'Lynx rufus')];
    expect(names(siteFavorites(all, rows, site, 2))).toEqual(['Deer', 'Bobcat']);
    expect(names(siteFavorites(all, rows, site, 3))).toEqual(['Deer', 'Bobcat', 'Coyote']);
  });

  it('counts only the cards at this site', () => {
    const rows = [...times(5, 'owl_1', 'animal', 'Vulpes vulpes'), ...times(1, 'juniper_1', 'animal', 'Canis latrans')];
    expect(names(siteFavorites(all, rows, site, 2))).toEqual(['Coyote', 'Bobcat']);
  });

  it('starts from the keyboard species when nothing was tagged here yet', () => {
    expect(names(siteFavorites(all, [], site, 4))).toEqual(['Coyote', 'Bobcat', 'Deer', 'Fox']);
  });

  it('keeps "Nothing" out: its own button covers it, whether tagged or listed', () => {
    const rows = times(9, 'juniper_1', 'blank', '');
    const result = siteFavorites(all, rows, site, 10);
    expect(names(result)).not.toContain('Nothing');
    expect(names(result)).toEqual(['Coyote', 'Bobcat', 'Deer', 'Fox', 'Unknown']);
  });

  it('ranks a species with no scientific name by its type', () => {
    const rows = times(2, 'juniper_1', 'unknown', '');
    expect(names(siteFavorites(all, rows, site, 1))).toEqual(['Unknown']);
  });

  it('lists each species once and returns what there is when n is larger', () => {
    const rows = times(2, 'juniper_1', 'animal', 'Canis latrans');
    const result = siteFavorites(all, rows, site, 99);
    expect(names(result)).toEqual(['Coyote', 'Bobcat', 'Deer', 'Fox', 'Unknown']);
  });
});

describe('numberKeys, on a later visit', () => {
  const site = new Set(['juniper_1']);
  const kept = ['Canis latrans', 'Lynx rufus', 'Odocoileus hemionus', 'Vulpes vulpes'];

  it('keeps each species on its key, however the counts change', () => {
    const rows = [...times(5, 'juniper_1', 'animal', 'Vulpes vulpes'), ...times(3, 'juniper_1', 'animal', 'Odocoileus hemionus')];
    expect(names(siteFavorites(all, rows, site, 4, kept))).toEqual(['Coyote', 'Bobcat', 'Deer', 'Fox']);
  });

  it('gives a newly tagged species a free key and moves no other', () => {
    const rows = times(1, 'juniper_1', 'unknown', '');
    expect(names(siteFavorites(all, rows, site, 4, ['Canis latrans', 'gone from the list', 'Odocoileus hemionus']))).toEqual(['Coyote', 'Unknown', 'Deer', 'Bobcat']);
  });

  it('never gives a species used more the key of one used less', () => {
    const rows = [...times(1, 'juniper_1', 'animal', 'Lynx rufus'), ...times(9, 'juniper_1', 'unknown', '')];
    expect(names(siteFavorites(all, rows, site, 4, kept))).toEqual(['Coyote', 'Bobcat', 'Deer', 'Fox']);
  });

  it('keeps what a key took from the site, and leaves the keys showing the lab\'s species free', () => {
    const rows = times(4, 'juniper_1', 'animal', 'Vulpes vulpes');
    const first = numberKeys(all, rows, site, 3, []);
    expect(names(first.shown)).toEqual(['Fox', 'Coyote', 'Bobcat']);
    expect(first.kept).toEqual(['Vulpes vulpes', null, null]);
    const more = [...rows, ...times(9, 'juniper_1', 'animal', 'Odocoileus hemionus')];
    const next = numberKeys(all, more, site, 3, first.kept);
    expect(names(next.shown)).toEqual(['Fox', 'Deer', 'Coyote']);
    expect(next.kept).toEqual(['Vulpes vulpes', 'Odocoileus hemionus', null]);
  });

  it('leaves a key empty only when the list runs out, so no key moves', () => {
    const { shown } = numberKeys([coyote, bobcat], [], site, 4, [null, 'Lynx rufus']);
    expect(names(shown)).toEqual(['Coyote', 'Bobcat', undefined, undefined]);
  });
});

describe('siteUses', () => {
  it('counts this upload as tagged now, in place of its rows as loaded', () => {
    const photo = { mediaID: 'm' } as Media;
    const rows = [obs('juniper_1', 'animal', 'Lynx rufus'), obs('juniper_1', 'animal', 'Canis latrans')];
    const tags = new Map([['m', [{ key: 'Vulpes vulpes', observationType: 'animal' as const, scientificName: 'Vulpes vulpes', count: 1 }]]]);
    expect([...siteUses(rows, new Set(['juniper_1']), [photo], tags)]).toEqual([['Vulpes vulpes', 1]]);
    expect(names(fromUses(all, siteUses(rows, new Set(['juniper_1']), [photo], tags), 1, []).shown)).toEqual(['Fox']);
  });
});

describe('withNumber', () => {
  it('puts a species on a key, and the key that showed it takes what that key showed', () => {
    expect(withNumber(['Canis latrans', 'Lynx rufus', null], ['Canis latrans', 'Lynx rufus', 'Vulpes vulpes'], 3, 0, 'Lynx rufus')).toEqual(['Lynx rufus', 'Canis latrans', null]);
    expect(withNumber([], [undefined, undefined, undefined], 3, 2, 'Odocoileus hemionus')).toEqual([null, null, 'Odocoileus hemionus']);
  });

  it('moving a species shown for now onto a kept key gives the kept one the free key, rather than no key', () => {
    expect(withNumber(['Canis latrans', null, null], ['Canis latrans', 'Lynx rufus', 'Odocoileus hemionus'], 3, 0, 'Lynx rufus')).toEqual([
      'Lynx rufus',
      'Canis latrans',
      null,
    ]);
  });

  it('a species shown on no key just takes the key, and what was there goes back to the list', () => {
    expect(withNumber(['Canis latrans', null], ['Canis latrans', 'Lynx rufus'], 2, 0, 'Vulpes vulpes')).toEqual(['Vulpes vulpes', null]);
  });
});
