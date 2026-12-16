import { readPackageCached, type Bucket, type Session, type Species } from '@sparcd/bucket';
import { speciesKey } from '../data/tags';

/**
 * A person's own keys, `tagger-keys.json` in their bucket (FORMAT.md), so they follow them to any computer.
 * Species are named by species key. `numbers[i]` is the species on key i + 1; null is a key with none.
 * `letters` are their own letter keys over the lab's; null turns one of the lab's off.
 */
export type SavedKeys = { numbers: (string | null)[]; letters: Record<string, string | null> };

export const NO_KEYS: SavedKeys = { numbers: [], letters: {} };

const KEYS_FILE = 'tagger-keys.json';
/**
 * Where Taggers before 2026-12-16 kept the keys, in the same shape, with number keys that moved by themselves.
 * A tab still open from then keeps writing it, so it's read only once, to start KEYS_FILE.
 */
const OLD_FILE = 'keys.json';
/** Where this computer kept each site's number keys before they were saved with the person's uploads. */
const OLD_LAYOUT = 'sparcd-tagger-number-keys';
const ATTEMPTS = 5;

/** One letter, lower-cased. Digits and / are left out: digits are `numbers`, and / opens the filter. */
const isLetter = (key: string) => /^\p{L}$/u.test(key) && key === key.toLowerCase();
const isName = (v: unknown): v is string | null => v === null || (typeof v === 'string' && v.length > 0);

/** The key a key press means, lower-cased: 0 to 9 or one letter. Null for any other key. */
export const keyPressed = (e: KeyboardEvent): string | null => {
  const key = e.key.toLowerCase();
  return /^[0-9]$/.test(key) || isLetter(key) ? key : null;
};

/** The file's keys, or null when it isn't the keys' shape: the Tagger then works from the lab's defaults. */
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

/** A change to the keys, such as "put this species on key 2", made to whatever the keys are when it's saved. */
export type KeysEdit = (keys: SavedKeys) => SavedKeys;

/** An edit that no longer makes a valid layout of the keys as they are now. `latest` is how they are. */
export class KeysChanged extends Error {
  constructor(readonly latest: SavedKeys) {
    super('tagger-keys.json changed');
  }
}

/**
 * Applies `edit` to the latest keys and writes them only if no one else wrote them since (If-Match), so two
 * open tabs don't erase each other's changes. On a clash it reads again and reapplies the same edit. While
 * there's no file yet, the edit goes onto `start`.
 */
export async function updateKeys(bucket: Bucket, edit: KeysEdit, start = NO_KEYS): Promise<SavedKeys> {
  for (let attempt = 1; ; attempt++) {
    const got = await bucket.getTagged(KEYS_FILE);
    const latest = got ? (parseKeys(got.text) ?? NO_KEYS) : start;
    const text = JSON.stringify(edit(latest));
    const next = parseKeys(text);
    if (!next) throw new KeysChanged(latest);
    if (await bucket.putTextIf(KEYS_FILE, text, got?.etag ?? null)) return next;
    if (attempt === ATTEMPTS) throw new Error('tagger-keys.json kept changing');
  }
}

export type SaveProblem = 'failed' | 'changed' | null;

/** What the screens show: the keys with every edit made, saved or not, and what went wrong saving them. */
type KeysState = { keys: SavedKeys; problem: SaveProblem };

/**
 * The person's keys while they're signed in, whichever upload is open. An edit shows at once; edits are saved
 * one at a time, in order. One that fails stays queued with those after it, and they all go again, first, with
 * the next edit, from this upload or another. One that no longer applies is dropped.
 */
class KeysStore {
  private state: KeysState;
  private queue: KeysEdit[] = [];
  private running: Promise<void> | null = null;
  private problem: SaveProblem = null;
  private readonly listeners = new Set<() => void>();
  /** Goes up with each file this store learns of by saving, so a read that started before can't undo it. */
  version = 0;

