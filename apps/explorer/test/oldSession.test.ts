// The old SPARC'd login over its life in a tab: signed in, then gone with
// everything it read, whichever way Next or the old storage was signed out.

import type { Session } from '@sparcd/bucket';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { followNextSignOut, isOldPhotoKey, oldPhotoKey, presignOld, signInOld, signOutOld, useOld } from '../src/old/state';
import { useStore } from '../src/store';

// The browser pieces the bridge uses: this tab's storage, IndexedDB, and the channel tabs sign out over.
const { tab, kept, deliver } = vi.hoisted(() => {
  const storage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    };
  };
  const tab = storage();
  const kept = new Map<string, unknown>();
  const request = <T>(run: () => T) => {
    const r: { result?: T; onsuccess?: () => void } = {};
    queueMicrotask(() => {
      r.result = run();
      r.onsuccess?.();
    });
    return r;
  };
  const store = {
    get: (k: string) => request(() => kept.get(k)),
    put: (v: unknown, k: string) => request(() => void kept.set(k, v)),
    clear: () => request(() => kept.clear()),
  };
  const db = { transaction: () => ({ objectStore: () => store }), createObjectStore: () => store };
  const listeners: ((e: { data: unknown }) => void)[] = [];
  class Channel {
    addEventListener(_type: string, listener: (e: { data: unknown }) => void) {
      listeners.push(listener);
    }
    postMessage() {}
  }
  vi.stubGlobal('sessionStorage', tab);
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('indexedDB', { open: () => request(() => db) });
  vi.stubGlobal('BroadcastChannel', Channel);
  return { tab, kept, deliver: (data: unknown) => listeners.forEach((l) => l({ data })) };
});

const ENDPOINT = 'https://old.example.org';
const UUID = '0c0ffee0-0000-4000-8000-00000000abcd';
const BUCKET = `sparcd-${UUID}`;
const LOGIN_KEY = 'sparcd-next.old-sparcd';

/** Old storage with one collection; every request's signal is kept. */
function oldStorage(): AbortSignal[] {
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (req: Request, init: RequestInit) => {
      signals.push(init.signal!);
      return req.url.endsWith('/collection.json')
        ? new Response('{"nameProperty":"Canyon Cameras"}', { headers: { etag: '"1"' } })
        : new Response(`<ListAllMyBucketsResult><Buckets><Bucket><Name>${BUCKET}</Name></Bucket></Buckets></ListAllMyBucketsResult>`);
    }),
  );
  return signals;
}

const settle = () => new Promise((r) => setTimeout(r));

beforeEach(async () => {
  signOutOld();
  await settle();
  tab.clear();
  useStore.getState().setSession({ code: 'ana', name: 'Ana' } as Session);
});

describe("the old SPARC'd login", () => {
  it('goes, with what it read, when another tab signs out of Next', async () => {
    oldStorage();
    expect(await signInOld(ENDPOINT, 'oldlogin', 'oldpass')).toBeNull();
    expect(tab.getItem(LOGIN_KEY)).toContain('oldpass');
    await settle();
    expect(kept.size).toBe(1);
    const stop = followNextSignOut();
    const config = { endpoint: 'https://server.example.org', accessKey: 'ana', secretKey: 'secret', region: 'us-east-1', forcePathStyle: true };
    deliver({ protocol: 1, type: 'connect', connected: true, revision: { counter: 1, id: 'a' }, config });
    expect(tab.getItem(LOGIN_KEY)).not.toBeNull();
    deliver({ protocol: 1, type: 'disconnect', connected: false, revision: { counter: 2, id: 'b' } });
    stop();
    expect(tab.getItem(LOGIN_KEY)).toBeNull();
    expect(useOld.getState().server).toBeNull();
    await settle();
    expect(kept.size).toBe(0);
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
    await settle();
    expect(kept.size).toBe(0);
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
