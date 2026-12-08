// Old SPARC'd files kept on this device by ETag, so loading again is quick.
// IndexedDB can be missing or refuse (private windows, blocked site data):
// then nothing is kept and everything is read from the server.

const DB = 'sparcd-explorer-old-sparcd';
const STORE = 'objects';

export type Kept = { etag: string; text: string };

let opened: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise((resolve) => {
        if (!d) return resolve(undefined);
        try {
          const req = work(d.transaction(STORE, mode).objectStore(STORE));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

export const cached = (id: string): Promise<Kept | undefined> => run<Kept>('readonly', (s) => s.get(id));

/** Dropped once `session` has ended, so a reply landing after sign-out isn't kept. */
export const keep = (id: string, value: Kept, session: AbortSignal): Promise<unknown> =>
  session.aborted ? Promise.resolve() : run('readwrite', (s) => s.put(value, id));

/** Nothing of the old storage stays on this device once its login is let go. */
export const forgetAll = (): Promise<unknown> => run('readwrite', (s) => s.clear());
