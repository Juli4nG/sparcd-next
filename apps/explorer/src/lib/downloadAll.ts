// The one "Download all" that runs at a time. It carries on while the tables and filters change under it.

import { create } from 'zustand';
import type { Session } from '@sparcd/bucket';
import { RETRY_MS } from '@/data';
import { useStore } from '@/store';
import { saveBlob } from './download';
import { plural } from './format';
import { signed } from './thumbs';
import { zipPhotos, type ZipItem } from './zipPhotos';

type Run =
  | { state: 'running'; done: number; total: number; cancel: () => void }
  /** Over, with some that couldn't be fetched: kept until they're tried again or let go. */
  | { state: 'short'; failed: ZipItem[]; total: number; base: string };

export const useDownloadAll = create<{ run: Run | null }>(() => ({ run: null }));
const show = (run: Run | null) => useDownloadAll.setState({ run });

async function read(session: Session, key: string, signal: AbortSignal): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(await signed(session, key), { signal });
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

const warn = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = '';
};

export async function downloadAll(items: ZipItem[], base: string): Promise<void> {
  if (useDownloadAll.getState().run?.state === 'running') return;
  const session = useStore.getState().session!;
  const stop = new AbortController();
  const total = items.length;
  const began = Date.now();
  const cancel = () => {
    if (Date.now() - began > SECOND_CLICK_MS) stop.abort();
  };
  const progress = (done: number) => show({ state: 'running', done, total, cancel });
  progress(0);
  // Signed out, or in as someone else: what's left isn't this person's to fetch.
  const unwatch = useStore.subscribe((s) => s.session !== session && stop.abort());
  addEventListener('beforeunload', warn);
  try {
    const failed = await zipPhotos(items, base, { read: (key, signal) => read(session, key, signal), save: saveBlob }, stop.signal, progress);
    show(failed.length ? { state: 'short', failed, total, base } : null);
    if (!failed.length) useStore.getState().showToast(`${plural(total, 'photo')} downloaded`);
  } catch (err) {
    show(null);
    if (!stop.signal.aborted) {
      console.error(err);
      useStore.getState().showToast('The photos could not be downloaded');
    }
  } finally {
    unwatch();
    removeEventListener('beforeunload', warn);
  }
}

export const letGo = () => show(null);
