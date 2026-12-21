// The Explorer's reading, off the page's own thread so a big lab never holds
// the page up: what this computer kept shows first, then what changed since.

import { sessionFrom, type Session, type SessionParts } from '@sparcd/bucket';
import type { Display } from '@/data/coords';
import { camtrapPackage, type CamtrapFacts } from '@/data/exportCamtrap';
import type { FilterResult } from '@/data/filters';
import type { Detection, Model, Photo } from '@/data/model';
import type { LabSettings } from '@/data/people';
import type { OldData } from '@/old/combine';
import { build, type Built } from './build';
import type { Kept, Pieces, Shown } from './kept';
import { pathOf, readLists, readWho, refuses, type File, type Lists } from './lists';

export type Ask =
  /** Once, first: read as this sign-in. */
  | { ask: 'open'; parts: SessionParts }
  | { ask: 'check' }
  /** Count this old SPARC'd data alongside, or stop. */
  | { ask: 'old'; old: OldData | null }
  /** The Camtrap DP download of what the page shows, which is model number `build`. */
  | { ask: 'camtrap'; id: number; build: number; result: FilterResult; display: Display; facts: CamtrapFacts };

export type Tell =
  /** How much of a check is done, 0 to 1, or null while that isn't known. */
  | { tell: 'progress'; done: number | null }
  /** The next piece of the model that follows. */
  | { tell: 'photos'; photos: Photo[] }
  | { tell: 'detections'; detections: Detection[] }
  /** The model whose pieces came before. `checking` while more may follow. */
  | { tell: 'model'; build: number; settings: LabSettings; rest: Pieces['rest']; failed: string[]; checkedAt: number; checking: boolean }
  /** What the page shows is all there is. */
  | { tell: 'same'; failed: string[]; checkedAt: number }
  | { tell: 'failed'; refused: boolean }
  | { tell: 'camtrap'; id: number; files: Record<string, string> | null };

/** Rows handed over at once: a few hundredths of a second on a slow laptop. */
const PIECE = 5000;
/** How far along a check is once everything is downloaded, and once the model is built. */
const DOWNLOADED = 0.8;
const BUILT = 0.95;

const cut = <T>(rows: T[]): T[][] => Array.from({ length: Math.ceil(rows.length / PIECE) }, (_, i) => rows.slice(i * PIECE, (i + 1) * PIECE));

const inPieces = ({ photos, detections, ...rest }: Model): Pieces => ({ rest, photos: cut(photos), detections: cut(detections) });

/** `keep` opens what this computer keeps for a sign-in. */
export function reader(tell: (message: Tell) => void, keep: (session: Session) => Kept, sessionOf = sessionFrom): (message: Ask) => Promise<void> {
  let session: Session;
  let kept: Kept;
  let files = new Map<string, File>();
  let lists: Lists | null = null;
  let old: OldData | null = null;
  /** The last one built here. What was kept is shown without building it. */
  let built: Built | null = null;
  /** What the page shows: the lists' version and old data it was made from, and its number. */
  let shown: { version: string; old: OldData | null; build: number } | null = null;
  let builds = 0;
  let checkedAt = 0;
  /** A check is on its way, and `lists` are still the ones before it. */
  let reading = false;

  let last: number | null = -1;
  /** Every hundredth, not every few kilobytes. */
  function progress(done: number | null) {
    const now = done === null ? null : Math.floor(done * 100) / 100;
    if (now !== last) tell({ tell: 'progress', done: now });
    last = now;
  }

  function show({ settings, pieces, version }: Omit<Shown, 'checkedAt'>, from: OldData | null, failed: string[]) {
    shown = { version, old: from, build: ++builds };
    for (const photos of pieces.photos) tell({ tell: 'photos', photos });
    for (const detections of pieces.detections) tell({ tell: 'detections', detections });
    tell({ tell: 'model', build: builds, settings, rest: pieces.rest, failed, checkedAt, checking: reading });
  }

  /** Brings the page up to date with `lists` and `old`. */
  async function settle(): Promise<void> {
    const { version, failed } = lists!;
    const from = old;
    if (shown?.version === version && shown.old === from) {
      if (reading) return;
      tell({ tell: 'same', failed: built?.failed ?? failed, checkedAt });
      return kept.saveChecked(version, checkedAt);
    }
    if (!reading) progress(DOWNLOADED);
    built = await build(lists!, from);
    if (!reading) progress(BUILT);
    const made = { version, settings: built.settings, pieces: inPieces(built.model) };
    show(made, from, built.failed);
    // With old data, or without someone who couldn't be read, it isn't what the next visit starts from. Nor with anyone
    // else's, but for an admin: what a login may see in a package can narrow, and only the gate's answer says so.
    const mayStay = session.admin || built.model.people.every((p) => p.key === session.code);
    if (!from && !built.failed.length && mayStay) await kept.saveShown({ ...made, checkedAt });
  }

  async function check(first: boolean): Promise<void> {
    try {
      reading = true;
      progress(null);
      const loading = first ? kept.load() : null;
      const lab = await readWho(session);
      if (loading) {
        const before = await loading;
        files = before.files;
        // Only while everyone in it may still be read.
        const readable = new Set(lab.members.map((m) => m.code));
        if (before.shown?.pieces.rest.people.every((p) => readable.has(p.key))) {
          ({ checkedAt } = before.shown);
          show(before.shown, null, []);
        }
      }
      lists = await readLists(session, lab, (path) => files.get(path), (done) => progress(done && done * DOWNLOADED));
      checkedAt = Date.now();
      const read = new Map(lists.people.flatMap((p) => [...p.files].map(([key, file]) => [pathOf(p.bucket, key), file] as const)));
      const { unreached } = lists;
      for (const [path, file] of files) if (unreached.some((bucket) => path.startsWith(pathOf(bucket, '')))) read.set(path, file);
      files = read;
      reading = false;
      await settle();
      await kept.saveFiles(files);
    } catch (err) {
      reading = false;
      const refused = refuses(err);
      if (refused) {
        files.clear();
        lists = shown = built = null;
        await kept.forget();
      }
      tell({ tell: 'failed', refused });
    }
  }

  async function camtrap({ id, build: number, result, display, facts }: Extract<Ask, { ask: 'camtrap' }>): Promise<void> {
    let made: Record<string, string> | null = null;
    try {
      if (shown?.build === number && lists && shown.version === lists.version) {
        built ??= await build(lists, shown.old);
        made = camtrapPackage(built.model, built.counted, result, display, facts);
      }
    } catch {
      // The page says it couldn't be made.
    }
    tell({ tell: 'camtrap', id, files: made });
  }

  let checked = Promise.resolve();
  return async (message) => {
    switch (message.ask) {
      case 'open':
        session = sessionOf(message.parts);
        kept = keep(session);
        return (checked = check(true));
      case 'check':
        // From now, so old data that goes while the last check is still being saved doesn't end this one on the page.
        reading = true;
        return (checked = checked.then(() => check(false)));
      case 'old':
        // Not after the check under way: old data goes the moment its login does.
        ({ old } = message);
        return lists ? settle() : undefined;
      case 'camtrap':
        if (!lists) await checked;
        return camtrap(message);
    }
  };
}
