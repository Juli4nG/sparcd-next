// What this device keeps of the old SPARC'd storage, so a second visit is
// quick: small files by ETag, each upload converted to Next rows, and photo
// thumbnails. IndexedDB can be missing or refuse (private windows, blocked
// site data): then nothing is kept and everything is read from the server.

import type { PackageRows, Species } from '@sparcd/bucket';

const DB = 'sparcd-explorer-old-sparcd';
const OBJECTS = 'objects';
const UPLOADS = 'uploads';
const THUMBS = 'thumbs';
const STORES = [OBJECTS, UPLOADS, THUMBS];
/** The thumbnails' index by when each was kept. */
const BY_AGE = 'at';
/** Thumbnails kept at most, the oldest let go first, so they can't crowd out the converted uploads. */
export const MAX_THUMBS = 20_000;

type KeptThumb = { at: number; blob: Blob };

export type Kept = { etag: string; text: string };

/** One upload as Next rows, with what it was made from. */
export type KeptUpload = {
  /** `endpoint|bucket|prefix`. */
  id: string;
  /** A hash of the lab settings the rows were converted with: sites, species, rounding and time zone. */
  basis: string;
  /** ETags of UploadMeta.json, deployments.csv, media.csv and observations.csv; null for a file that isn't there. */
  etags: (string | null)[];
  /** Camera-local dates of its first and last photo; null when no photo has a readable time. */
  first: string | null;
  last: string | null;
  /** Every photo with a readable time, whatever its date. */
  rows: PackageRows;
  /** Animals the lab's list doesn't have, as its tags name them. */
  species: Species[];
  /** Deployments whose site code isn't on the lab's list. */
  unknown: string[];
  /** Photos left out for a time that can't be read. */
  untimed: number;
};

let opened: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 4);
      req.onupgradeneeded = () => {
        const d = req.result;
        for (const name of [OBJECTS, UPLOADS]) if (!d.objectStoreNames.contains(name)) d.createObjectStore(name);
        // Version 2 kept thumbnails with no time to let the oldest go by; version 3, some with camera data in them.
        if (d.objectStoreNames.contains(THUMBS)) d.deleteObjectStore(THUMBS);
        d.createObjectStore(THUMBS).createIndex(BY_AGE, 'at');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

function run<T>(store: string, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise((resolve) => {
        if (!d) return resolve(undefined);
        try {
          const req = work(d.transaction(store, mode).objectStore(store));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

/** Writes are dropped once `session` has ended, so a reply landing after sign-out isn't kept. */
const write = (store: string, session: AbortSignal, work: (store: IDBObjectStore) => IDBRequest): Promise<unknown> =>
  session.aborted ? Promise.resolve() : run(store, 'readwrite', work);

export const cached = (id: string): Promise<Kept | undefined> => run<Kept>(OBJECTS, 'readonly', (s) => s.get(id));
export const keep = (id: string, value: Kept, session: AbortSignal): Promise<unknown> => write(OBJECTS, session, (s) => s.put(value, id));

/** Every kept upload, in one read. */
export const keptUploads = async (): Promise<KeptUpload[]> => (await run<KeptUpload[]>(UPLOADS, 'readonly', (s) => s.getAll())) ?? [];
export const keepUpload = (upload: KeptUpload, session: AbortSignal): Promise<unknown> => write(UPLOADS, session, (s) => s.put(upload, upload.id));
export const dropUpload = (id: string, session: AbortSignal): Promise<unknown> => write(UPLOADS, session, (s) => s.delete(id));

export const keptThumb = async (id: string): Promise<Blob | undefined> => (await run<KeptThumb>(THUMBS, 'readonly', (s) => s.get(id)))?.blob;

/** Keeps a thumbnail, and lets the oldest go past `MAX_THUMBS`. */
export const keepThumb = (id: string, blob: Blob, session: AbortSignal): Promise<unknown> =>
  write(THUMBS, session, (s) => {
    const put = s.put({ at: Date.now(), blob } satisfies KeptThumb, id);
    const count = s.count();
    count.onsuccess = () => {
      let over = count.result - MAX_THUMBS;
      if (over <= 0) return;
      const oldest = s.index(BY_AGE).openCursor();
      oldest.onsuccess = () => {
        if (!oldest.result || over-- <= 0) return;
        oldest.result.delete();
        oldest.result.continue();
      };
    };
    return put;
  });

/** Nothing of the old storage stays on this device once its login is let go. */
export const forgetAll = (): Promise<unknown> =>
  db().then(
    (d) =>
      new Promise((resolve) => {
        if (!d) return resolve(undefined);
        try {
          const tx = d.transaction(STORES, 'readwrite');
          for (const name of STORES) tx.objectStore(name).clear();
          tx.oncomplete = tx.onerror = tx.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
