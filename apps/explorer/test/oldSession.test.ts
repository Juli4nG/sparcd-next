// The old SPARC'd login over its life in a tab: signed in, shown again at
// once after a reload or in a new tab, then gone with everything it read,
// whichever way and in whichever tab Next or the old storage was signed out.

import { serializeDeployments, serializeMedia } from '@sparcd/camtrap';
import type { Session } from '@sparcd/bucket';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keepUpload } from '../src/old/cache';
import { converter, uploadId } from '../src/old/load';
import {
  cancelOld,
  followOtherTabs,
  isOldPhotoKey,
  loadOld,
  oldPhotoKey,
  presignOld,
  restoreOld,
  signInOld,
  signOutOld,
  useOld,
} from '../src/old/state';
import { useStore } from '../src/store';

// The browser pieces the bridge uses: this tab's storage, IndexedDB, and the channels between tabs.
const { tab, local, stores, otherTab } = vi.hoisted(() => {
  const storage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
      values: () => [...data.values()],
    };
  };
  const tab = storage();
  const local = storage();
  const stores = new Map<string, Map<string, unknown>>();
  const storeOf = (name: string) => stores.get(name) ?? stores.set(name, new Map()).get(name)!;
  const request = <T>(run: () => T) => {
    const r: { result?: T; onsuccess?: () => void } = {};
    queueMicrotask(() => {
      r.result = run();
      r.onsuccess?.();
    });
    return r;
  };
  const objectStore = (name: string) => {
    const data = storeOf(name);
    return {
      get: (k: string) => request(() => data.get(k)),
      getAll: () => request(() => [...data.values()]),
      put: (v: unknown, k: string) => request(() => void data.set(k, v)),
      delete: (k: string) => request(() => void data.delete(k)),
      clear: () => request(() => data.clear()),
    };
  };
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: storeOf,
    transaction: () => {
      const tx: { objectStore: typeof objectStore; oncomplete?: () => void } = { objectStore };
      setTimeout(() => tx.oncomplete?.());
      return tx;
    },
  };
  // Delivered at once to every other channel of the same name, as between tabs.
  const channels = new Set<Channel>();
  class Channel {
    private readonly listeners: ((e: { data: unknown }) => void)[] = [];
    constructor(readonly name: string) {
      channels.add(this);
    }
    addEventListener(_type: string, listener: (e: { data: unknown }) => void) {
      this.listeners.push(listener);
    }
    postMessage(data: unknown) {
      for (const c of channels) if (c !== this && c.name === this.name) c.listeners.forEach((l) => l({ data }));
    }
  }
  vi.stubGlobal('sessionStorage', tab);
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('indexedDB', { open: () => request(() => db) });
  vi.stubGlobal('BroadcastChannel', Channel);
  return { tab, local, stores, otherTab: (name: string) => new Channel(name) };
});

const ENDPOINT = 'https://old.example.org';
const UUID = '0c0ffee0-0000-4000-8000-00000000abcd';
const BUCKET = `sparcd-${UUID}`;
const UPLOAD = `Collections/${UUID}/Uploads/2024.02.01.09.00.00_oldtagger/`;
const LOGIN_KEY = 'sparcd-next.old-sparcd';
const LAB = { title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] };
const COLLECTION = { uuid: UUID, bucket: BUCKET, name: 'Canyon Cameras' };
const SESSION = { code: 'ana', name: 'Ana', settings: { getText: async () => null } } as unknown as Session;

const kept = (name: string) => stores.get(name)?.size ?? 0;

/** Old storage with one collection of one upload, answering 304 to its ETag; every request is kept. */
function oldStorage(hold?: Promise<void>): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      requests.push(req);
      await hold;
      const url = new URL(req.url);
      if (url.pathname.endsWith('/collection.json')) return new Response('{"nameProperty":"Canyon Cameras"}', { headers: { etag: '"1"' } });
      if (url.searchParams.get('list-type')) return new Response(`<ListBucketResult><CommonPrefixes><Prefix>${UPLOAD}</Prefix></CommonPrefixes></ListBucketResult>`);
      if (url.pathname.includes('/Uploads/')) return req.headers.get('if-none-match') === '"1"' ? new Response(null, { status: 304 }) : new Response('', { status: 404 });
      return new Response(`<ListAllMyBucketsResult><Buckets><Bucket><Name>${BUCKET}</Name></Bucket></Buckets></ListAllMyBucketsResult>`);
    }),
  );
  return requests;
}

