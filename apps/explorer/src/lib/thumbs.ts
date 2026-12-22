// The picture queue in the browser, one per sign-in.

import { useEffect, useRef, useState } from 'react';
import { thumbKey, viewKey, type Session } from '@sparcd/bucket';
import { THUMBS_KEPT, ThumbCache, ThumbQueue, keepSigned, loadPicture, textAt, type Model, type Thumb, type ThumbIo, type ThumbRequest } from '@/data';
import { isOldPhotoKey, oldFile, oldPhotoKey, oldThumb, oldThumbKey, useOld } from '@/old/state';
import { useStore } from '@/store';
import { retrying } from './retry';

/** A stored file as one key: `bucket/object key`, or an old photo's `oldPhotoKey`. */
function stored(model: Model, photo: number, key: string): string {
  const { bucket, old } = model.people[model.photos.person[photo]];
  return old ? oldPhotoKey(bucket, key) : `${bucket}/${key}`;
}

export const originalOf = (model: Model, photo: number) => stored(model, photo, textAt(model.photos.original, photo));
// The old storage has no smaller pictures: a grid tile is made from the original, and the detail shows the original (`useOriginal`).
const isOld = (model: Model, photo: number) => model.people[model.photos.person[photo]].old;
export const thumbJob = (model: Model, photo: number) => {
  const { person, mediaID, original } = model.photos;
  return isOld(model, photo) ? oldThumbKey(model.people[person[photo]].bucket, textAt(original, photo)) : stored(model, photo, thumbKey(textAt(mediaID, photo)));
};
export const viewJob = (model: Model, photo: number) =>
  isOld(model, photo) ? null : stored(model, photo, viewKey(textAt(model.photos.mediaID, photo)));

function browserIo(session: Session): ThumbIo {
  return {
    presign: (key) => {
      const slash = key.indexOf('/');
      return session.bucket.other(key.slice(0, slash)).presignGet(key.slice(slash + 1), { hourStable: true });
    },
    preload: (url, signal) =>
      new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const img = new Image();
        const stop = () => {
          img.src = '';
          reject(signal.reason);
        };
        signal.addEventListener('abort', stop, { once: true });
        img.onload = () => {
          signal.removeEventListener('abort', stop);
          resolve();
        };
        img.onerror = () => {
          signal.removeEventListener('abort', stop);
          reject(new Error('The photo could not be shown'));
        };
        img.src = url;
      }),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
  };
}

/** Old originals loading at once: few, so the tiles in view aren't held up by ones scrolled past. */
const OLD_IN_FLIGHT = 4;

type Pictures = { session: Session; io: ThumbIo; queue: ThumbQueue; old: ThumbQueue };

let current: Pictures | null = null;

// Signing out, or in as someone else, drops every picture and load.
useStore.subscribe((s) => {
  if (!current || s.session === current.session) return;
  current.queue.dispose();
  current.old.dispose();
  current = null;
});

// Old photos are signed with the old login: their pictures go with it.
useOld.subscribe((s, before) => {
  if (s.server !== before.server) current?.old.forget(() => true);
});

/** The queues for a sign-in, made when first needed: Next's pictures, and old photos'. */
function picturesOf(session: Session): Pictures {
  if (current?.session !== session) {
    current?.queue.dispose();
    current?.old.dispose();
    const io = browserIo(session);
    const load = (key: string, signal: AbortSignal) => loadPicture(io, key, signal);
    current = {
      session,
      io,
      queue: new ThumbQueue(load, new ThumbCache(THUMBS_KEPT)),
      old: new ThumbQueue(oldThumb, new ThumbCache(THUMBS_KEPT), OLD_IN_FLIGHT),
    };
  }
  return current;
}

/** A link to one of Next's stored files, by `originalOf`, signed now. */
export const signed = (session: Session, key: string): Promise<string> => picturesOf(session).io.presign(key);

const queueOf = (session: Session, job: string) => (isOldPhotoKey(job) ? picturesOf(session).old : picturesOf(session).queue);

export type ThumbState = { thumb: Thumb | null; failed: boolean };

/**
 * A picture by `thumbJob` or `viewJob`, loaded while the caller is mounted.
 * `priority` is 0 in view and grows with distance; unmounting cancels the load.
 */
export function useThumb(job: string | null, priority: number): ThumbState {
  const session = useStore((s) => s.session)!;
  const [state, setState] = useState<ThumbState & { job: string | null }>({ job: null, thumb: null, failed: false });
  const request = useRef<ThumbRequest | null>(null);
  const priorityRef = useRef(priority);
  priorityRef.current = priority;

  useEffect(() => {
    if (!job) return;
    const r = queueOf(session, job).want(job, priorityRef.current, (thumb) => setState({ job, thumb, failed: !thumb }));
    if (r.thumb) setState({ job, thumb: r.thumb, failed: false });
    request.current = r;
    return () => {
      request.current = null;
      r.release();
    };
  }, [session, job]);

  useEffect(() => request.current?.setPriority(priority), [priority]);

  if (state.job === job) return state;
  return { thumb: (job && queueOf(session, job).cache.peek(job)) || null, failed: false };
}

/** Links opened in a tab of their own, which may reload or save them after the panel has moved on: never let go. */
const opened = new Set<string>();
export const keepLink = (url: string) => void opened.add(url);

/** An old file as a link to the copy held here, let go when stopped; null when there's none to show. */
function heldOld(key: string, onUrl: (url: string | null) => void): () => void {
  const stop = new AbortController();
  let url: string | null = null;
  retrying(stop.signal, () => oldFile(key, stop.signal))
    .catch(() => null)
    .then((file) => {
      if (stop.signal.aborted) return;
      url = file && URL.createObjectURL(new Blob([file], { type: file[0] === 0xff ? 'image/jpeg' : 'video/mp4' }));
      onUrl(url);
    });
  return () => {
    stop.abort();
    if (url && !opened.has(url)) URL.revokeObjectURL(url);
  };
}

/**
 * A link to an original that stays usable while it is shown; null until there is one. One of Next's is signed again
 * before it expires, and when the page comes back after it has. `failed` when an old one can't be shown.
 */
export function useOriginal(key: string): { url: string | null; failed: boolean } {
  const session = useStore((s) => s.session)!;
  const [state, setState] = useState<{ key: string; url: string | null } | null>(null);
  useEffect(() => {
    const onUrl = (url: string | null) => setState({ key, url });
    if (isOldPhotoKey(key)) {
      const stop = heldOld(key, onUrl);
      return () => {
        stop();
        // Back on this photo before the next one's link is in, it would show this one, let go.
        setState(null);
      };
    }
    return keepSigned(picturesOf(session).io, key, onUrl, (check) => {
      const onVisible = () => document.visibilityState === 'visible' && check();
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('focus', check);
      return () => {
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('focus', check);
      };
    });
  }, [session, key]);
  return state?.key === key ? { url: state.url, failed: !state.url } : { url: null, failed: false };
}
