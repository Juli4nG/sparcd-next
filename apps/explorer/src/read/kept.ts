// What this computer keeps between visits while a kept sign-in lasts: the files
// as downloaded, and the model last shown. IndexedDB can be missing or refuse
// (private windows, a full disk): then nothing is kept and everything is
// downloaded. Logout deletes it all (`forgetLists`).

import { KEPT_LISTS } from '@sparcd/bucket';
import type { Detection, Model, Photo } from '@/data/model';
import type { LabSettings } from '@/data/people';
import type { File } from './lists';

/** A model in pieces small enough to hand to the page without holding it up. */
export type Pieces = { rest: Omit<Model, 'photos' | 'detections'>; photos: Photo[][]; detections: Detection[][] };

/** The model last shown, and the `version` of the lists it was made from. `checkedAt` is the last time that was known to be all there is. */
export type Shown = { version: string; settings: LabSettings; pieces: Pieces; checkedAt: number };

export type Kept = {
  /** What was kept for this sign-in. Anyone else's is deleted. */
  load: () => Promise<{ files: Map<string, File>; shown: Shown | null }>;
  /** Keep these files and no others. Only the ones not kept yet are written. */
  saveFiles: (files: Map<string, File>) => Promise<void>;
  saveShown: (shown: Shown) => Promise<void>;
  /** At this time the lists were still this version. */
  saveChecked: (version: string, at: number) => Promise<void>;
  forget: () => Promise<void>;
};

export const NOTHING_KEPT: Kept = {
  load: async () => ({ files: new Map(), shown: null }),
  saveFiles: async () => {},
  saveShown: async () => {},
  saveChecked: async () => {},
  forget: async () => {},
};

const STORES = ['owner', 'files', 'shown'] as const;
/** A delete that a sleeping tab holds up holds up every open after it. */
const OPEN_WAIT_MS = 3000;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let late = false;
    setTimeout(() => {
      late = true;
      reject(new Error('IndexedDB is busy'));
    }, OPEN_WAIT_MS);
    const req = indexedDB.open(KEPT_LISTS, 1);
    req.onupgradeneeded = () => STORES.forEach((name) => req.result.createObjectStore(name));
    req.onsuccess = () => {
      if (late) return req.result.close();
      // A Logout, here or in another tab, waits for this. It is never opened again after that.
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
}

/** When the model kept was last known to be all there is. */
type Checked = { version: string; at: number };

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
  });

const result = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/**
 * `owner` is the sign-in and what it may read: kept files answer to no other. `app` is this version of the
 * Explorer, since another may make its model differently.
 */
export function keptOn(owner: string, app: string): Kept {
  const db = open();
  const saved = new Map<string, string>();
  /** Keeping is a help, never a need. */
  const quietly = <T>(work: (db: IDBDatabase) => Promise<T>, otherwise: T): Promise<T> => db.then(work).catch(() => otherwise);

  const clear = async (d: IDBDatabase) => {
    const tx = d.transaction(STORES, 'readwrite');
    STORES.forEach((name) => tx.objectStore(name).clear());
    tx.objectStore('owner').put(owner, 'owner');
    await done(tx);
  };

  /** Writes only what is still this sign-in's: another tab's may have found its grants changed and taken over. */
  const write = (work: (tx: IDBTransaction) => void) =>
    quietly(async (d) => {
      const tx = d.transaction(STORES, 'readwrite');
      await Promise.all([done(tx), result(tx.objectStore('owner').get('owner')).then((who) => who === owner && work(tx))]);
    }, undefined);

  return {
    load: () =>
      quietly(async (d) => {
        const nothing = { files: new Map<string, File>(), shown: null };
        const tx = d.transaction(STORES, 'readonly');
        const [who, checked, keys, files, shown] = await Promise.all([
          result(tx.objectStore('owner').get('owner')),
          result<Checked | undefined>(tx.objectStore('owner').get('checked')),
          result(tx.objectStore('files').getAllKeys()),
          result<File[]>(tx.objectStore('files').getAll()),
          result<(Shown & { app: string }) | undefined>(tx.objectStore('shown').get('shown')),
        ]);
        if (who !== owner) {
          await clear(d);
          return nothing;
        }
        keys.forEach((key, i) => saved.set(String(key), files[i].etag));
        return { files: new Map(keys.map((key, i) => [String(key), files[i]])), shown: shown?.app === app ? { ...shown, checkedAt: checked!.at } : null };
      }, { files: new Map(), shown: null }),

    saveFiles: async (files) => {
      const changed = [...files].filter(([path, { etag }]) => saved.get(path) !== etag);
      const gone = [...saved.keys()].filter((path) => !files.has(path));
      if (!changed.length && !gone.length) return;
      await write((tx) => {
        for (const [path, file] of changed) tx.objectStore('files').put(file, path);
        for (const path of gone) tx.objectStore('files').delete(path);
        tx.addEventListener('complete', () => {
          for (const [path, { etag }] of changed) saved.set(path, etag);
          for (const path of gone) saved.delete(path);
        });
      });
    },

    saveShown: (shown) =>
      write((tx) => {
        tx.objectStore('shown').put({ ...shown, app }, 'shown');
        tx.objectStore('owner').put({ version: shown.version, at: shown.checkedAt } satisfies Checked, 'checked');
      }),

    saveChecked: (version, at) =>
      write((tx) => {
        const owner = tx.objectStore('owner');
        const req: IDBRequest<Checked | undefined> = owner.get('checked');
        req.onsuccess = () => req.result?.version === version && owner.put({ version, at } satisfies Checked, 'checked');
      }),

    forget: () =>
      write((tx) => {
        tx.objectStore('files').clear();
        tx.objectStore('shown').clear();
        tx.objectStore('owner').delete('checked');
        tx.addEventListener('complete', () => saved.clear());
      }),
  };
}
