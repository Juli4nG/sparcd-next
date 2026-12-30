import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { nowTimestamp, type About, type Session } from '@sparcd/bucket';
import { saveTags, type Card } from './card';
import { changeDraft, clearDraft, draftKey, outcome, readDraft, rebaseDraft, restoreDraft, type Conflict, type Draft } from './draft';
import { Saver, type SaveStatus } from './saver';
import { sameTags, type PhotoTag } from './tags';

const NONE: PhotoTag[] = [];
const UNDO_LIMIT = 50;

/** The tags one change replaced, and the photo to go back to with them. */
type Step = { before: Map<string, PhotoTag[]>; place: number };

type Open = { saver: Saver; asking: boolean };
const open = new Set<Open>();
const answers: (() => void)[] = [];

export const unsavedEdits = (): boolean => [...open].some((o) => o.saver.busy);

/** The person has yet to say which tags are right. */
export const asking = (): boolean => [...open].some((o) => o.asking);

/** Before leaving a card or signing out: saves every open card's edits. `asking` when a save found newer tags on a photo. */
export async function saveEverything(): Promise<'saved' | 'failed' | 'asking'> {
  if (!(await Promise.all([...open].map((o) => o.saver.drain()))).every(Boolean)) return 'failed';
  return asking() ? 'asking' : 'saved';
}

/** The next answer to which tags are right, or the upload it was asked on closed, as when another tab logs out. */
export const answered = (): Promise<void> => new Promise((resolve) => answers.push(resolve));
const release = () => answers.splice(0).forEach((go) => go());

/**
 * A card's tags in memory, with undo and autosave. The page that opens a card
 * calls this once and hands it to whichever screen shows the card, so
 * switching screens keeps edits and Undo. `edit` changes some photos, and the
 * saver writes them to the package shortly after. Unsaved edits also wait in a browser
 * draft, so closing the page loses nothing; reopening the card saves them, unless
 * the photo was tagged elsewhere since. A save finds that too, as in a tab opened before:
 * those photos are `conflicts`, left as stored, and `settle` picks.
 */
