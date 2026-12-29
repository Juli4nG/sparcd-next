// The old SPARC'd login and what it has read. Its login is kept for this
// browser tab as Next's own is, under its own key, handed to a tab opened
// from this one over a BroadcastChannel, and goes nowhere but the old server.
// Signing out of either, in any tab, lets it go everywhere.

import { create } from 'zustand';
import { subscribeSharedConnection } from '@sparcd/auth-ui';
import { OLD_LOGIN_KEY as LOGIN_KEY, logoutRev, type Session } from '@sparcd/bucket';
import type { Thumb } from '@/data';
import { useStore } from '@/store';
import { forgetAll, keepThumb, keptThumb, keptUploads } from './cache';
import { assemble, converter, keptOf, listCollections, loadCollections, uploadId, type Collection } from './load';
import { isRefusal, OldError, OldServer } from './server';
import { withoutCameraData } from './strip';
import { dataUrl, decodes, oldThumbnail, shrink } from './thumbs';

/** The collections last read, for each Next person and server: no secret, so it outlives the login. */
const PICKS_KEY = 'sparcd-next.old-sparcd-picks';
const CHANNEL = 'sparcd-next-old-sparcd';
/** How long a new tab waits for another tab to hand it the old login. */
const ASK_MS = 300;

/** What a reload needs to show the same again: the login, whose Next sign-in it belongs to, its collections and the last picks. */
type Saved = {
  endpoint: string;
  login: string;
  password: string;
  owner: string;
  collections: Collection[];
  skipped: number;
  picked?: string[];
  from?: string;
  to?: string;
  /** The logout revision it was kept under. A tab signed in before 2026-12-22 has none. */
  rev?: number;
};

/** An ask names the Next person and old server it's for, and its reply answers that ask only. */
type Message = { type: 'ask'; id: string; owner: string; endpoint: string } | { type: 'login'; id: string; saved: Saved } | { type: 'signout' };

type OldState = {
  server: OldServer | null;
  collections: Collection[] | null;
  /** Collections the login can't read. */
  skipped: number;
  picked: string[];
  from: string;
  to: string;
  /** Uploads read so far while loading; `total` null while listing. */
  progress: { done: number; total: number | null } | null;
  /** Asking the server whether what's shown has changed. */
  checking: boolean;
  /** The last check couldn't reach all of it: some of what's shown is as this device kept it. */
  unchecked: boolean;
  error: string | null;
  /** The sign-in and pick dialog is open. */
  dialog: boolean;
};

const EMPTY: OldState = { server: null, collections: null, skipped: 0, picked: [], from: '', to: '', progress: null, checking: false, unchecked: false, error: null, dialog: false };

export const useOld = create<OldState>(() => EMPTY);

export const openOldDialog = (open = true) => useOld.setState({ dialog: open });

/** Bumped by every sign-in, load and sign-out: only the latest may land. */
let generation = 0;
/** Stops the load under way. */
let loading = new AbortController();

/**
 * From one old sign-out to the next. Its requests stop when it ends, and its
 * photos' picture keys carry its number, so no picture outlives its login.
 */
let oldSession = { n: 0, requests: new AbortController() };

/** Asks to other tabs still waiting for a reply, by ID. */
const asks = new Map<string, (saved: Saved | null) => void>();

function endSession(): void {
  loading.abort();
  oldSession.requests.abort();
  oldSession = { n: oldSession.n + 1, requests: new AbortController() };
  // A reply landing after this brings no login back.
  for (const done of asks.values()) done(null);
}

const read = (): Saved | null => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(LOGIN_KEY) ?? 'null') as Saved | null;
    if (saved?.rev === undefined || saved.rev === logoutRev()) return saved;
    // This tab was on another website at the Logout, so nothing here heard it.
    sessionStorage.removeItem(LOGIN_KEY);
    return null;
  } catch {
    return null;
  }
};
const save = (s: Saved) => {
  try {
    sessionStorage.setItem(LOGIN_KEY, JSON.stringify({ ...s, rev: logoutRev() } satisfies Saved));
  } catch {
    // The login lasts until the page reloads.
  }
};

