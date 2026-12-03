import { describe, expect, it } from 'vitest';
import { burstEventId, type Media } from '@sparcd/bucket';
import { NOTHING, type PhotoTag } from '../src/data/tags';
import { batchCounts, batchTag, burstEvent, burstStarts, withBursts, withRange } from '../src/tag/select';

const photo = (n: number, seconds: number): Media => ({
  mediaID: n.toString(16).padStart(64, '0').split('').reverse().join(''),
  deploymentID: 'site_2026-11-17',
  timestamp: new Date(Date.UTC(2026, 3, 1, 13) + seconds * 1000 - 7 * 3_600_000).toISOString().replace(/\.\d+Z$/, '-07:00'),
  filePath: 'x',
  filePublic: 'true',
  fileMediatype: 'image/jpeg',
});
const coyote: PhotoTag = { key: 'Canis latrans', observationType: 'animal', scientificName: 'Canis latrans', count: 1 };
const deer: PhotoTag = { key: 'Odocoileus', observationType: 'animal', scientificName: 'Odocoileus', count: 3 };
// Two bursts of three, then one photo alone.
const photos = [0, 1, 61, 500, 560, 620, 5000].map((s, i) => photo(i, s));
const starts = burstStarts(photos);
const all = photos.map((_, i) => i);

describe('bursts', () => {
  it('joins photos up to a minute apart', () => {
    expect(starts).toEqual([0, 0, 0, 3, 3, 3, 6]);
  });

  it('grows a selection to whole bursts, only among the photos shown', () => {
    expect([...withBursts(new Set([1, 6]), starts, all)]).toEqual([0, 1, 2, 6]);
    expect([...withBursts(new Set([4]), starts, [0, 4, 5])]).toEqual([4, 5]);
  });

  it('gives an eventID to exactly one whole burst', () => {
    const id = burstEventId('site_2026-11-17', photos[3].mediaID);
    expect(burstEvent(new Set([5, 3, 4]), photos, starts)).toBe(id);
    expect(burstEvent(new Set([3, 4]), photos, starts)).toBeUndefined();
    expect(burstEvent(new Set([4, 5]), photos, starts)).toBeUndefined();
    expect(burstEvent(new Set([2, 3, 4]), photos, starts)).toBeUndefined();
    expect(burstEvent(new Set([0, 1, 2, 3, 4, 5]), photos, starts)).toBeUndefined();
    expect(burstEvent(new Set([6]), photos, starts)).toBeUndefined();
  });

  it('works for a burst of 5,000 photos', () => {
    const many = Array.from({ length: 5000 }, (_, i) => photo(i, i));
    const s = burstStarts(many);
    const shown = many.map((_, i) => i);
    const t = performance.now();
    const sel = withBursts(new Set([2500]), s, shown);
    expect(sel.size).toBe(5000);
    expect(burstEvent(sel, many, s)).toBe(burstEventId('site_2026-11-17', many[0].mediaID));
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe('range', () => {
  it('adds the shown photos between two, either way round', () => {
    expect([...withRange(new Set([0]), [0, 2, 3, 5], 5, 2)]).toEqual([0, 2, 3, 5]);
    expect([...withRange(new Set(), [0, 2, 3, 5], 2, 3)]).toEqual([2, 3]);
  });
});

describe('tagging many', () => {
  it('counts what the selection holds', () => {
    expect(batchCounts([undefined, [], [NOTHING], [coyote], [coyote, deer]])).toEqual({ all: 5, untagged: 2, blank: 1, tagged: 2 });
  });

  it('adds a species beside the tags there, keeps their counts, and replaces Blank', () => {
    expect(batchTag([], coyote, undefined)).toEqual([coyote]);
    expect(batchTag([deer], coyote, undefined)).toEqual([deer, coyote]);
    expect(batchTag([deer], { ...deer, count: 1 }, undefined)).toEqual([deer]);
    expect(batchTag([NOTHING], coyote, undefined)).toEqual([coyote]);
  });

  it('puts Blank only on untagged photos', () => {
    expect(batchTag([], NOTHING, undefined)).toEqual([NOTHING]);
    expect(batchTag([deer], NOTHING, 'e')).toEqual([deer]);
  });

  it('gives every row of the burst the eventID, and leaves other species alone', () => {
    expect(batchTag([], coyote, 'e')).toEqual([{ ...coyote, eventID: 'e' }]);
    expect(batchTag([], NOTHING, 'e')).toEqual([{ ...NOTHING, eventID: 'e' }]);
    expect(batchTag([coyote, deer], { ...coyote, count: 4 }, 'e')).toEqual([{ ...coyote, eventID: 'e' }, deer]);
  });
});
