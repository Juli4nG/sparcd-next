// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { labTagsKey, parseTable, readPackage, saveLabTags, savePackage, signIn, tagRows, type Deployment, type Lab, type Media, type Session } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { loadCard, saveTags, type Card } from '../src/data/card';
import { draftKey, readDraft } from '../src/data/draft';
import type { PhotoTag } from '../src/data/tags';
import { answered, saveEverything, useTagging } from '../src/data/useTagging';

// jsdom's TextEncoder makes bytes of another realm, which Request refuses.
class NodeRealmEncoder {
  encode(s = '') {
    return new Uint8Array(Buffer.from(s));
  }
}

const lab: Lab = { title: 'Example Lab', timeZone: 'America/Phoenix', shareLicenses: [] };
const about = { personName: 'Ana', lab };
const id = 'site-a_2026-11-17';
const deployment: Deployment = {
  deploymentID: id, locationID: 'site-a', locationName: 'Site A', latitude: '10', longitude: '20',
  deploymentStart: '2026-11-02T06:00:00-07:00', deploymentEnd: '2026-11-17T07:00:00-07:00',
};
const photo = (c: string): Media => ({
  mediaID: c.repeat(64), deploymentID: id, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${c.repeat(64)}/IMG.JPG`, filePublic: 'true', fileMediatype: 'image/jpeg',
});
const animal = (name: string): PhotoTag => ({ key: name, observationType: 'animal', scientificName: name, count: 1 });
const [bobcat, coyote] = [animal('Lynx rufus'), animal('Canis latrans')];
const [a, b] = [photo('a'), photo('b')];
const KEY = draftKey('ana', id);

let s3: ReturnType<typeof fakeS3>;
let offline: boolean;
let ana: Session;
beforeEach(async () => {
  s3 = fakeS3();
  offline = false;
  vi.stubGlobal('TextEncoder', NodeRealmEncoder);
  vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
    if (offline) throw new TypeError('Failed to fetch');
    return s3.fetch(new Request(input, init));
  });
  ana = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
  await savePackage(ana.bucket, { deployments: () => [deployment], media: () => [a, b] }, about);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const open = async (session = ana, card?: Card) => {
  const opened = card ?? (await loadCard(session, id))!;
  return renderHook(() => useTagging(session, about, opened)).result;
};
const tag = (page: Awaited<ReturnType<typeof open>>, m: Media, ...tags: PhotoTag[]) => act(() => void page.current.edit([m.mediaID], () => tags));
const save = async (page: Awaited<ReturnType<typeof open>>) => {
  act(() => page.current.saveNow());
  await waitFor(() => expect(page.current.status).toMatch(/saved|error/), { timeout: 4000 });
};
const stored = async (m: Media) => (await readPackage(ana.bucket)).observations.filter((o) => o.mediaID === m.mediaID).map((o) => o.scientificName);

describe('an unsaved draft from an earlier visit', () => {
  const AT = '2026-11-19T09:00:00-07:00';
  const draft = (m: Media, entry: object) => localStorage.setItem(KEY, JSON.stringify({ [m.mediaID]: { at: AT, ...entry } }));
  const savedElsewhere = async (m: Media, ...tags: PhotoTag[]) => saveTags(ana, about, (await loadCard(ana, id))!, [m.mediaID], () => tags, () => '2026-11-20T09:00:00-07:00');

  it('is gone once its tags are stored, though the save was cut short before datapackage.json', async () => {
    const through = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const req = new Request(input, init);
      return req.method === 'PUT' && req.url.includes('datapackage.json') ? new Promise(() => {}) : through(req);
    });
    const page = await open();
    tag(page, a, bobcat);
    act(() => page.current.saveNow());
    await waitFor(() => expect(readDraft(KEY)).toEqual({}));
    expect([await stored(a), page.current.status]).toEqual([['Lynx rufus'], 'saving']);
    tag(page, a, bobcat, coyote);
    expect(readDraft(KEY)[a.mediaID].base).toEqual([bobcat]);
  });

  it('is dropped when an upload opens and its tags are stored already', async () => {
    draft(a, { tags: [bobcat], base: [] });
    await savedElsewhere(a, bobcat);
    await open();
    expect(readDraft(KEY)).toEqual({});
  });

  it('is no conflict when storage has what this browser was saving as it closed', async () => {
    draft(a, { tags: [bobcat, coyote], base: [], sent: [bobcat] });
    await savedElsewhere(a, bobcat);
    const page = await open();
    expect([page.current.conflicts, page.current.tags.get(a.mediaID)]).toEqual([[], [bobcat, coyote]]);
    await save(page);
    expect(await stored(a)).toEqual(['Lynx rufus', 'Canis latrans']);
  });

  it('leaves a tag saved since on another computer as it is, until the person picks', async () => {
    // From before drafts kept what they were based on.
    draft(a, { tags: [coyote] });
    await savedElsewhere(a, bobcat);
    const page = await open();
    expect(page.current.tags.get(a.mediaID)).toEqual([bobcat]);
    expect(page.current.conflicts).toEqual([{ id: a.mediaID, saved: [bobcat], here: [coyote], at: AT }]);
    tag(page, b, coyote);
    await save(page);
    expect([await stored(a), Object.keys(readDraft(KEY))]).toEqual([['Lynx rufus'], [a.mediaID]]);

    act(() => page.current.settle('saved'));
    expect([page.current.conflicts, readDraft(KEY), await stored(a)]).toEqual([[], {}, ['Lynx rufus']]);
  });

  it('keeps an edit another tab made to the photo while the question was open', async () => {
    draft(a, { tags: [coyote] });
    await savedElsewhere(a, bobcat);
    const page = await open();
    draft(a, { tags: [bobcat, coyote], at: '2026-11-21T09:00:00-07:00', base: [bobcat] });
    act(() => page.current.settle('saved'));
    expect(readDraft(KEY)[a.mediaID].tags).toEqual([bobcat, coyote]);
  });

  it("replaces the saved tag when the person picks this computer's, and Undo brings it back", async () => {
    draft(a, { tags: [coyote], base: [] });
    await savedElsewhere(a, bobcat);
    const page = await open();
    act(() => page.current.settle('here'));
    await save(page);
    expect([page.current.conflicts, readDraft(KEY), await stored(a)]).toEqual([[], {}, ['Canis latrans']]);
    act(() => page.current.undo());
    await save(page);
    expect(await stored(a)).toEqual(['Lynx rufus']);
  });

  it('saves without asking when the saved tags are still the ones it changed, or an old draft finds none', async () => {
    await savedElsewhere(a, bobcat);
    draft(a, { tags: [bobcat, coyote], base: [bobcat] });
    const page = await open();
    expect(page.current.conflicts).toEqual([]);
    await save(page);
    expect(await stored(a)).toEqual(['Lynx rufus', 'Canis latrans']);
    draft(b, { tags: [coyote] });
    await save(await open());
    expect(await stored(b)).toEqual(['Canis latrans']);
  });

  it("doesn't take this page's own save for someone else's", async () => {
    const page = await open();
    tag(page, a, bobcat);
    act(() => page.current.saveNow());
    // While that save runs.
    tag(page, a, bobcat, coyote);
    await waitFor(async () => expect(await stored(a)).toEqual(['Lynx rufus']));
    await waitFor(() => expect(readDraft(KEY)[a.mediaID]?.base).toEqual([bobcat]));
  });
});

describe("a lab member's upload", () => {
  const [c, d] = [photo('c'), photo('d')];
  const file = `sparcd-next-ana/${labTagsKey(id, 'ben')}`;
  let withdrawn: string;
  let setUp: Media[];
  let shut: 'upload' | 'photos' | null;
  let ben: Session;
  let card: Card;
  beforeEach(() => {
    const through = globalThis.fetch;
    withdrawn = a.mediaID;
    setUp = [];
    shut = null;
    // What the gate answers (GATE.md, Lab tagging): a file that changes tags on a withdrawn photo is refused whole, and so are that photo's own files.
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const req = new Request(input, init);
      const refused =
        shut === 'upload' ||
        (req.method === 'PUT' && (shut || (await req.clone().text()).includes(withdrawn))) ||
        (req.method === 'HEAD' && req.url.includes('/Media/') && (shut || [withdrawn, ...setUp.map((m) => m.mediaID)].some((x) => req.url.includes(x))));
      if (req.url.includes('/sparcd-next-ana/') && refused) return new Response('', { status: 403 });
      return req.method === 'HEAD' ? new Response() : through(req);
    });
    ben = { ...ana, code: 'ben', name: 'Ben', bucket: ana.bucket.other('sparcd-next-ben') };
    card = {
      deployment, photos: [a, b, c, d], tags: new Map(), own: false, imageUrl: async () => '', site: { cards: new Set(), observations: [] },
      lab: { code: 'ana', name: 'Ana', bucket: ana.bucket },
    } as unknown as Card;
  });
  const tagged = () => parseTable('observations', s3.text(file)).map((o) => o.mediaID);

  it('saves the other tags when one photo is withdrawn while it is open, and says which', async () => {
    const page = await open(ben, card);
    for (const m of [a, b, c, d]) tag(page, m, bobcat);
    await save(page);
    expect([page.current.status, tagged(), page.current.withdrawn]).toEqual(['saved', [b.mediaID, c.mediaID, d.mediaID], [a.mediaID]]);
    expect(readDraft(draftKey('ben', id, 'ana'))).toEqual({});
  });

  it("saves an admin's other tags too, though an admin still sees the withdrawn photo's files", async () => {
    // Someone else tagged photo a Human since the page opened.
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => s3.fetch(new Request(input, init)));
    await saveLabTags(ana.bucket, id, 'gus', [a.mediaID], tagRows(a, [{ observationType: 'human', scientificName: 'Homo sapiens', count: 1 }], 'gus'));
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.method === 'HEAD') return new Response();
      if (req.method === 'PUT' && (await req.clone().text()).includes(withdrawn)) return new Response('', { status: 403 });
      return s3.fetch(req);
    });
    const page = await open({ ...ben, admin: true }, { ...card, photos: [a, b] });
    tag(page, a, bobcat);
    tag(page, b, bobcat);
    await save(page);
    expect([page.current.status, tagged(), page.current.withdrawn]).toEqual(['saved', [b.mediaID], [a.mediaID]]);
  });

  it('finds a withdrawn photo saved on its own', async () => {
    const page = await open(ben, card);
    tag(page, a, bobcat);
    await save(page);
    expect([page.current.status, page.current.withdrawn]).toEqual(['saved', [a.mediaID]]);
  });

  it('finds one that was the last photo left to tag, by the others in the upload', async () => {
    const page = await open(ben, { ...card, photos: [a] });
    tag(page, a, bobcat);
    await save(page);
    expect([page.current.status, page.current.withdrawn]).toEqual(['saved', [a.mediaID]]);
  });

  // Tagged Human by the owner, or by someone else.
  it.each(['false', 'true'])('finds it past the set-up shots the gate refuses too (filePublic %s)', async (filePublic) => {
    setUp = [...'0123456789'].map((x) => ({ ...photo(x), filePublic }));
    withdrawn = 'nothing';
    await savePackage(ana.bucket, { media: (stored) => [...setUp, ...stored] }, about);
    withdrawn = a.mediaID;
    const page = await open(ben, { ...card, photos: [a] });
    tag(page, a, bobcat);
    await save(page);
    // Of 11 others only one is offered, and a try asks about half of them.
    if (page.current.status === 'error') await act(() => page.current.saveNow());
    await waitFor(() => expect([page.current.status, page.current.withdrawn]).toEqual(['saved', [a.mediaID]]));
  });

  // The upload, as when tagging is off; its photos, as when the gate can't read someone's tags on it.
  it.each(['upload', 'photos'] as const)('keeps every tag waiting while the whole %s is out of reach', async (what) => {
    const page = await open(ben, card);
    shut = what;
    tag(page, a, bobcat);
    tag(page, b, bobcat);
    await save(page);
    expect([page.current.status, page.current.withdrawn, Object.keys(readDraft(draftKey('ben', id, 'ana')))]).toEqual(['error', [], [a.mediaID, b.mediaID]]);
    shut = null;
    withdrawn = 'nothing';
    await act(() => page.current.saveNow());
    await waitFor(() => expect(page.current.status).toBe('saved'));
    expect(tagged()).toEqual([a.mediaID, b.mediaID]);
  });
});

describe('two tabs on one upload', () => {
  it('keep both their unsaved edits', async () => {
    const [one, two] = [await open(), await open()];
    offline = true;
    tag(one, a, bobcat);
    tag(two, b, coyote);
    expect(Object.keys(readDraft(KEY)).sort()).toEqual([a.mediaID, b.mediaID]);
    offline = false;
    await save(one);
    await save(two);
    expect([await stored(a), await stored(b), readDraft(KEY)]).toEqual([['Lynx rufus'], ['Canis latrans'], {}]);
  });

  it("take out only what they saved: the other's edits wait on, on the same photo too", async () => {
    const [one, two] = [await open(), await open()];
    tag(one, a, bobcat);
    tag(two, a, coyote);
    tag(two, b, coyote);
    await save(one);
    expect(Object.entries(readDraft(KEY)).map(([m, d]) => [m, d.tags])).toEqual([[a.mediaID, [coyote]], [b.mediaID, [coyote]]]);
    await save(two);
    expect(two.current.conflicts.map((c) => [c.id, c.saved, c.here])).toEqual([[a.mediaID, [bobcat], [coyote]]]);
    expect(Object.keys(readDraft(KEY))).toEqual([a.mediaID]);
    expect([await stored(a), await stored(b)]).toEqual([['Lynx rufus'], ['Canis latrans']]);
  });
});

describe('a page older than the stored tags', () => {
  const human: PhotoTag = { key: 'Homo sapiens', observationType: 'human', scientificName: 'Homo sapiens', count: 1 };
  const filePublic = async (m: Media) => (await readPackage(ana.bucket)).media.find((x) => x.mediaID === m.mediaID)!.filePublic;
  /** Two computers: their drafts aren't shared. */
  const newer = async (m: Media, ...tags: PhotoTag[]) => {
    const other = await open();
    tag(other, m, ...tags);
    await save(other);
  };
  /** Refuses the next `times` writes of `name`; with `stored`, they reach storage first and only the answer is lost. */
  const failing = (name: string, times: number, stored = false) => {
    const through = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.method !== 'PUT' || !req.url.includes(name) || times-- <= 0) return through(req);
      if (stored) await through(req);
      return new Response('', { status: 403 });
    });
  };

  it('leaves tags saved elsewhere since, asks, and saves the rest of the batch', async () => {
    const page = await open();
    await newer(a, bobcat, coyote);
    act(() => void page.current.edit([a.mediaID, b.mediaID], () => [bobcat]));
    await save(page);
    expect([await stored(a), await stored(b)]).toEqual([['Lynx rufus', 'Canis latrans'], ['Lynx rufus']]);
    expect(page.current.conflicts).toEqual([{ id: a.mediaID, saved: [bobcat, coyote], here: [bobcat], at: expect.any(String) }]);
    expect([page.current.tags.get(a.mediaID), page.current.canUndo, Object.keys(readDraft(KEY))]).toEqual([[bobcat, coyote], true, [a.mediaID]]);
    // Closed without an answer, it asks again.
    expect((await open()).current.conflicts).toHaveLength(1);

    act(() => page.current.settle('here'));
    await save(page);
    expect([await stored(a), page.current.conflicts, readDraft(KEY)]).toEqual([['Lynx rufus'], [], {}]);
    act(() => void page.current.undo());
    await save(page);
    expect([await stored(a), page.current.conflicts]).toEqual([['Lynx rufus', 'Canis latrans'], []]);
  });

  it.each(['saved', 'here'] as const)('takes only the photos tagged elsewhere out of Undo, and a step with no other photo goes (%s)', async (keep) => {
    const page = await open();
    act(() => void page.current.edit([a.mediaID, b.mediaID], () => [coyote], 1));
    tag(page, a, coyote, bobcat);
    await save(page);
    await newer(a, bobcat);
    tag(page, a, coyote);
    await save(page);
    act(() => page.current.settle(keep));
    if (keep === 'here') {
      expect(page.current.tags.get(a.mediaID)).toEqual([coyote]);
      act(() => void page.current.undo());
    }
    let place: number | undefined;
    act(() => void (place = page.current.undo()));
    expect([place, page.current.canUndo]).toEqual([1, false]);
    await save(page);
    expect([await stored(a), await stored(b), page.current.conflicts]).toEqual([['Lynx rufus'], [], []]);
  });

  it('never makes a photo tagged Human elsewhere public again', async () => {
    const page = await open();
    await newer(a, human);
    tag(page, a, coyote);
    await save(page);
    expect([await stored(a), await filePublic(a), page.current.conflicts.length]).toEqual([['Homo sapiens'], 'false', 1]);
    act(() => page.current.settle('saved'));
    expect([await filePublic(a), readDraft(KEY)]).toEqual(['false', {}]);
  });

  it("asks before Undo takes off another tab's newer tag", async () => {
    const page = await open();
    tag(page, a, bobcat);
    await save(page);
    await newer(a, bobcat, coyote);
    act(() => void page.current.undo());
    await save(page);
    expect([await stored(a), page.current.conflicts.length]).toEqual([['Lynx rufus', 'Canis latrans'], 1]);
  });

  it("doesn't ask when both say the same, or an edit was undone before it saved: the stored tags show", async () => {
    const page = await open();
    await newer(a, bobcat, coyote);
    await newer(b, coyote);
    tag(page, a, coyote, bobcat);
    tag(page, b, bobcat);
    act(() => void page.current.undo());
    await save(page);
    expect([page.current.conflicts, page.current.tags.get(a.mediaID), page.current.tags.get(b.mediaID)]).toEqual([[], [bobcat, coyote], [coyote]]);
    expect([await stored(a), await stored(b), readDraft(KEY)]).toEqual([['Lynx rufus', 'Canis latrans'], ['Canis latrans'], {}]);
  });

  it.each([['datapackage.json', false], ['observations.csv', true]] as const)('never asks about its own save, when %s fails', async (name, landed) => {
    const page = await open();
    failing(name, 1, landed);
    tag(page, a, bobcat);
    await save(page);
    expect([page.current.status, await stored(a)]).toEqual(['error', ['Lynx rufus']]);
    tag(page, a, bobcat, coyote);
    act(() => page.current.saveNow());
    await waitFor(() => expect(page.current.status).toBe('saved'));
    expect([page.current.conflicts, await stored(a), readDraft(KEY)]).toEqual([[], ['Lynx rufus', 'Canis latrans'], {}]);
  });

  it('asks about the newest edit when the photo is edited again while the save runs', async () => {
    const page = await open();
    await newer(a, bobcat);
    tag(page, a, coyote);
    act(() => page.current.saveNow());
    tag(page, a, coyote, human);
    await waitFor(() => expect(page.current.status).toBe('saved'), { timeout: 4000 });
    expect(page.current.conflicts.map((c) => c.here)).toEqual([[coyote, human]]);
    expect(await stored(a)).toEqual(['Lynx rufus']);
  });

  it('holds back leaving until the person picks', async () => {
    const page = await open();
    await newer(a, bobcat);
    tag(page, a, coyote);
    let end: string | undefined;
    await act(async () => void (end = await saveEverything()));
    expect(end).toBe('asking');
    const picked = answered();
    act(() => page.current.settle('here'));
    await picked;
    await act(async () => void (end = await saveEverything()));
    expect([end, await stored(a)]).toEqual(['saved', ['Canis latrans']]);
  });

  describe("on a lab member's upload", () => {
    const file = `sparcd-next-ana/${labTagsKey(id, 'ben')}`;
    const inFile = () => parseTable('observations', s3.text(file)).map((o) => [o.mediaID[0], o.scientificName]);
    const elsewhere = (m: Media, t: PhotoTag) => saveLabTags(ana.bucket, id, 'ben', [m.mediaID], tagRows(m, [t], 'ben'));
    const card = (over: Partial<Card> = {}): Card => ({
      deployment, photos: [a, b], tags: new Map(), own: false, imageUrl: async () => '', observations: [], lab: { code: 'ana', name: 'Ana', bucket: ana.bucket }, ...over,
    });
    let ben: Session;
    beforeEach(() => void (ben = { ...ana, code: 'ben', name: 'Ben' }));

    it('leaves what the same helper saved elsewhere, and saves the rest', async () => {
      const page = await open(ben, card());
      await elsewhere(a, bobcat);
      act(() => void page.current.edit([a.mediaID, b.mediaID], () => [coyote]));
      await save(page);
      expect([inFile(), page.current.conflicts.map((c) => c.id)]).toEqual([[['a', 'Lynx rufus'], ['b', 'Canis latrans']], [a.mediaID]]);
    });

    it('looks again when the file changes between its read and its write', async () => {
      const page = await open(ben, card());
      await elsewhere(b, bobcat);
      const through = globalThis.fetch;
      let raced = false;
      vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
        const req = new Request(input, init);
        if (req.method === 'PUT' && req.url.includes('/tags/') && !raced) {
          raced = true;
          await saveLabTags(ana.bucket, id, 'ben', [a.mediaID], tagRows(a, [bobcat], 'ben'));
        }
        return through(req);
      });
      // Outside the page's lock, as another computer is.
      tag(page, a, coyote);
      await save(page);
      expect([raced, inFile(), page.current.conflicts.map((c) => c.id)]).toEqual([true, [['a', 'Lynx rufus'], ['b', 'Lynx rufus']], [a.mediaID]]);
    });

    it("doesn't ask over tags that came through a share, which the file never had", async () => {
      const page = await open(ben, card({ tags: new Map([[a.mediaID, [bobcat]]]), stored: new Map() }));
      tag(page, a, bobcat, coyote);
      await save(page);
      expect([inFile(), page.current.conflicts]).toEqual([[['a', 'Lynx rufus'], ['a', 'Canis latrans']], []]);
    });
  });
});
