// The one "Download all" that runs at a time. It carries on while the tables and filters change under it.

import { create } from 'zustand';
import type { Session } from '@sparcd/bucket';
import { RETRY_MS } from '@/data';
import { isOldPhotoKey, useOld } from '@/old/state';
import { useStore } from '@/store';
import { saveBlob } from './download';
import { plural } from './format';
import { signed } from './thumbs';
import { zipPhotos, type ZipItem } from './zipPhotos';

type Run =
  | { state: 'running'; items: ZipItem[]; done: number; total: number; cancel: () => void }
  /** Over, with some that couldn't be fetched: kept until they're tried again or let go. */
  | { state: 'short'; items: ZipItem[]; total: number; base: string }
  /** Over, as several .zip files: kept until closed, since the browser may have asked before saving more than one. */
  | { state: 'several'; items: ZipItem[]; total: number; zips: number };

export const useDownloadAll = create<{ run: Run | null }>(() => ({ run: null }));
const show = (run: Run | null) => useDownloadAll.setState({ run });

let stop: AbortController | null = null;
/** Stops what's running and lets its result go. */
function drop() {
  stop?.abort();
  show(null);
}

// Signed out, or in as someone else: neither what's left to fetch nor what's fetched is this person's. The same for old
// SPARC'd photos and their own login.
useStore.subscribe((s, before) => {
  if (s.session !== before.session) drop();
});
useOld.subscribe((s, before) => {
  if (s.server !== before.server && useDownloadAll.getState().run?.items.some((i) => isOldPhotoKey(i.key))) drop();
});

/** Null for a file that isn't there, which trying again won't change. */
async function read(session: Session, key: string, signal: AbortSignal): Promise<Uint8Array | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(await signed(session, key), { signal });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`GET ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      if (signal.aborted || attempt === RETRY_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS[attempt]));
      signal.throwIfAborted();
    }
  }
}

/** Cancel comes up where "Download all" was, under the second click of a double-click. */
const SECOND_CLICK_MS = 700;

export async function downloadAll(items: ZipItem[], base: string): Promise<void> {
  if (useDownloadAll.getState().run?.state === 'running') return;
  const session = useStore.getState().session!;
  const mine = (stop = new AbortController());
  const { signal } = mine;
  const total = items.length;
  const began = Date.now();
  const cancel = () => {
    if (Date.now() - began > SECOND_CLICK_MS) mine.abort();
  };
  const progress = (done: number) => show({ state: 'running', items, done, total, cancel });
  progress(0);
  try {
    const { failed, zips } = await zipPhotos(items, base, { read: (key) => read(session, key, signal), save: saveBlob }, signal, progress);
    if (failed.length) return show({ state: 'short', items: failed, total, base });
    if (zips > 1) return show({ state: 'several', items, total, zips });
    show(null);
    useStore.getState().showToast(`${plural(total, 'photo')} downloaded`);
  } catch (err) {
    // Dropped, its place is already clear, and may be another run's by now.
    if (stop === mine) show(null);
    if (signal.aborted) return;
    console.error(err);
    useStore.getState().showToast('The photos could not be downloaded');
  }
}

export const letGo = () => show(null);
