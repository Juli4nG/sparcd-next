// The old SPARC'd login over its life in a tab: signed in, shown again at
// once after a reload or in a new tab, then gone with everything it read,
// whichever way and in whichever tab Next or the old storage was signed out.

import { serializeDeployments, serializeMedia } from '@sparcd/camtrap';
import { restoreSession, signOut, type Config, type Session } from '@sparcd/bucket';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_THUMBS, keepThumb, keepUpload, keptThumb } from '../src/old/cache';
import { converter, uploadId } from '../src/old/load';
import {
  cancelOld,
  followOtherTabs,
  isOldPhotoKey,
  loadOld,
  oldFile,
  oldPhotoKey,
  restoreOld,
  signInOld,
  signOutOld,
  useOld,
} from '../src/old/state';
import { useStore } from '../src/store';

// The browser pieces the bridge uses: this tab's storage, IndexedDB, and the channels between tabs.
const { tab, local, stores, otherTab, closeOtherTabs } = vi.hoisted(() => {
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
      count: () => request(() => data.size),
      // The one index: thumbnails by when they were kept.
      index: () => ({
        openCursor: () => {
          const byAge = [...data].sort(([, a], [, b]) => (a as { at: number }).at - (b as { at: number }).at);
          const r: { result?: unknown; onsuccess?: () => void } = {};
          const at = (i: number) =>
            queueMicrotask(() => {
              r.result = i < byAge.length ? { delete: () => data.delete(byAge[i][0]), continue: () => at(i + 1) } : null;
              r.onsuccess?.();
            });
          at(0);
          return r;
        },
      }),
    };
  };
  const db = {
    objectStoreNames: { contains: (name: string) => stores.has(name), [Symbol.iterator]: () => stores.keys() },
    close: () => {},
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
  // Tabs a test opens close before the next test.
  const opened: Channel[] = [];
  const otherTab = (name: string) => opened[opened.push(new Channel(name)) - 1];
  const closeOtherTabs = () => opened.splice(0).forEach((c) => channels.delete(c));
  return { tab, local, stores, otherTab, closeOtherTabs };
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

const FILES = ['UploadMeta.json', 'deployments.csv', 'media.csv', 'observations.csv'];

/** The upload's folder listed with the ETags it was kept with; any of its files read is a 404. */
const unchanged = (req: Request) =>
  new URL(req.url).searchParams.has('list-type')
    ? new Response(`<ListBucketResult><Prefix>${UPLOAD}</Prefix>${FILES.map((f) => `<Contents><Key>${UPLOAD}${f}</Key><ETag>&quot;1&quot;</ETag></Contents>`).join('')}</ListBucketResult>`)
    : new Response('', { status: 404 });

const named = () => new Response('{"nameProperty":"Canyon Cameras"}', { headers: { etag: '"1"' } });

/**
 * Old storage with `buckets` (one collection of one upload), answering its
 * collection.json with `collection` and its upload's folder and files with
 * `upload`, by default unchanged; every request is kept.
 */
function oldStorage({
  hold,
  buckets = [BUCKET],
  collection = named,
  upload = unchanged,
}: { hold?: Promise<void>; buckets?: string[]; collection?: () => Response; upload?: (req: Request) => Response } = {}): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request) => {
      requests.push(req);
      await hold;
      const url = new URL(req.url);
      if (url.pathname.endsWith('/collection.json')) return collection();
      if (url.pathname.includes('/Uploads/') || url.searchParams.get('prefix') === UPLOAD) return upload(req);
      if (url.searchParams.get('list-type')) return new Response(`<ListBucketResult><CommonPrefixes><Prefix>${UPLOAD}</Prefix></CommonPrefixes></ListBucketResult>`);
      return new Response(`<ListAllMyBucketsResult><Buckets>${buckets.map((b) => `<Bucket><Name>${b}</Name></Bucket>`).join('')}</Buckets></ListAllMyBucketsResult>`);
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

/** The requests about the upload: a listing of its folder, or the name of a file read. */
const checks = (requests: Request[]) =>
  requests.flatMap((r) => {
    const url = new URL(r.url);
    if (url.searchParams.get('prefix') === UPLOAD) return ['list'];
    return url.pathname.includes('/Uploads/') ? [url.pathname.slice(url.pathname.lastIndexOf('/') + 1)] : [];
  });

type Ask = { type: 'ask'; id: string; owner: string; endpoint: string };

beforeEach(async () => {
  closeOtherTabs();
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

  it('reads no photo of an earlier sign-in, even for the same login again', async () => {
    oldStorage();
    const { signal } = new AbortController();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    const before = oldPhotoKey(BUCKET, 'Collections/a.jpg');
    expect(isOldPhotoKey(before)).toBe(true);
    signOutOld();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    expect(oldPhotoKey(BUCKET, 'Collections/a.jpg')).not.toBe(before);
    await expect(oldFile(before, signal)).rejects.toThrow('Signed out');
  });
});

describe("with no Explorer open", () => {
  const signedInBefore = async () => {
    tab.setItem(LOGIN_KEY, saved());
    await keepUpload(await keptUpload(), new AbortController().signal);
    await keepThumb('t', new Blob(), new AbortController().signal);
    expect([kept('uploads'), kept('thumbs')]).toEqual([1, 1]);
  };

  it("goes, with all it read, at a Logout in the Tagger, Uploader or Admin", async () => {
    await signedInBefore();
    signOut();
    await vi.waitFor(() => expect([tab.getItem(LOGIN_KEY), kept('uploads'), kept('thumbs')]).toEqual([null, 0, 0]));
  });

  it('goes from a tab that was asleep at the Logout, when it next looks for a sign-in', async () => {
    tab.setItem(LOGIN_KEY, saved());
    expect(await restoreSession({} as Config)).toBeNull();
    expect(tab.getItem(LOGIN_KEY)).toBeNull();
  });

  it('goes from a tab that was on another website at the Logout, though the same person has signed in again since', async () => {
    oldStorage();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    const kept = tab.getItem(LOGIN_KEY)!;
    signOut();
    tab.setItem(LOGIN_KEY, kept);
    useOld.setState({ server: null });
    await restoreOld(SESSION, ENDPOINT);
    expect([useOld.getState().server, tab.getItem(LOGIN_KEY)]).toEqual([null, null]);
  });

  it("goes when the next person to open the Explorer isn't the one it belongs to", async () => {
    await signedInBefore();
    await restoreOld({ ...SESSION, code: 'ben' } as Session, ENDPOINT);
    await vi.waitFor(() => expect([tab.getItem(LOGIN_KEY), kept('uploads'), kept('thumbs')]).toEqual([null, 0, 0]));
  });
});

describe('after a reload', () => {
  it('shows what this device kept before the old server answers, then keeps it when nothing changed', async () => {
    const upload = await keptUpload();
    await keepUpload(upload, new AbortController().signal);
    tab.setItem(LOGIN_KEY, saved());
    let answer!: () => void;
    const requests = oldStorage({ hold: new Promise((r) => (answer = r)) });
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
    expect(checks(requests)).toEqual(['list']);
  });

  it('checks a kept upload whose photos are all outside the dates by listing its folder', async () => {
    await keepUpload(await keptUpload(), new AbortController().signal);
    tab.setItem(LOGIN_KEY, saved({ from: '2023-01-01', to: '2023-12-31' }));
    const requests = oldStorage();
    await restoreOld(SESSION, ENDPOINT);
    expect(checks(requests)).toEqual(['list']);
    expect(useStore.getState().old!.people[0].rows.media).toHaveLength(0);
  });

  it('lets a picked collection the old login no longer lists go from what is shown, the picks and this device', async () => {
    await keepUpload(await keptUpload(), new AbortController().signal);
    tab.setItem(LOGIN_KEY, saved());
    // Out of reach for now: it stays.
    oldStorage({ collection: () => new Response('', { status: 503 }) });
    await restoreOld(SESSION, ENDPOINT);
    expect(useStore.getState().old!.people[0].rows.media).toHaveLength(1);
    expect(useOld.getState().picked).toEqual([UUID]);
    signOutOld(false);
    await settle();
    await keepUpload(await keptUpload(), new AbortController().signal);
    tab.setItem(LOGIN_KEY, saved());
    oldStorage({ buckets: [] });
    await restoreOld(SESSION, ENDPOINT);
    expect(useStore.getState().old).toBeNull();
    expect(useOld.getState().picked).toEqual([]);
    expect(JSON.parse(tab.getItem(LOGIN_KEY)!).picked).toEqual([]);
    expect(JSON.parse(local.getItem('sparcd-next.old-sparcd-picks')!).picked).toEqual([]);
    await settle();
    expect(kept('uploads')).toBe(0);
  });

  it('lets an upload the old login may no longer read go, and keeps one out of reach', async () => {
    for (const [status, rows] of [[503, 1], [403, 0]]) {
      await keepUpload(await keptUpload(), new AbortController().signal);
      tab.setItem(LOGIN_KEY, saved());
      oldStorage({ upload: () => new Response('', { status }) });
      await restoreOld(SESSION, ENDPOINT);
      expect(useStore.getState().old!.people[0].rows.media).toHaveLength(rows);
      // What stays is said to be as kept.
      expect(useOld.getState()).toMatchObject({ checking: false, unchecked: rows === 1 });
      await settle();
      expect(kept('uploads')).toBe(rows);
      signOutOld();
      await settle();
    }
  });

  it('keeps showing what was kept when the old server is out of reach, and says the check didn\'t finish', async () => {
    await keepUpload(await keptUpload(), new AbortController().signal);
    tab.setItem(LOGIN_KEY, saved());
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await restoreOld(SESSION, ENDPOINT);
    expect(useStore.getState().old!.people[0].rows.media.map((m) => m.fileName)).toEqual(['0.jpg']);
    expect(useOld.getState()).toMatchObject({ checking: false, unchecked: true, error: null });
  });

  it('reads with progress when this device kept nothing of the picks', async () => {
    tab.setItem(LOGIN_KEY, saved());
    let answer!: () => void;
    oldStorage({ hold: new Promise((r) => (answer = r)) });
    const restoring = restoreOld(SESSION, ENDPOINT);
    await vi.waitFor(() => expect(useOld.getState().progress).not.toBeNull());
    expect(useOld.getState().checking).toBe(false);
    answer();
    await restoring;
    expect(useOld.getState().progress).toBeNull();
  });
});

describe('a load from the dialog', () => {
  it('shows the collections this device kept at once, and checks them after', async () => {
    oldStorage();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    await keepUpload(await keptUpload(), new AbortController().signal);
    let answer!: () => void;
    const requests = oldStorage({ hold: new Promise((r) => (answer = r)) });
    const loading = loadOld([UUID], '2024-06-01', '2024-06-30');
    await vi.waitFor(() => expect(useStore.getState().old).not.toBeNull());
    const shown = useStore.getState().old!;
    expect(shown.people[0].rows.media.map((m) => m.fileName)).toEqual(['1.jpg']);
    expect(useOld.getState()).toMatchObject({ progress: null, checking: true, picked: [UUID], from: '2024-06-01' });
    answer();
    await loading;
    expect(useStore.getState().old).toBe(shown);
    expect(useOld.getState()).toMatchObject({ checking: false, unchecked: false });
    expect(checks(requests)).toEqual(['list']);
  });
});

describe('a new tab', () => {
  it('asks for the old login as its Next person and old server, takes only the reply to its ask, and never keeps it in localStorage', async () => {
    oldStorage();
    const other = otherTab('sparcd-next-old-sparcd');
    const asked: Ask[] = [];
    other.addEventListener('message', ({ data }) => {
      const ask = data as Ask;
      if (ask.type !== 'ask') return;
      asked.push(ask);
      other.postMessage({ type: 'login', id: `not-${ask.id}`, saved: JSON.parse(saved({ login: 'someone-else' })) });
      other.postMessage({ type: 'login', id: ask.id, saved: JSON.parse(saved({ picked: undefined })) });
    });
    followOtherTabs()();
    await restoreOld(SESSION, ENDPOINT);
    expect(asked).toEqual([{ type: 'ask', id: expect.any(String), owner: 'ana', endpoint: ENDPOINT }]);
    expect(useOld.getState().server?.login).toBe('oldlogin');
    expect(tab.getItem(LOGIN_KEY)).toContain('oldpass');
    expect(local.values().join()).not.toContain('oldpass');
  });

  it('hands its old login only to a tab signed in to Next as the same person, for the same old server', async () => {
    oldStorage();
    followOtherTabs()();
    await signInOld(ENDPOINT, 'oldlogin', 'oldpass');
    const other = otherTab('sparcd-next-old-sparcd');
    const replies: { id: string; saved: { password: string } }[] = [];
    other.addEventListener('message', ({ data }) => replies.push(data as (typeof replies)[number]));
    other.postMessage({ type: 'ask', id: '1', owner: 'ben', endpoint: ENDPOINT });
    other.postMessage({ type: 'ask', id: '2', owner: 'ana', endpoint: 'https://other.example.org' });
    other.postMessage({ type: 'ask', id: '3', owner: 'ana', endpoint: ENDPOINT });
    expect(replies.map((r) => [r.id, r.saved.password])).toEqual([['3', 'oldpass']]);
  });

  it('brings no old login back from a reply landing after the old sign-out or another Next sign-in, and waits for no other ask', async () => {
    oldStorage();
    const other = otherTab('sparcd-next-old-sparcd');
    const asked: Ask[] = [];
    other.addEventListener('message', ({ data }) => (data as Ask).type === 'ask' && asked.push(data as Ask));
    const reply = (ask: Ask) => other.postMessage({ type: 'login', id: ask.id, saved: JSON.parse(saved({ picked: undefined })) });
    for (const end of [() => signOutOld(), () => useStore.getState().setSession({ ...SESSION, code: 'ben' } as Session)]) {
      asked.length = 0;
      useStore.getState().setSession(SESSION);
      const restoring = restoreOld(SESSION, ENDPOINT);
      end();
      await restoring;
      reply(asked[0]);
      expect(useOld.getState().server).toBeNull();
      expect(tab.getItem(LOGIN_KEY)).toBeNull();
    }
    // Two at once: each is answered by its own reply, not left to time out.
    asked.length = 0;
    useStore.getState().setSession(SESSION);
    const both = Promise.all([restoreOld(SESSION, ENDPOINT), restoreOld(SESSION, ENDPOINT)]);
    asked.forEach(reply);
    expect(await Promise.race([both.then(() => 'answered'), new Promise((r) => setTimeout(r, 100, 'timed out'))])).toBe('answered');
    expect(useOld.getState().server?.login).toBe('oldlogin');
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

describe('grid pictures kept on this device', () => {
  it('are a set number at most, the oldest let go first', async () => {
    const thumbs = new Map<string, unknown>();
    stores.set('thumbs', thumbs);
    const blob = new Blob(['small']);
    for (let i = 0; i < MAX_THUMBS; i++) thumbs.set(`t${i}`, { at: i, blob });
    await keepThumb('newest', blob, new AbortController().signal);
    await settle();
    expect(thumbs.size).toBe(MAX_THUMBS);
    expect([thumbs.has('t0'), thumbs.has('t1')]).toEqual([false, true]);
    expect(await keptThumb('newest')).toBe(blob);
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
