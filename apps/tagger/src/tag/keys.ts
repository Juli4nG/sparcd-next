import { readPackageCached, type Bucket, type Session, type Species } from '@sparcd/bucket';
import { speciesKey } from '../data/tags';

/**
 * A person's own keys, `keys.json` in their bucket (FORMAT.md), so they follow them to any computer.
 * Species are named by species key. `numbers[i]` is what key i + 1 keeps; null is a key still free.
 * `letters` are their own letter keys over the lab's; null turns one of the lab's off.
 */
export type SavedKeys = { numbers: (string | null)[]; letters: Record<string, string | null> };

export const NO_KEYS: SavedKeys = { numbers: [], letters: {} };

const KEYS_FILE = 'keys.json';
/** Where this computer kept each site's number keys before they were saved with the person's uploads. */
const OLD_KEYS = 'sparcd-tagger-number-keys';
const ATTEMPTS = 5;

/** One letter, lower-cased. Digits and / are left out, since those keys pick a favourite or open the filter. */
const isLetter = (key: string) => /^\p{L}$/u.test(key) && key === key.toLowerCase();
const isName = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length > 0);

/** The file's keys, or null when it isn't keys.json's shape: the Tagger then works from the lab's defaults. */
export function parseKeys(text: string): SavedKeys | null {
  let v: Partial<SavedKeys> | null;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || !Array.isArray(v.numbers) || !v.letters || typeof v.letters !== 'object' || Array.isArray(v.letters)) return null;
  const named = v.numbers.filter((k) => k !== null);
  if (v.numbers.length > 9 || !v.numbers.every(isName) || new Set(named).size !== named.length) return null;
  if (!Object.entries(v.letters).every(([letter, k]) => isLetter(letter) && isName(k))) return null;
  return { numbers: v.numbers, letters: v.letters };
}

/** Null when the person has no keys of their own yet, or the file can't be used. */
export const readKeys = (bucket: Bucket): Promise<SavedKeys | null> => bucket.getCached(KEYS_FILE, parseKeys);

/** A change to the keys, such as "put this species on key 2", made to whatever the keys are when it's saved. */
export type KeysEdit = (keys: SavedKeys) => SavedKeys;

/** An edit that no longer makes a valid layout of the keys as they are now. `latest` is how they are. */
export class KeysChanged extends Error {
  constructor(readonly latest: SavedKeys) {
    super('keys.json changed');
  }
}

/**
 * Applies `edit` to the latest keys.json and writes it only if no one else wrote it since (If-Match), so two
 * open tabs don't erase each other's changes. On a clash it reads again and reapplies the same edit.
 */
export async function updateKeys(bucket: Bucket, edit: KeysEdit): Promise<SavedKeys> {
  for (let attempt = 1; ; attempt++) {
    const got = await bucket.getTagged(KEYS_FILE);
    const latest = (got && parseKeys(got.text)) ?? NO_KEYS;
    const text = JSON.stringify(edit(latest));
    const next = parseKeys(text);
    if (!next) throw new KeysChanged(latest);
    if (await bucket.putTextIf(KEYS_FILE, text, got?.etag ?? null)) return next;
    if (attempt === ATTEMPTS) throw new Error('keys.json kept changing');
  }
}

/** `edit` made to `start`, the layout carried over from this computer, while the file has no number keys yet. */
export const fromStart =
  (start: (string | null)[], edit: KeysEdit): KeysEdit =>
  (keys) =>
    edit(keys.numbers.length ? keys : { ...keys, numbers: start });

export type SaveProblem = 'failed' | 'changed' | null;

/**
 * Saves edits one at a time, in order. One that fails stays queued with those after it, and they all go again,
 * first, with the next edit. One that no longer applies is dropped. `done` gets the keys as stored once the
 * queue is empty, and what went wrong on the way.
 */
export function keysSaver(bucket: Bucket, done: (latest: SavedKeys | null, problem: SaveProblem) => void): (edit: KeysEdit) => Promise<void> {
  const queue: KeysEdit[] = [];
  let running: Promise<void> | null = null;
  const run = async () => {
    let latest: SavedKeys | null = null;
    let problem: SaveProblem = null;
    while (queue.length) {
      try {
        latest = await updateKeys(bucket, queue[0]);
      } catch (err) {
        if (!(err instanceof KeysChanged)) {
          running = null;
          return done(null, 'failed');
        }
        latest = err.latest;
        problem = 'changed';
      }
      queue.shift();
    }
    running = null;
    done(latest, problem);
  };
  return (edit) => {
    queue.push(edit);
    return (running ??= run());
  };
}