/** The upload as an earlier visit kept it. */
async function keptUpload() {
  const conv = await converter({ lab: LAB, species: [], sitesCsv: null });
  const deployments = serializeDeployments([{ deploymentId: `${UUID}:ABQ15`, locationId: 'ABQ15', locationName: 'Arroyo 15', latitude: 31.5, longitude: -110.2, elevation: 0 }]);
  const media = serializeMedia(
    ['2024-01-10T08:00:00', '2024-06-10T08:00:00'].map((timestamp, i) => ({ mediaId: `${UPLOAD}${i}.jpg`, deploymentId: `${UUID}:ABQ15`, mediaPath: `${UPLOAD}${i}.jpg`, fileName: `${i}.jpg`, timestamp, mimeType: 'image/jpeg' })),
  );
  return conv.convert(uploadId(ENDPOINT, BUCKET, UPLOAD), UPLOAD, ['"1"', '"1"', '"1"', '"1"'], ['{}', deployments, media, '']);
}

const saved = (over: object = {}) =>
  JSON.stringify({ endpoint: ENDPOINT, login: 'oldlogin', password: 'oldpass', owner: 'ana', collections: [COLLECTION], skipped: 0, picked: [UUID], from: '2024-01-01', to: '2024-03-31', ...over });

const settle = () => new Promise((r) => setTimeout(r));

beforeEach(async () => {
  signOutOld();
  await settle();
  tab.clear();
  local.clear();
  useStore.getState().setSession(SESSION);
  useStore.setState({ settings: { lab: LAB, species: [] } });
});

describe("the old SPARC'd login", () => {
  it('goes, with what it read, when another tab signs out of Next', async () => {
    oldStorage();
    expect(await signInOld(ENDPOINT, 'oldlogin', 'oldpass')).toBeNull();
    expect(tab.getItem(LOGIN_KEY)).toContain('oldpass');
    await settle();
    expect(kept('objects')).toBe(1);
    const stop = followOtherTabs();
    const next = otherTab('sparcd-connection-live');
    const config = { endpoint: 'https://server.example.org', accessKey: 'ana', secretKey: 'secret', region: 'us-east-1', forcePathStyle: true };
    next.postMessage({ protocol: 1, type: 'connect', connected: true, revision: { counter: 1, id: 'a' }, config });
    expect(tab.getItem(LOGIN_KEY)).not.toBeNull();
    next.postMessage({ protocol: 1, type: 'disconnect', connected: false, revision: { counter: 2, id: 'b' } });
    stop();
    expect(tab.getItem(LOGIN_KEY)).toBeNull();
    expect(useOld.getState().server).toBeNull();
    await settle();
    expect(kept('objects')).toBe(0);
  });

  it('stops its requests at sign-out, and keeps no reply that lands after', async () => {
    oldStorage();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    const server = useOld.getState().server!;
    const signals: AbortSignal[] = [];
    let land!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((_req: Request, init: RequestInit) => {
        signals.push(init.signal!);
        // A reply already on its way, which the abort no longer stops.
        return new Promise<Response>((resolve) => (land = () => resolve(new Response('late', { headers: { etag: '"2"' } }))));
      }),
    );
    const reading = server.getText(BUCKET, 'Collections/late.csv');
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    signOutOld();
    expect(signals[0].aborted).toBe(true);
    land();
    expect(await reading).toBe('late');
    await keepUpload(await keptUpload(), server.session);
    await settle();
    expect(kept('objects')).toBe(0);
    expect(kept('uploads')).toBe(0);
  });

  it('signs no photo of an earlier sign-in, even for the same login again', async () => {
    oldStorage();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    const before = oldPhotoKey(BUCKET, 'Collections/a.jpg');
    expect(isOldPhotoKey(before)).toBe(true);
    expect(await presignOld(before)).toMatch(/^https:\/\/old\.example\.org\/sparcd-.*X-Amz-Signature=/);
    signOutOld();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    expect(oldPhotoKey(BUCKET, 'Collections/a.jpg')).not.toBe(before);
    await expect(presignOld(before)!).rejects.toThrow();
    expect(presignOld('sparcd-next-ana/Media/abc/thumb.jpg')).toBeNull();
  });
});

