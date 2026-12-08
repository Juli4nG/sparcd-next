// The old SPARC'd login and what it has read. Its login is kept for this
// browser tab as Next's own is, under its own key, and goes nowhere but the
// old server. Signing out of either lets it go.

import { create } from 'zustand';
import { subscribeSharedConnection } from '@sparcd/auth-ui';
import type { Session } from '@sparcd/bucket';
import { useStore } from '@/store';
import { forgetAll } from './cache';
import { listCollections, loadCollections, type Collection } from './load';
import { OldError, OldServer } from './server';

const LOGIN_KEY = 'sparcd-next.old-sparcd';

/** What a reload needs to read the same again: the login, whose Next sign-in it belongs to, and the last picks. */
type Saved = { endpoint: string; login: string; password: string; owner: string; picked?: string[]; from?: string; to?: string };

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
  error: string | null;
};

const EMPTY: OldState = { server: null, collections: null, skipped: 0, picked: [], from: '', to: '', progress: null, error: null };

export const useOld = create<OldState>(() => EMPTY);

/** Bumped by every sign-in, load and sign-out: only the latest may land. */
let generation = 0;

/**
 * From one old sign-out to the next. Its requests stop when it ends, and its
 * photos' picture keys carry its number, so no picture outlives its login.
 */
let oldSession = { n: 0, requests: new AbortController() };

function endSession(): void {
  oldSession.requests.abort();
  oldSession = { n: oldSession.n + 1, requests: new AbortController() };
}

const read = (): Saved | null => {
  try {
    return JSON.parse(sessionStorage.getItem(LOGIN_KEY) ?? 'null') as Saved | null;
  } catch {
    return null;
  }
};
const save = (s: Saved) => {
  try {
    sessionStorage.setItem(LOGIN_KEY, JSON.stringify(s));
  } catch {
    // The login lasts until the page reloads.
  }
};

/** Sign in to the old server and list its collections. Resolves to a sentence for the person when it fails. */
export async function signInOld(endpoint: string, login: string, password: string): Promise<string | null> {
  const mine = ++generation;
  const server = new OldServer(endpoint, login.trim(), password.trim(), oldSession.requests.signal);
  try {
    const { collections, skipped } = await listCollections(server);
    if (mine !== generation) return null;
    useOld.setState({ ...EMPTY, server, collections, skipped });
    save({ endpoint, login: server.login, password: password.trim(), owner: useStore.getState().session!.code });
    return null;
  } catch (err) {
    if (mine !== generation) return null;
    if (err instanceof OldError && (err.status === 401 || err.status === 403)) return "That username or password didn't work.";
    return "We couldn't reach the old SPARC'd server. Check your internet connection and try again.";
  }
}

/** Read the picked collections between the dates and count them with Next's photos. */
export async function loadOld(picked: string[], from: string, to: string): Promise<void> {
  const { server, collections } = useOld.getState();
  const { session, settings } = useStore.getState();
  if (!server || !collections || !session || !settings) return;
  const mine = ++generation;
  useOld.setState({ picked, from, to, progress: { done: 0, total: null }, error: null });
  try {
    const sitesCsv = await session.settings.getText('sites.csv');
    const chosen = collections.filter((c) => picked.includes(c.uuid));
    const data = await loadCollections(server, chosen, { lab: settings.lab, species: settings.species, sitesCsv, from, to }, (done, total) => {
      if (mine === generation) useOld.setState({ progress: { done, total } });
    });
    if (mine !== generation) return;
    useOld.setState({ progress: null });
    useStore.getState().setOld(data);
    const saved = read();
    if (saved) save({ ...saved, picked, from, to });
  } catch {
    if (mine === generation) useOld.setState({ progress: null, error: "We couldn't read the old SPARC'd data. Check your internet connection and try again." });
  }
}

/** Drop the old data, its login and what this device kept of it. */
export function signOutOld(): void {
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
}

/** After a reload: the same login and collections again, when this Next sign-in made them. */
export async function restoreOld(session: Session, endpoint: string): Promise<void> {
  const saved = read();
  if (!saved || saved.owner !== session.code || saved.endpoint !== endpoint || useOld.getState().server) return;
  if ((await signInOld(endpoint, saved.login, saved.password)) !== null) return;
  if (saved.picked?.length && saved.from && saved.to) await loadOld(saved.picked, saved.from, saved.to);
}

/**
 * Signing out of Next in another tab signs this tab out too (the Shell's
 * shared logout); the old login goes with it as with every Next sign-out.
 * Returns the stop function.
 */
export const followNextSignOut = (): (() => void) =>
  subscribeSharedConnection(
    (cfg) => {
      if (!cfg) signOutOld();
    },
    () => null,
  );

const PHOTO_KEY = /^old:(\d+)\/([^/]+)\/(.+)$/;

/** An old photo's picture key: `old:<session>/<bucket>/<object key>`. */
export const oldPhotoKey = (bucket: string, key: string): string => `old:${oldSession.n}/${bucket}/${key}`;

export const isOldPhotoKey = (key: string): boolean => PHOTO_KEY.test(key);

/** A link to an old photo for an `<img>`, or null when `key` isn't an old photo's. Refused once its session has ended. */
export function presignOld(key: string): Promise<string> | null {
  const m = PHOTO_KEY.exec(key);
  if (!m) return null;
  const { server } = useOld.getState();
  if (!server || Number(m[1]) !== oldSession.n) return Promise.reject(new Error("Signed out of old SPARC'd"));
  return server.presign(m[2], m[3]);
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