type Picks = { owner: string; endpoint: string; picked: string[] };

/** The collections this Next person last read from this server. */
export function lastPicked(endpoint: string): string[] {
  try {
    const p = JSON.parse(localStorage.getItem(PICKS_KEY) ?? 'null') as Picks | null;
    return p && p.owner === useStore.getState().session?.code && p.endpoint === endpoint ? p.picked : [];
  } catch {
    return [];
  }
}

function remember(picked: string[], from: string, to: string): void {
  const saved = read();
  if (!saved) return;
  save({ ...saved, picked, from, to });
  try {
    localStorage.setItem(PICKS_KEY, JSON.stringify({ owner: saved.owner, endpoint: saved.endpoint, picked } satisfies Picks));
  } catch {
    // Nothing is checked next time.
  }
}

let channel: BroadcastChannel | null = null;

function tabs(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener('message', ({ data }: MessageEvent<Message>) => {
      if (data.type === 'ask') {
        const saved = read();
        const { server } = useOld.getState();
        if (saved && server && data.owner === useStore.getState().session?.code && data.endpoint === server.endpoint) {
          channel!.postMessage({ type: 'login', id: data.id, saved } satisfies Message);
        }
      } else if (data.type === 'login') asks.get(data.id)?.(data.saved);
      else if (data.type === 'signout') signOutOld(false);
    });
  }
  return channel;
}

/** The old login of another open tab signed in to Next as `owner` and to `endpoint`, or null when none answers. */
function askOtherTabs(owner: string, endpoint: string): Promise<Saved | null> {
  const ch = tabs();
  if (!ch) return Promise.resolve(null);
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const done = (saved: Saved | null) => {
      clearTimeout(timer);
      asks.delete(id);
      resolve(saved);
    };
    const timer = setTimeout(() => done(null), ASK_MS);
    asks.set(id, done);
    ch.postMessage({ type: 'ask', id, owner, endpoint } satisfies Message);
  });
}

const REFUSED = "That username or password didn't work.";
const UNREACHABLE = "We couldn't reach the old SPARC'd server. Check your internet connection and try again.";

/** Sign in to the old server and list its collections. Resolves to a sentence for the person when it fails. */
export async function signInOld(endpoint: string, login: string, password: string): Promise<string | null> {
  const mine = ++generation;
  const server = new OldServer(endpoint, login.trim(), password.trim(), oldSession.requests.signal);
  try {
    const { collections, skipped } = await listCollections(server);
    if (mine !== generation) return null;
    useOld.setState({ ...EMPTY, server, collections, skipped, dialog: useOld.getState().dialog });
    save({ endpoint, login: server.login, password: password.trim(), owner: useStore.getState().session!.code, collections, skipped });
    return null;
  } catch (err) {
    if (mine !== generation) return null;
    return isRefusal(err) ? REFUSED : UNREACHABLE;
  }
}

function start(): number {
  loading.abort();
  loading = new AbortController();
  return ++generation;
}

/** What a load needs from Next: the lab's settings and sites. */
async function converterNow() {
  const { session, settings } = useStore.getState();
  return converter({ lab: settings!.lab, species: settings!.species, sitesCsv: await session!.settings.getText('sites.csv') });
}

const CANT_READ = "We couldn't read the old SPARC'd data. Check your internet connection and try again.";

/**
 * Read the picked collections between the dates and count them with Next's
 * photos. When this device kept uploads of each, those show at once, with no
 * request, and the server is asked after what changed: only that is swapped
 * in. Else the uploads are read with progress. A picked collection `listing`
 * no longer has goes from what's shown, the picks and this device.
 */