describe('after a reload', () => {
  it('shows what this device kept before the old server answers, then keeps it when nothing changed', async () => {
    const upload = await keptUpload();
    await keepUpload(upload, new AbortController().signal);
    tab.setItem(LOGIN_KEY, saved());
    let answer!: () => void;
    const requests = oldStorage(new Promise((r) => (answer = r)));
    const restoring = restoreOld(SESSION, ENDPOINT);
    await vi.waitFor(() => expect(useStore.getState().old).not.toBeNull());
    const shown = useStore.getState().old!;
    // Cut to the dates picked: the June photo isn't in.
    expect(shown.people[0].rows.media.map((m) => m.fileName)).toEqual(['0.jpg']);
    expect(useOld.getState().checking).toBe(true);
    answer();
    await restoring;
    expect(useStore.getState().old).toBe(shown);
    expect(useOld.getState().checking).toBe(false);
    const asked = requests.filter((r) => r.url.includes('/Uploads/') && !r.url.includes('list-type'));
    expect(asked.map((r) => r.headers.get('if-none-match'))).toEqual(['"1"', '"1"', '"1"', '"1"']);
  });

  it('skips a kept upload whose photos are all outside the dates', async () => {
    await keepUpload(await keptUpload(), new AbortController().signal);
    tab.setItem(LOGIN_KEY, saved({ from: '2023-01-01', to: '2023-12-31' }));
    const requests = oldStorage();
    await restoreOld(SESSION, ENDPOINT);
    expect(requests.some((r) => r.url.includes('UploadMeta.json'))).toBe(false);
    expect(useStore.getState().old!.people[0].rows.media).toHaveLength(0);
  });
});

describe('a new tab', () => {
  it("gets the old login from a tab that has it, for the same Next person only, and never in localStorage", async () => {
    oldStorage();
    const other = otherTab('sparcd-next-old-sparcd');
    let owner = 'ben';
    other.addEventListener('message', ({ data }) => {
      if ((data as { type: string }).type === 'ask') other.postMessage({ type: 'login', saved: JSON.parse(saved({ owner })) });
    });
    followOtherTabs()();
    await restoreOld(SESSION, ENDPOINT);
    expect(useOld.getState().server).toBeNull();
    owner = 'ana';
    await restoreOld(SESSION, ENDPOINT);
    expect(useOld.getState().server?.login).toBe('oldlogin');
    expect(tab.getItem(LOGIN_KEY)).toContain('oldpass');
    expect(local.values().join()).not.toContain('oldpass');
  });

  it('signs out of old SPARC\'d when another tab does, and tells the others when it does', async () => {
    oldStorage();
    const other = otherTab('sparcd-next-old-sparcd');
    const heard: unknown[] = [];
    other.addEventListener('message', ({ data }) => heard.push(data));
    followOtherTabs()();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    other.postMessage({ type: 'signout' });
    expect(useOld.getState().server).toBeNull();
    expect(tab.getItem(LOGIN_KEY)).toBeNull();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    signOutOld();
    expect(heard).toContainEqual({ type: 'signout' });
  });
});

describe('a load', () => {
  it('stops at Cancel and leaves what was shown', async () => {
    oldStorage();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_req: Request, init: RequestInit) =>
          new Promise((_, reject) => {
            signals.push(init.signal!);
            init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
          }),
      ),
    );
    const loading = loadOld([UUID], '2024-01-01', '2024-12-31');
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(useOld.getState().progress).not.toBeNull();
    cancelOld();
    await loading;
    expect(signals[0].aborted).toBe(true);
    expect(useOld.getState()).toMatchObject({ progress: null, error: null, picked: [] });
    expect(useStore.getState().old).toBeNull();
  });
});