export function useTagging(session: Session, about: About, card: Card) {
  const key = draftKey(session.code, card.deployment.deploymentID, card.lab?.code);
  const [start] = useState(() => {
    // Only photos this card shows: one a share now leaves out can't be saved from here.
    const shown = new Set(card.photos.map((p) => p.mediaID));
    const draft = Object.fromEntries(Object.entries(readDraft(key)).filter(([id]) => shown.has(id))) as Draft;
    const stored = card.stored ?? card.tags;
    const { tags, unsaved, conflicts } = restoreDraft(stored, draft, card.tags);
    const waiting = new Set([...unsaved, ...conflicts.map((c) => c.id)]);
    // Already stored: left here, one would count as unsaved again once someone takes its tags off elsewhere.
    clearDraft(key, Object.fromEntries(Object.entries(draft).filter(([id]) => !waiting.has(id))));
    const edits = Object.fromEntries(unsaved.map((id) => [id, { ...draft[id], base: stored.get(id) ?? NONE }])) as Draft;
    return { tags, conflicts, draft: edits };
  });
  const [tags, setTags] = useState(start.tags);
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [conflicts, setConflicts] = useState(start.conflicts);
  const [withdrawn, setWithdrawn] = useState<string[]>([]);
  const [undoCount, setUndoCount] = useState(0);
  const tagsRef = useRef(tags);
  const draft = useRef(start.draft);
  /** Each photo's tags as they are in storage, for a new draft's `base`. */
  const saved = useRef(new Map(card.stored ?? card.tags));
  const undoStack = useRef<Step[]>([]);

  const saver = useMemo(
    () =>
      new Saver(async (ids) => {
        // Without a draft, a photo's tags are stored already or wait for an answer: only datapackage.json is left to write.
        const sent = Object.fromEntries(ids.filter((id) => draft.current[id]).map((id) => [id, draft.current[id]])) as Draft;
        let left = new Map<string, PhotoTag[]>();
        const check = (now: Map<string, PhotoTag[]>) => {
          left = new Map([...now].filter(([id, tags]) => outcome(tags, sent[id]) !== 'save'));
          const going = [...now.keys()].filter((id) => !left.has(id));
          for (const id of going) {
            saved.current.set(id, now.get(id)!);
            // The answer may never come: these tags, found in storage later, are this browser's own.
            for (const edit of [sent[id], draft.current[id]]) Object.assign(edit, { base: now.get(id), sent: sent[id].tags });
          }
          rebaseDraft(key, Object.fromEntries(going.map((id) => [id, draft.current[id]])));
          return new Set(left.keys());
        };
        const landed = (refused: string[]) => {
          const [done, rebased]: Draft[] = [{}, {}];
          const asks: Conflict[] = [];
          for (const id of Object.keys(sent)) {
            const edit = draft.current[id];
            const now = refused.includes(id) ? undefined : left.get(id);
            if (now) {
              saved.current.set(id, now);
              delete draft.current[id];
              // The draft in the browser stays until the person picks.
              if (outcome(now, edit) === 'ask') asks.push({ id, saved: now, here: edit.tags, at: edit.at });
              else done[id] = edit;
              continue;
            }
            if (!refused.includes(id)) saved.current.set(id, sent[id].tags);
            // A photo edited again while this save ran keeps its newer draft.
            if (edit === sent[id]) {
              done[id] = edit;
              delete draft.current[id];
            } else rebased[id] = Object.assign(edit, { base: saved.current.get(id) ?? NONE, sent: undefined });
          }
          clearDraft(key, done);
          rebaseDraft(key, rebased);
          // Their tags stay on screen, so the work goes on past them, but wait for no other save.
          setWithdrawn((was) => [...was.filter((id) => !sent[id]), ...refused]);
          const newer = new Map([...left].filter(([id]) => !refused.includes(id)));
          if (!newer.size) return;
          tagsRef.current = new Map([...tagsRef.current, ...newer]);
          setTags(tagsRef.current);
          // On these photos, Undo would put back tags from before the newer ones.
          undoStack.current = undoStack.current.flatMap(({ before, place }) => {
            const rest = new Map([...before].filter(([id]) => !newer.has(id)));
            return rest.size ? [{ before: rest, place }] : [];
          });
          setUndoCount(undoStack.current.length);
          if (!asks.length) return;
          page.current.asking = true;
          setConflicts((was) => [...was.filter((c) => !asks.some((a) => a.id === c.id)), ...asks]);
        };
        await saveTags(session, about, card, Object.keys(sent), (id) => sent[id].tags, (id) => sent[id].at, { check, landed });
      }, setStatus),
    [session, about, card, key],
  );
  const page = useRef<Open>({ saver, asking: start.conflicts.length > 0 });
  page.current.saver = saver;

  const commit = useCallback(
    (next: Map<string, PhotoTag[]>, changed: string[]) => {
      const at = nowTimestamp();
      const edits = Object.fromEntries(
        changed.map((id) => [id, { tags: next.get(id) ?? NONE, at, base: saved.current.get(id) ?? NONE, sent: draft.current[id]?.sent }]),
      ) as Draft;
      Object.assign(draft.current, edits);
      changeDraft(key, (kept) => void Object.assign(kept, edits));
      tagsRef.current = next;
      setTags(next);
      saver.mark(changed);
    },
    [saver, key],
  );

  /** Returns every photo's tags after the change. `place` is the photo Undo goes back to. */
  const edit = useCallback(
    (ids: string[], change: (tags: PhotoTag[], id: string) => PhotoTag[], place = 0): Map<string, PhotoTag[]> => {
      const before: Step['before'] = new Map();
      const next = new Map(tagsRef.current);
      for (const id of ids) {
        const old = next.get(id) ?? NONE;
        const updated = change(old, id);
        if (sameTags(old, updated)) continue;
        before.set(id, old);
        next.set(id, updated);
      }
      if (!before.size) return tagsRef.current;
      undoStack.current = [...undoStack.current.slice(1 - UNDO_LIMIT), { before, place }];
      setUndoCount(undoStack.current.length);
      commit(next, [...before.keys()]);
      return next;
    },
    [commit],
  );

  /** Returns the photo the change was made on. */
  const undo = useCallback(() => {
    const step = undoStack.current.pop();
    setUndoCount(undoStack.current.length);
    if (!step) return;
    const next = new Map(tagsRef.current);
    for (const [id, old] of step.before) next.set(id, old);
    commit(next, [...step.before.keys()]);
    return step.place;
  }, [commit]);

  /** Answers every conflict: the tags in storage stay, or this computer's replace them, which Undo takes back. */
  const settle = (keep: 'saved' | 'here') => {
    const here = new Map(conflicts.map((c) => [c.id, c.here]));
    setConflicts([]);
    if (keep === 'here') edit([...here.keys()], (_, id) => here.get(id)!, card.photos.findIndex((p) => here.has(p.mediaID)));
    else clearDraft(key, Object.fromEntries(conflicts.map((c) => [c.id, { tags: c.here, at: c.at }])));
    page.current.asking = false;
    release();
  };

  useEffect(() => {
    saver.attach();
    const here = page.current;
    open.add(here);
    const unsaved = Object.keys(draft.current);
    if (unsaved.length) saver.mark(unsaved);
    const flush = () => void saver.flush();
    const onHidden = () => document.visibilityState === 'hidden' && flush();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!saver.busy) return;
      flush();
      e.preventDefault();
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', onBeforeUnload);
      open.delete(here);
      if (here.asking) release();
      flush();
      saver.dispose();
    };
  }, [saver]);

  return { tags, withdrawn, conflicts, settle, edit, undo, canUndo: undoCount > 0, status, saveNow: () => void saver.flush() };
}

export type Tagging = ReturnType<typeof useTagging>;
