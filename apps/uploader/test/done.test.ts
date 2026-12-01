import { describe, expect, it } from 'vitest';
import { longDate } from '../src/cardLine';
import { doneWords } from '../src/done';
import type { Outcome } from '../src/send/send';

const ID = 'cholla-flat_2026-12-01';
const outcome = (o: Partial<Outcome> = {}): Outcome => ({
  total: 0,
  alreadySaved: [],
  copies: [],
  leftOut: [],
  notCleaned: [],
  tooBig: [],
  deploymentID: ID,
  cardHasPhotos: true,
  timings: {},
  ...o,
});
const photos = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `IMG_${i + from}.JPG`);
const texts = (w: ReturnType<typeof doneWords>) => w.notes.map((n) => n.text);

describe('doneWords', () => {
  it('says all were uploaded, with a check, when every file went in', () => {
    const w = doneWords(outcome(), photos(3), 'Cholla Flat');
    expect(w).toMatchObject({ ok: true, heading: 'All 3 photos are uploaded', here: '3 photos', notes: [], tagID: ID });
  });

  it('counts only what was stored, and names the files left out', () => {
    const w = doneWords(outcome({ leftOut: ['MISC/IMG_9.JPG'], tooBig: ['CLIP.MP4'] }), [...photos(200), 'MISC/IMG_9.JPG', 'CLIP.MP4'], 'Cholla Flat');
    expect(w.heading).toBe('200 photos are uploaded');
    expect(w.here).toBe('200 photos');
    expect(w.notes).toEqual([
      { text: '1 photo couldn’t be read, so it was left out.', names: ['MISC/IMG_9.JPG'] },
      { text: '1 video is too big to upload (over 256 MB).', names: ['CLIP.MP4'] },
    ]);
    expect(texts(doneWords(outcome({ leftOut: ['B.JPG', 'A.JPG'] }), ['A.JPG', 'B.JPG', 'C.JPG'], 'X'))[0]).toBe('2 photos couldn’t be read, so they were left out.');
    expect(doneWords(outcome({ leftOut: ['IMG_10.JPG', 'IMG_9.JPG'] }), photos(10), 'X').notes[0].names).toEqual(['IMG_9.JPG', 'IMG_10.JPG']);
  });

  it('says a second copy in the folder was uploaded once, not that it was uploaded before', () => {
    const w = doneWords(outcome({ copies: ['MISC/IMG_1.JPG'] }), [...photos(3), 'MISC/IMG_1.JPG'], 'Cholla Flat');
    expect(w.heading).toBe('3 photos are uploaded');
    expect(texts(w)).toEqual(['1 photo is a copy of another file in this folder, so it was uploaded once.']);
  });

  it('keeps the plain line for photos already in this same upload', () => {
    const w = doneWords(outcome({ alreadySaved: [{ deploymentID: ID, site: 'Cholla Flat', names: photos(60) }] }), photos(60), 'Cholla Flat');
    expect(w).toMatchObject({ ok: true, heading: 'All 60 photos are uploaded', tagID: ID });
    expect(texts(w)).toEqual(['60 photos were already uploaded before.']);
  });

  it('says where photos already are when they were uploaded under another site or date, and not that the new choice took', () => {
    const owl = { deploymentID: 'owl-canyon_2026-11-19', site: 'Owl Canyon', names: photos(60) };
    const w = doneWords(outcome({ alreadySaved: [owl], cardHasPhotos: false }), photos(60), 'Cholla Flat');
    expect(w).toMatchObject({ ok: false, heading: 'These 60 photos were already uploaded', here: undefined, tagID: 'owl-canyon_2026-11-19' });
    expect(texts(w)).toEqual([
      `60 photos are already in your upload at Owl Canyon, ${longDate('2026-11-19')}.`,
      `Photos stay in the upload they first came in with, so they weren’t added to Cholla Flat, ${longDate('2026-12-01')}.`,
    ]);

    const some = doneWords(outcome({ alreadySaved: [{ ...owl, names: photos(1) }] }), photos(3), 'Cholla Flat');
    expect(some).toMatchObject({ ok: true, heading: '2 photos are uploaded', here: '2 photos', tagID: ID });
    expect(texts(some)[1]).toMatch(/so it wasn’t added/);
  });

  it('gives no check when nothing was uploaded', () => {
    const w = doneWords(outcome({ leftOut: photos(3), cardHasPhotos: false }), photos(3), 'Cholla Flat');
    expect(w).toMatchObject({ ok: false, heading: 'Nothing was uploaded', here: undefined, tagID: undefined });
  });
});
