import { sameSpecies, sameTags, type PhotoTag } from './tags';

/**
 * An edit not yet saved: the photo's tags, when, and the saved tags they changed. Drafts from before 2026-12-22 have no
 * `base`. `sent` is what this browser was last saving there with no answer yet: storage may hold it already.
 */
export type Edit = { tags: PhotoTag[]; at: string; base?: PhotoTag[]; sent?: PhotoTag[] };

/** The edits not yet saved, by photo ID, kept in the browser so closing the page loses nothing. */
export type Draft = Record<string, Edit>;

/**
 * What an edit comes to when storage holds `now`: `save` it over tags it was based on or this browser sent, keep the stored
 * tags, or `ask` whose are right. Kept are tags saved elsewhere that say the same, or an edit that was undone before it saved.
 */
export function outcome(now: PhotoTag[], { tags, base = [], sent }: Edit): 'save' | 'keep' | 'ask' {
  if (sameTags(now, base) || (sent && sameTags(now, sent))) return 'save';
  return sameSpecies(now, tags) || (!sent && sameTags(base, tags)) ? 'keep' : 'ask';
}

/** `owner` is whose upload it is when it's another lab member's: both may have uploads with the same ID. */
export const draftKey = (code: string, deploymentID: string, owner?: string) =>
  `sparcd-next.tagger.draft.${code}.${owner ? `${owner}/` : ''}${deploymentID}`;

export function readDraft(key: string): Draft {
  try {
    return JSON.parse(localStorage.getItem(key) ?? '{}') as Draft;
  } catch {
    return {};
  }
}

export function writeDraft(key: string, draft: Draft): void {
  try {
    if (Object.keys(draft).length) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch {
    /* the beforeunload prompt still guards this visit */
  }
}

/** Changes the draft as it is now, which another tab on the same upload may have written since. */
export function changeDraft(key: string, change: (draft: Draft) => void): void {
  const draft = readDraft(key);
  change(draft);
  writeDraft(key, draft);
}

/** Writes what these edits are based on now, but for a photo edited again since in another tab. */
export const rebaseDraft = (key: string, edits: Draft): void =>
  changeDraft(key, (draft) => {
    for (const [id, edit] of Object.entries(edits)) if (draft[id]?.at === edit.at && sameTags(draft[id].tags, edit.tags)) draft[id] = edit;
  });

/** Takes out `saved`, but for a photo edited again since, here or in another tab. */
export const clearDraft = (key: string, saved: Draft): void =>
  changeDraft(key, (draft) => {
    for (const [id, was] of Object.entries(saved)) if (draft[id]?.at === was.at && sameTags(draft[id].tags, was.tags)) delete draft[id];
  });

/** A photo whose saved tags changed after this browser's unsaved ones were made, as on another computer. */
export type Conflict = { id: string; saved: PhotoTag[]; here: PhotoTag[]; at: string };

/** The `shown` tags with the draft laid over them, the photos whose draft still needs saving, and those the person has to pick for. */
export function restoreDraft(stored: Map<string, PhotoTag[]>, draft: Draft, shown = stored): { tags: Map<string, PhotoTag[]>; unsaved: string[]; conflicts: Conflict[] } {
  const tags = new Map(shown);
  const unsaved: string[] = [];
  const conflicts: Conflict[] = [];
  for (const [id, entry] of Object.entries(draft)) {
    const saved = stored.get(id) ?? [];
    if (sameTags(saved, entry.tags)) continue;
    const what = outcome(saved, entry);
    if (what === 'ask') conflicts.push({ id, saved, here: entry.tags, at: entry.at });
    if (what !== 'save') continue;
    tags.set(id, entry.tags);
    unsaved.push(id);
  }
  return { tags, unsaved, conflicts };
}
