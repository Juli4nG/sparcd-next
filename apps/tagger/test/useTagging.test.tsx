// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readPackage, savePackage, signIn, type Deployment, type Lab, type Media, type Session } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { loadCard, type Card } from '../src/data/card';
import { draftKey, readDraft } from '../src/data/draft';
import type { PhotoTag } from '../src/data/tags';
import { useTagging } from '../src/data/useTagging';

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
    expect(readDraft(KEY)).toEqual({});
    expect([await stored(a), await stored(b)]).toEqual([['Canis latrans'], ['Canis latrans']]);
  });
});
