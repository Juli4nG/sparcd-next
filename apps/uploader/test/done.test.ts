import { describe, expect, it } from 'vitest';
import { longDate } from '../src/cardLine';
import { doneWords } from '../src/done';
import type { Failure, Outcome } from '../src/send/send';

const ID = 'cholla-flat_2026-12-01';
const outcome = (o: Partial<Outcome> = {}): Outcome => ({
  total: 0,
  alreadySaved: [],
  copies: [],
  failed: [],
  deploymentID: ID,
  cardHasPhotos: true,
  timings: {},
  ...o,
});
const photos = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `IMG_${i + from}.JPG`);
const texts = (w: ReturnType<typeof doneWords>) => w.notes.map((n) => n.text);
const failed = (reason: Failure['reason'], names: string[]): Failure[] => names.map((name) => ({ name, reason }));

describe('doneWords', () => {
  it('says all were uploaded, with a check, when every file went in', () => {
    const w = doneWords(outcome(), photos(3), 'Cholla Flat');
    expect(w).toMatchObject({ ok: true, heading: 'All 3 photos are uploaded', here: '3 photos', failed: [], notes: [], retry: false, tagID: ID });
  });

  it('says how many of the folder uploaded, and lists each file that didn’t under why', () => {
    const w = doneWords(outcome({ failed: [...failed('damaged', ['MISC/IMG_9.JPG']), ...failed('tooBig', ['CLIP.MP4'])] }), [...photos(200), 'MISC/IMG_9.JPG', 'CLIP.MP4'], 'Cholla Flat');
    expect(w.heading).toBe('200 of 202 photos and videos are uploaded');
    expect(w.here).toBe('200 photos');
    expect(w.failed).toEqual([
      { text: '1 photo can’t be opened. The file may be damaged.', names: ['MISC/IMG_9.JPG'] },
      { text: '1 video is too big to upload (over 256 MB).', names: ['CLIP.MP4'] },
    ]);
    expect(w.notes).toEqual([]);
    expect(doneWords(outcome({ failed: failed('damaged', ['B.JPG', 'A.JPG']) }), ['A.JPG', 'B.JPG', 'C.JPG'], 'X').failed).toEqual([
      { text: '2 photos can’t be opened. The files may be damaged.', names: ['A.JPG', 'B.JPG'] },
    ]);
  });

  it('offers Try again only when a file may go through on another try, and gives the reasons in a fixed order', () => {
    const w = doneWords(
      outcome({ failed: [...failed('notCleaned', ['PACKED.MOV']), ...failed('connection', ['IMG_10.JPG', 'IMG_9.JPG']), ...failed('unreadable', ['IMG_3.JPG'])] }),
      [...photos(10), 'PACKED.MOV'],
      'Cholla Flat',
    );
    expect(w.heading).toBe('7 of 11 photos and videos are uploaded');
    expect(w.failed).toEqual([
      { text: '2 photos didn’t upload because the connection dropped.', names: ['IMG_9.JPG', 'IMG_10.JPG'] },
      { text: '1 photo couldn’t be read from the folder.', names: ['IMG_3.JPG'] },
      { text: '1 video couldn’t be cleaned of its camera data, so it wasn’t uploaded.', names: ['PACKED.MOV'] },
    ]);
    expect(w.retry).toBe(true);
    expect(doneWords(outcome({ failed: failed('unreadable', ['IMG_3.JPG']) }), photos(3), 'X').retry).toBe(true);
    expect(doneWords(outcome({ failed: failed('notCleaned', ['PACKED.MOV']) }), [...photos(3), 'PACKED.MOV'], 'X').retry).toBe(false);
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

  it('says when the upload photos are already in was removed, and offers it for tagging no more', () => {
    const owl = { deploymentID: 'owl-canyon_2026-11-19', site: 'Owl Canyon', names: photos(60), removed: true };
    const w = doneWords(outcome({ alreadySaved: [owl], cardHasPhotos: false }), photos(60), 'Cholla Flat');
    expect(w.tagID).toBeUndefined();
    expect(texts(w)[0]).toBe(`60 photos are already in your upload at Owl Canyon, ${longDate('2026-11-19')}, which an admin removed. Ask an admin to bring it back.`);
  });

  it('says which photos are in an upload someone shared, with no upload of theirs to tag', () => {
    const share = { deploymentID: 'abcdefghijklmnopqrstuvwxyz-1', site: '', names: photos(2), shared: true };
    const some = doneWords(outcome({ alreadySaved: [share] }), photos(3), 'Cholla Flat');
    expect(some).toMatchObject({ ok: true, heading: '1 photo is uploaded', here: '1 photo', tagID: ID });
    expect(texts(some)).toEqual([
      '2 photos are in an upload someone shared with you.',
      `Photos stay in the upload they first came in with, so they weren’t added to Cholla Flat, ${longDate('2026-12-01')}.`,
    ]);
    const all = doneWords(outcome({ alreadySaved: [share], cardHasPhotos: false }), photos(2), 'Cholla Flat');
    expect(all).toMatchObject({ ok: false, tagID: undefined });
  });

  it('says none were uploaded when nothing was', () => {
    const w = doneWords(outcome({ failed: failed('connection', photos(3)), cardHasPhotos: false }), photos(3), 'Cholla Flat');
    expect(w).toMatchObject({ ok: false, heading: 'None of the 3 photos were uploaded', here: undefined, retry: true, tagID: undefined });
  });
});