  constructor(
    private readonly bucket: Bucket,
    private file: SavedKeys,
    private readonly start: SavedKeys,
  ) {
    this.state = { keys: file, problem: null };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly get = () => this.state;

  /** The file as read when this store was at `version`. */
  read(file: SavedKeys, version: number) {
    if (version !== this.version) return;
    this.file = file;
    this.publish();
  }

  save(edit: KeysEdit): Promise<void> {
    this.queue.push(edit);
    if (this.problem === 'changed') this.problem = null;
    this.publish();
    return (this.running ??= this.run());
  }

  private async run() {
    let problem: SaveProblem = null;
    while (this.queue.length) {
      try {
        this.file = await updateKeys(this.bucket, this.queue[0], this.start);
      } catch (err) {
        if (!(err instanceof KeysChanged)) {
          problem = 'failed';
          break;
        }
        this.file = err.latest;
        problem = 'changed';
      }
      this.version++;
      this.queue.shift();
    }
    this.running = null;
    this.problem = problem;
    this.publish();
  }

  private publish() {
    this.state = { keys: this.queue.reduce((keys, edit) => edit(keys), this.file), problem: this.problem };
    for (const listener of this.listeners) listener();
  }
}

/** The keys a tagging screen works from. */
export type LoadedKeys = KeysStore;

const stores = new WeakMap<Bucket, KeysStore>();

/** The person's keys for this sign-in, read again as each upload opens. Reading them never stops tagging. */
export async function loadKeys(session: Session): Promise<LoadedKeys> {
  const had = stores.get(session.bucket);
  const version = had?.version ?? 0;
  const got = await stored(session).catch(() => null);
  if (had) {
    if (got) had.read(got.file, version);
    return had;
  }
  const store = new KeysStore(session.bucket, got?.file ?? NO_KEYS, got?.start ?? NO_KEYS);
  stores.set(session.bucket, store);
  return store;
}

/**
 * tagger-keys.json, or, the first time, what starts it: keys.json's keys, with this computer's old number
 * keys when keys.json has none. The start is written only where there's still no file (If-None-Match).
 */
async function stored(session: Session): Promise<{ file: SavedKeys; start: SavedKeys }> {
  const text = await session.bucket.getText(KEYS_FILE);
  if (text !== null) return { file: parseKeys(text) ?? NO_KEYS, start: NO_KEYS };
  const old = parseKeys((await session.bucket.getText(OLD_FILE)) ?? '');
  const start = { numbers: old?.numbers.length ? old.numbers : await oldLayout(session), letters: old?.letters ?? {} };
  // Another tab may have started the file first, and then that's the one. A write that fails leaves no file,
  // and the next change starts it from `start`.
  const beaten = await session.bucket.putTextIf(KEYS_FILE, JSON.stringify(start), null).then((wrote) => !wrote, () => false);
  return beaten ? stored(session) : { file: start, start };
}

/**
 * Before keys.json, this computer kept a number-key layout per site. The one to start from is that of the site
 * with the most photos the person tagged, so their usual keys carry over whichever site they open first.
 * None at all means the keys start from the site opened.
 */
async function oldLayout(session: Session): Promise<(string | null)[]> {
  const prefix = `${OLD_LAYOUT}.${session.code}.`;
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

/**
 * Every key, lower-case, to the species it tags: the letters as `letterKeys` gives them, and the person's
 * number keys 1 to 9. 0 isn't here: it always marks the photo blank.
 */
export function allKeys(species: Species[], own: SavedKeys): Map<string, Species> {
  const keys = letterKeys(species, own.letters);
  const byKey = new Map(species.map((s) => [speciesKey(s), s]));
  own.numbers.forEach((key, i) => {
    const s = key === null ? undefined : byKey.get(key);
    if (s) keys.set(String(i + 1), s);
  });
  return keys;
}

/** The keys that tag a species, upper-case, numbers before letters. */
export const keysOf = (s: Species, keys: Map<string, Species>): string[] =>
  [...keys].filter(([, to]) => to === s).map(([key]) => key.toUpperCase()).sort((a, b) => a.localeCompare(b));

/** The key to show for a species: its first, or null when no key tags it. */
export const keyOf = (s: Species, keys: Map<string, Species>): string | null => keysOf(s, keys)[0] ?? null;

/**
 * `own` with species `s` on no key. A letter the lab gives it is turned off. `lab` is the lab's letters,
 * from `letterKeys(species)`.
 */
export function withoutKeys(own: SavedKeys, lab: Map<string, Species>, s: Species): SavedKeys {
  const key = speciesKey(s);
  const letters = { ...own.letters };
  for (const letter of new Set([...Object.keys(letters), ...lab.keys()])) {
    const on = letter in letters ? letters[letter] : speciesKeyOf(lab.get(letter));
    if (on !== key) continue;
    if (lab.has(letter)) letters[letter] = null;
    else delete letters[letter];
  }
  return { numbers: own.numbers.map((k) => (k === key ? null : k)), letters };
}

/**
 * `own` with species `s` on `key`, from `keyPressed` but not 0, and on no other key. The species that had the key loses it;
 * a lab letter given back to its own species is the lab's again.
 */
export function withKey(own: SavedKeys, lab: Map<string, Species>, s: Species, key: string): SavedKeys {
  const { numbers, letters } = withoutKeys(own, lab, s);
  if (/^[1-9]$/.test(key)) {
    const at = Number(key) - 1;
    const next = Array.from({ length: Math.max(numbers.length, at + 1) }, (_, i) => numbers[i] ?? null);
    next[at] = speciesKey(s);
    return { numbers: next, letters };
  }
  const { [key]: _, ...rest } = letters;
  return { numbers, letters: lab.get(key) === s ? rest : { ...rest, [key]: speciesKey(s) } };
}

const speciesKeyOf = (s: Species | undefined) => (s ? speciesKey(s) : null);
