import { useEffect, useMemo, useRef, useState } from 'react';
import type { Session, Species } from '@sparcd/bucket';
import type { Card } from '../data/card';
import { speciesKey, type PhotoTag } from '../data/tags';
import { numberKeys, shownKeys, siteUses, withNumber } from './favorites';
import { NO_KEYS, fromStart, keysSaver, letterKeys, pinKeys, withLetter, type KeysEdit, type LoadedKeys, type SaveProblem, type SavedKeys } from './keys';

export type Keys = {
  /** What keys 1–n tag; undefined only when the species list runs out. */
  numbers: (Species | undefined)[];
  /** Which of them keep their species, by species key; null is a key still free. */
  kept: (string | null)[];
  letters: Map<string, Species>;
  labLetters: Map<string, Species>;
  own: SavedKeys['letters'];
  /** A species tagged from a free key keeps that key. */
  used: (s: Species) => void;
  setNumber: (i: number, s: Species) => void;
  /** Null turns the letter off; undefined gives it back to the lab. */
  setLetter: (letter: string, s: Species | null | undefined) => void;
  /** A save failed and goes again with the next change, or a change was dropped since the keys changed elsewhere. */
  problem: SaveProblem;
};

/** The person's keys for this upload, saved in their bucket whenever a key takes a species. */
export function useKeys(session: Session, species: Species[], card: Card, tags: Map<string, PhotoTag[]>, loaded: LoadedKeys, n: number): Keys {
  // A shared upload, or one with no site, has no history to rank by.
  const site = card.own || card.lab ? card.deployment.locationID : '';
  const [keys, setKeys] = useState(loaded.saved);
  const [problem, setProblem] = useState<SaveProblem>(null);
  const kept = keys?.numbers.length ? keys.numbers : loaded.start;
  const uses = useMemo(() => siteUses(card.site.observations, site ? card.site.cards : new Set(), card.photos, tags), [card, site, tags]);
  const { shown, kept: keeps } = useMemo(() => numberKeys(species, uses, n, kept), [species, uses, n, kept]);
  const own = keys?.letters ?? {};
  const labLetters = useMemo(() => letterKeys(species), [species]);
  const letters = useMemo(() => letterKeys(species, keys?.letters), [species, keys]);
  const known = useMemo(() => new Set(species.map(speciesKey)), [species]);

  // The screen shows an edit at once; the saver applies it to the file as it is then.
  const [saver] = useState(() =>
    keysSaver(session.bucket, (latest, problem) => {
      setProblem(problem);
      if (latest) setKeys(latest);
    }),
  );
  const save = (change: KeysEdit) => {
    const edit = fromStart(loaded.start, change);
    setKeys((k) => edit(k ?? NO_KEYS));
    setProblem((p) => (p === 'changed' ? null : p));
    void saver(edit);
  };

  // A free key that took a common species keeps it from now on.
  const tried = useRef('');
  useEffect(() => {
    const have = keys?.numbers ?? [];
    if (!keeps.some((k, i) => k !== null && (have[i] ?? null) !== k)) return;
    const pins = JSON.stringify(keeps);
    if (tried.current === pins) return;
    tried.current = pins;
    save((k) => pinKeys(k, numberKeys(species, uses, n, k.numbers).kept, known));
  });

  return {
    numbers: shown,
    kept: keeps,
    letters,
    labLetters,
    own,
    problem,
    // Number edits work out the layout from the keys as saved, never from what a stale tab showed.
    used: (s) => {
      const at = shown.indexOf(s);
      if (at === -1 || keeps[at] !== null) return;
      save((k) => {
        const now = numberKeys(species, uses, n, k.numbers);
        const i = now.shown.indexOf(s);
        return i !== -1 && now.kept[i] === null ? pinKeys(k, now.kept.map((_, j) => (j === i ? speciesKey(s) : null)), known) : k;
      });
    },
    setNumber: (i, s) => save((k) => ({ ...k, numbers: withNumber(k.numbers, shownKeys(species, uses, n, k.numbers), n, i, speciesKey(s)) })),
    setLetter: (letter, s) => save((k) => withLetter(k, letter, s === undefined || s === labLetters.get(letter) ? undefined : s && speciesKey(s))),
  };
}