async function load(picked: string[], from: string, to: string, listing: Promise<Collection[] | null>): Promise<void> {
  const { server, collections } = useOld.getState();
  const { session, settings } = useStore.getState();
  if (!server || !collections || !session || !settings) return;
  const mine = start();
  const { signal } = loading;
  useOld.setState({ progress: { done: 0, total: null }, checking: false, unchecked: false, error: null });
  let chosen = collections.filter((c) => picked.includes(c.uuid));
  let instant = false;
  try {
    const kept = keptOf(await keptUploads(), server.endpoint, chosen);
    if (mine !== generation) return;
    const ids = [...kept.keys()];
    instant = chosen.every((c) => ids.some((id) => id.startsWith(uploadId(server.endpoint, c.bucket, ''))));
    if (instant) {
      useOld.setState({ picked, from, to, progress: null, checking: true });
      useStore.getState().setOld(assemble(server.endpoint, chosen, [...kept.values()], from, to));
      remember(picked, from, to);
    }
    const listed = await listing;
    if (mine !== generation) return;
    const gone = listed !== null && chosen.some((c) => !listed.some((l) => l.uuid === c.uuid));
    if (gone) {
      chosen = chosen.filter((c) => listed.some((l) => l.uuid === c.uuid));
      picked = chosen.map((c) => c.uuid);
    }
    const onProgress = (done: number, total: number | null) => !instant && mine === generation && useOld.setState({ progress: { done, total } });
    // The kept uploads of a collection gone aren't listed, so the load lets them go.
    const { data, changed, unchecked, later } = await loadCollections(server, chosen, await converterNow(), { from, to, kept, signal, onProgress });
    if (mine !== generation) return;
    useOld.setState({ picked, from, to, progress: null, unchecked: unchecked > 0 });
    if (!instant || gone || changed || data.failed) useStore.getState().setOld(chosen.length ? data : null);
    remember(picked, from, to);
    const again = await later;
    if (mine !== generation) return;
    if (again.data) useStore.getState().setOld(again.data);
    useOld.setState({ checking: false, unchecked: unchecked + again.unchecked > 0 });
  } catch {
    if (mine !== generation) return;
    // What was kept stays shown.
    if (instant) useOld.setState({ checking: false, unchecked: true });
    else useOld.setState({ progress: null, error: CANT_READ });
  }
}

export const loadOld = (picked: string[], from: string, to: string): Promise<void> => load(picked, from, to, Promise.resolve(null));

/** Stop the load under way: what was shown stays. */
export function cancelOld(): void {
  generation++;
  loading.abort();
  useOld.setState({ progress: null, checking: false });
}

/**
 * The collections again, in the background, or null when they couldn't all be
 * listed: a login the server now refuses is let go.
 */
async function checkCollections(server: OldServer): Promise<Collection[] | null> {
  try {
    const { collections, skipped, unreached } = await listCollections(server);
    if (useOld.getState().server !== server) return null;
    useOld.setState({ collections, skipped });
    const saved = read();
    if (saved) save({ ...saved, collections, skipped });
    return unreached ? null : collections;
  } catch (err) {
    if (useOld.getState().server === server && isRefusal(err)) {
      signOutOld();
      useOld.setState({ error: "Your old SPARC'd login no longer works. Sign in again to add old data." });
    }
    return null;
  }
}

/** Drop the old data, its login and what this device kept of it, in every tab unless `everywhere` is false. */
export function signOutOld(everywhere = true): void {
  generation++;
  endSession();
  try {
    sessionStorage.removeItem(LOGIN_KEY);
  } catch {
    // Nothing was kept.
  }
  void forgetAll();
  useOld.setState(EMPTY);
  useStore.getState().setOld(null);
  if (everywhere) tabs()?.postMessage({ type: 'signout' } satisfies Message);
}

/**
 * After a reload, or in a tab opened from one signed in: the same login and
 * collections again when this Next person made them, shown from this device
 * at once and checked with the server after.
 */
