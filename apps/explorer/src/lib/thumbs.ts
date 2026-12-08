// The picture queue in the browser, one per sign-in.

import { useEffect, useRef, useState } from 'react';
import { thumbKey, viewKey, type Session } from '@sparcd/bucket';
import { THUMBS_KEPT, ThumbCache, ThumbQueue, keepSigned, loadPicture, type Model, type Thumb, type ThumbIo, type ThumbRequest } from '@/data';
import { isOldPhotoKey, oldPhotoKey, presignOld, useOld } from '@/old/state';
import { useStore } from '@/store';

/** A stored file as one key: `bucket/object key`, or an old photo's `oldPhotoKey`. */
function stored(model: Model, photo: number, key: string): string {
  const { bucket, old } = model.people[model.photos[photo].person];
  return old ? oldPhotoKey(bucket, key) : `${bucket}/${key}`;
}

export const originalOf = (model: Model, photo: number) => stored(model, photo, model.photos[photo].original);
// The old storage has no smaller pictures, so its photos show their originals.
const isOld = (model: Model, photo: number) => model.people[model.photos[photo].person].old;
export const thumbJob = (model: Model, photo: number) =>
  isOld(model, photo) ? originalOf(model, photo) : stored(model, photo, thumbKey(model.photos[photo].mediaID));
export const viewJob = (model: Model, photo: number) =>
  isOld(model, photo) ? originalOf(model, photo) : stored(model, photo, viewKey(model.photos[photo].mediaID));

function browserIo(session: Session): ThumbIo {
  return {
    presign: (key) => {
      const slash = key.indexOf('/');
      return presignOld(key) ?? session.bucket.other(key.slice(0, slash)).presignGet(key.slice(slash + 1), { hourStable: true });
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

let current: { session: Session; io: ThumbIo; queue: ThumbQueue } | null = null;

// Signing out, or in as someone else, drops every picture and load.
useStore.subscribe((s) => {
  if (!current || s.session === current.session) return;
  current.queue.dispose();
  current = null;
});

// Old photos are signed with the old login: their pictures go with it.
useOld.subscribe((s, before) => {
  if (s.server !== before.server) current?.queue.forget(isOldPhotoKey);
});

/** The queue for a sign-in, made when first needed. */
function picturesOf(session: Session) {
  if (current?.session !== session) {
    current?.queue.dispose();
    const io = browserIo(session);
    current = { session, io, queue: new ThumbQueue((key, signal) => loadPicture(io, key, signal), new ThumbCache(THUMBS_KEPT)) };
  }
  return current;
}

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
    const r = picturesOf(session).queue.want(job, priorityRef.current, (thumb) => setState({ job, thumb, failed: !thumb }));
    if (r.thumb) setState({ job, thumb: r.thumb, failed: false });
    request.current = r;
    return () => {
      request.current = null;
      r.release();
    };
  }, [session, job]);

  useEffect(() => request.current?.setPriority(priority), [priority]);

  if (state.job === job) return state;
  return { thumb: (job && picturesOf(session).queue.cache.peek(job)) || null, failed: false };
}

/**
 * A signed link to a stored original that stays usable while it is shown:
 * signed again before it expires, and when the page comes back after it has.
 */
export function useFreshUrl(key: string): string | null {
  const session = useStore((s) => s.session)!;
  const [state, setState] = useState<{ key: string; url: string } | null>(null);
  useEffect(
    () =>
      keepSigned(picturesOf(session).io, key, (url) => setState({ key, url }), (check) => {
        const onVisible = () => document.visibilityState === 'visible' && check();
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', check);
        return () => {
          document.removeEventListener('visibilitychange', onVisible);
          window.removeEventListener('focus', check);
        };
      }),
    [session, key],
  );
  return state?.key === key ? state.url : null;
}
