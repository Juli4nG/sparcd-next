import { readPackageCached, type Bucket, type Session, type Species } from '@sparcd/bucket';
import { speciesKey } from '../data/tags';

/**
 * A person's own keys, `tagger-keys.json` in their bucket (FORMAT.md), so they follow them to any computer.
 * Species are named by species key. `numbers[i]` is the species on key i + 1; null is a key with none.
 * `letters` are their own letter keys over the lab's; null turns one of the lab's off. It holds Shift too.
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

/** Either Shift key, as a species key: named this in the keys, in `letters`, and on screen. */
export const SHIFT = 'Shift';

/** The key a key press means, lower-cased: 0 to 9 or one letter. Null for any other key; Shift is `shiftTap`'s. */
export const keyPressed = (e: KeyboardEvent): string | null => {
  const key = e.key.toLowerCase();
  return /^[0-9]$/.test(key) || isLetter(key) ? key : null;
};

/** How a key shows: upper-case, and Shift as Shift. */
export const keyName = (key: string): string => (key === SHIFT ? SHIFT : key.toUpperCase());

/**
 * Shift is also held for capitals, Shift+click and Shift+arrows, so as a species key it counts only when it goes down
 * with no other key held and is let go with no other key pressed, and no click or scroll, meanwhile. Holding it longer
 * still counts once. `down` and `up` take every key press and release; `up` is true for the release that ends such a
 * Shift press.
 */
export function shiftTap() {
  const held = new Set<string>();
  let alone = false;
  return {
    down(e: KeyboardEvent) {
      // Keys typed into an input method are its own, and their releases may not match.
      if (e.isComposing || e.key === 'Process') return void (alone = false);
      if (e.key === SHIFT && e.repeat) return;
      held.add(e.code || e.key);
      // Both Shifts held isn't Shift on its own either.
      alone = e.key === SHIFT && held.size === 1 && !e.ctrlKey && !e.altKey && !e.metaKey;
    },
    up(e: KeyboardEvent): boolean {
      // macOS reports no release for keys let go while the Command key was down.
      if (e.key === 'Meta') held.clear();
      else held.delete(e.code || e.key);
      if (e.key !== SHIFT) return false;
      const tap = alone && !held.size && !e.shiftKey;
      alone = false;
      return tap;
    },
    /** A click, a touch or a scroll. */
    cancel() {
      alone = false;
    },
    /** The window lost focus, so keys let go meanwhile were never reported. */
    blur() {
      held.clear();
      alone = false;
    },
  };
}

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
  if (!Object.entries(v.letters).every(([letter, k]) => (isLetter(letter) || letter === SHIFT) && isName(k))) return null;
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
 * there's no file yet, the edit goes onto the keys that start it, and is written only if there's still none
 * (If-None-Match), so the first tab to start it wins.
 */
export async function updateKeys(session: Session, edit: KeysEdit): Promise<SavedKeys> {
  for (let attempt = 1; ; attempt++) {
    const got = await session.bucket.getTagged(KEYS_FILE);
    const latest = got ? (parseKeys(got.text) ?? NO_KEYS) : await startingKeys(session);
    const text = JSON.stringify(edit(latest));
    const next = parseKeys(text);
    if (!next) throw new KeysChanged(latest);
    if (await session.bucket.putTextIf(KEYS_FILE, text, got?.etag ?? null)) return next;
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
  private file = NO_KEYS;
  private state: KeysState = { keys: NO_KEYS, problem: null };
  private queue: KeysEdit[] = [];
  private running: Promise<void> | null = null;
  private problem: SaveProblem = null;
  private readonly listeners = new Set<() => void>();
  /** Goes up with each file this store learns of by saving, so a read that started before can't undo it. */
  version = 0;

  constructor(private readonly session: Session) {}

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
        this.file = await updateKeys(this.session, this.queue[0]);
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

/**
 * The person's keys for this sign-in, read again as each upload opens, and started the first time there's no
 * file. Reading them never stops tagging: one that fails leaves the keys as they were.
 */
export async function loadKeys(session: Session): Promise<LoadedKeys> {
  // Registered before anything is read, so two uploads opening at once share one store and its unsaved edits.
  let store = stores.get(session.bucket);
  if (!store) stores.set(session.bucket, (store = new KeysStore(session)));
  const version = store.version;
  const file = await session.bucket
    .getText(KEYS_FILE)
    .then((text) => (text === null ? startFile(session) : (parseKeys(text) ?? NO_KEYS)))
    .catch(() => null);
  if (file) store.read(file, version);
  return store;
}

/**
 * Starts tagger-keys.json, or shows the one another tab started first. Keys that start it but couldn't be written
 * still show; the next change writes them. Null when the old keys are no layout the file can hold: the lab's show.
 */
async function startFile(session: Session): Promise<SavedKeys | null> {
  const start = await startingKeys(session);
  const text = JSON.stringify(start);
  if (!parseKeys(text)) return null;
  let created: boolean;
  try {
    created = await session.bucket.putTextIf(KEYS_FILE, text, null);
  } catch {
    return start;
  }
  return created ? start : (parseKeys((await session.bucket.getText(KEYS_FILE)) ?? '') ?? NO_KEYS);
}

/** What tagger-keys.json starts from: keys.json's keys, with this computer's old number keys when keys.json has none. */
async function startingKeys(session: Session): Promise<SavedKeys> {
  const old = parseKeys((await session.bucket.getText(OLD_FILE)) ?? '');
  return { numbers: old?.numbers.length ? old.numbers : await oldLayout(session), letters: old?.letters ?? {} };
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
 * The letter keys, lower-cased, and Shift: the lab's (a species whose keyBinding is one letter, whatever the case, or
 * Shift; the first species wins a shared key), then the person's own on top.
 */
export function letterKeys(species: Species[], own: SavedKeys['letters'] = {}): Map<string, Species> {
  const keys = new Map<string, Species>();
  for (const s of species) {
    const key = s.keyBinding === SHIFT ? SHIFT : s.keyBinding?.toLowerCase();
    if (key && (key === SHIFT || /^\p{L}$/u.test(key)) && !keys.has(key)) keys.set(key, s);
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
 * Every key, lower-case but Shift, to the species it tags: the letters and Shift as `letterKeys` gives them, and the
 * person's number keys 1 to 9. 0 isn't here: it always marks the photo blank.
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

/** The keys that tag a species, as `keyName` shows them, numbers before letters. */
export const keysOf = (s: Species, keys: Map<string, Species>): string[] =>
  [...keys].filter(([, to]) => to === s).map(([key]) => keyName(key)).sort((a, b) => a.localeCompare(b));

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
 * `own` with species `s` on `key`, from `keyPressed` but not 0, or Shift, and on no other key. The species that had the key loses it;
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