export async function restoreOld(session: Session, endpoint: string): Promise<void> {
  // Someone else signed in to Next in this tab since.
  if (![undefined, session.code].includes(read()?.owner)) signOutOld(false);
  const saved = read() ?? (await askOtherTabs(session.code, endpoint));
  if (!saved || saved.owner !== session.code || saved.endpoint !== endpoint || useOld.getState().server) return;
  save(saved);
  const server = new OldServer(endpoint, saved.login, saved.password, oldSession.requests.signal);
  useOld.setState({ ...EMPTY, server, collections: saved.collections, skipped: saved.skipped });
  const listing = checkCollections(server);
  if (saved.picked?.length && saved.from && saved.to) await load(saved.picked, saved.from, saved.to, listing);
}

/**
 * Signing out of Next in another tab signs this tab out too (the Shell's
 * shared logout); the old login goes with it as with every Next sign-out.
 * Listens for other tabs asking for the old login, or signing out of it.
 * Returns the stop function.
 */
export function followOtherTabs(): () => void {
  tabs();
  return subscribeSharedConnection(
    (cfg) => {
      if (!cfg) signOutOld();
    },
    () => null,
  );
}

const PHOTO_KEY = /^old(-thumb)?:(\d+)\/([^/]+)\/(.+)$/;

/** An old photo's picture key: `old:<session>/<bucket>/<object key>`. */
export const oldPhotoKey = (bucket: string, key: string): string => `old:${oldSession.n}/${bucket}/${key}`;

/** The key of an old photo's thumbnail. */
export const oldThumbKey = (bucket: string, key: string): string => `old-thumb:${oldSession.n}/${bucket}/${key}`;

export const isOldPhotoKey = (key: string): boolean => PHOTO_KEY.test(key);

/** The server, bucket and object key of an old picture key of this session; throws for an earlier session's. */
function photoOf(m: RegExpExecArray): { server: OldServer; bucket: string; key: string } {
  const { server } = useOld.getState();
  if (!server || Number(m[2]) !== oldSession.n) throw new Error("Signed out of old SPARC'd");
  return { server, bucket: m[3], key: m[4] };
}

/**
 * An old photo or video, by `oldPhotoKey`, to show or save: always without its camera data, so no link to the stored file
 * leaves this folder. Null when it isn't there, or its camera data can't be taken out. Throws once its session has ended.
 */
export async function oldFile(key: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null> {
  const { server, bucket, key: object } = photoOf(PHOTO_KEY.exec(key)!);
  let file: ArrayBuffer;
  try {
    file = await (await server.photo(bucket, object, signal)).arrayBuffer();
  } catch (err) {
    if (err instanceof OldError && err.status === 404) return null;
    throw err;
  }
  try {
    return withoutCameraData(file);
  } catch {
    return null;
  }
}

/** An old photo's thumbnail, by `oldThumbKey`. Kept on this device until the old sign-out. */
export async function oldThumb(key: string, signal: AbortSignal): Promise<Thumb> {
  const { server, bucket, key: object } = photoOf(PHOTO_KEY.exec(key)!);
  // The same photo whatever the old sign-in, so a second visit finds it.
  const id = `${server.endpoint}|${bucket}/${object}`;
  const thumb = await oldThumbnail(
    {
      kept: () => keptThumb(id),
      keep: (blob) => void keepThumb(id, blob, server.session),
      fetch: (s, range) => server.photo(bucket, object, s, range),
      shrink,
      decodes,
    },
    signal,
  );
  return { url: await dataUrl(thumb), expires: Infinity };
}

// Another Next sign-in, or none, starts with nothing of the old storage on screen.
let lastSession: Session | null = null;
useStore.subscribe((s) => {
  if (s.session === lastSession) return;
  lastSession = s.session;
  generation++;
  endSession();
  useOld.setState(EMPTY);
});