/** What keys.json and this computer give to start from; reading them never stops tagging. */
export type LoadedKeys = { saved: SavedKeys | null; start: (string | null)[] };

export async function loadKeys(session: Session): Promise<LoadedKeys> {
  const saved = await readKeys(session.bucket).catch(() => null);
  return { saved, start: saved ? [] : await oldLayout(session) };
}

/**
 * Before keys.json, this computer kept a number-key layout per site. The one to start from is that of the site
 * with the most photos the person tagged, so their usual keys carry over whichever site they open first.
 * None at all means the keys start from the site opened.
 */
async function oldLayout(session: Session): Promise<(string | null)[]> {
  const prefix = `${OLD_KEYS}.${session.code}.`;
  const layouts = new Map<string, (string | null)[]>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      const layout = key.startsWith(prefix) && JSON.parse(localStorage.getItem(key)!);
      if (Array.isArray(layout)) layouts.set(key.slice(prefix.length), layout.map((k) => (typeof k === 'string' ? k : null)));
    }
  } catch {}
  if (!layouts.size) return [];
  const tagged = new Map<string, number>();
  try {
    const rows = await readPackageCached(session.bucket);
    const siteOf = new Map(rows.deployments.map((d) => [d.deploymentID, d.locationID]));
    const seen = new Set<string>();
    for (const o of rows.observations) {
      const site = siteOf.get(o.deploymentID);
      if (!site || seen.has(o.mediaID)) continue;
      seen.add(o.mediaID);
      tagged.set(site, (tagged.get(site) ?? 0) + 1);
    }
  } catch {}
  return [...layouts].sort(([a], [b]) => (tagged.get(b) ?? 0) - (tagged.get(a) ?? 0))[0][1];
}

/** `keys` with `pins` on keys that are free, or keep a species the list no longer has; a species already on a key stays there. */
export function pinKeys(keys: SavedKeys, pins: (string | null)[], known: Set<string>): SavedKeys {
  const numbers = Array.from({ length: Math.max(keys.numbers.length, pins.length) }, (_, i) => keys.numbers[i] ?? null);
  pins.forEach((pin, i) => {
    const had = numbers[i];
    if (pin && (had === null || !known.has(had)) && !numbers.includes(pin)) numbers[i] = pin;
  });
  return { ...keys, numbers };
}

/** `keys` with `letter` on the species `key`, off when null, or back to the lab's when undefined. */
export function withLetter(keys: SavedKeys, letter: string, key: string | null | undefined): SavedKeys {
  const { [letter]: _, ...rest } = keys.letters;
  return { ...keys, letters: key === undefined ? rest : { ...rest, [letter]: key } };
}

/**
 * The letter keys, lower-cased: the lab's (a species whose keyBinding is one letter, whatever the case; the first
 * species wins a shared letter), then the person's own on top.
 */
export function letterKeys(species: Species[], own: SavedKeys['letters'] = {}): Map<string, Species> {
  const keys = new Map<string, Species>();
  for (const s of species) {
    const key = s.keyBinding?.toLowerCase();
    if (key && /^\p{L}$/u.test(key) && !keys.has(key)) keys.set(key, s);
  }
  const byKey = new Map(species.map((s) => [speciesKey(s), s]));
  for (const [letter, key] of Object.entries(own)) {
    const s = key === null ? undefined : byKey.get(key);
    if (s) keys.set(letter, s);
    else keys.delete(letter);
  }
  return keys;
}

/** The key to show for a species, upper-case: the first letter that tags it, or null when none does. */
export const letterOf = (s: Species, keys: Map<string, Species>): string | null => {
  let first: string | null = null;
  for (const [key, to] of keys) if (to === s && (first === null || key < first)) first = key;
  return first?.toUpperCase() ?? null;
};

/** The letters the Keys panel lists: A to Z, and any other letter the lab uses. */
export const panelLetters = (lab: Map<string, Species>): string[] =>
  [...new Set([...'abcdefghijklmnopqrstuvwxyz', ...lab.keys()])].sort((a, b) => a.localeCompare(b));
