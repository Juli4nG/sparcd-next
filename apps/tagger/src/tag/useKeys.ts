import { useEffect, useMemo, useRef, useState } from 'react';
import type { Session, Species } from '@sparcd/bucket';
import type { Card } from '../data/card';
import { speciesKey, type PhotoTag } from '../data/tags';
import { numberKeys, siteUses, withNumber } from './favorites';
import { NO_KEYS, letterKeys, pinKeys, updateKeys, withLetter, type LoadedKeys, type SavedKeys } from './keys';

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
  /** The last save of the keys failed; they work here until it's tried again. */
  failed: boolean;
};

/** The person's keys for this upload, saved in their bucket whenever a key takes a species. */
export function useKeys(session: Session, species: Species[], card: Card, tags: Map<string, PhotoTag[]>, loaded: LoadedKeys, n: number): Keys {
  // A shared upload, or one with no site, has no history to rank by.
  const site = card.own || card.lab ? card.deployment.locationID : '';
  const [keys, setKeys] = useState(loaded.saved);
  const [failed, setFailed] = useState(false);
  const kept = keys?.numbers ?? loaded.start;
  const uses = useMemo(() => siteUses(card.site.observations, site ? card.site.cards : new Set(), card.photos, tags), [card, site, tags]);
  const { shown, kept: keeps } = useMemo(() => numberKeys(species, uses, n, kept), [species, uses, n, kept]);
  const own = keys?.letters ?? {};
  const labLetters = useMemo(() => letterKeys(species), [species]);
  const letters = useMemo(() => letterKeys(species, keys?.letters), [species, keys]);
  const known = useMemo(() => new Set(species.map(speciesKey)), [species]);

  // Edits go out one at a time, each onto the latest file; the screen shows them at once.
  const queue = useRef(Promise.resolve());
  const pending = useRef(0);
  const save = (edit: (k: SavedKeys) => SavedKeys) => {
    setKeys((k) => edit(k ?? NO_KEYS));
    pending.current++;
    queue.current = queue.current
      .then(() => updateKeys(session.bucket, edit))
      .then(
        (latest) => {
          setFailed(false);
          // The file as stored, others' changes included, once nothing of ours is still on its way.
          if (pending.current === 1) setKeys(latest);
        },
        () => setFailed(true),
      )
      .finally(() => pending.current--);
  };

  // A free key that took a common species keeps it from now on.
  const tried = useRef('');
  useEffect(() => {
    const have = keys?.numbers ?? [];
    if (!keeps.some((k, i) => k !== null && (have[i] ?? null) !== k)) return;
    const pins = JSON.stringify(keeps);
    if (tried.current === pins) return;
    tried.current = pins;
    save((k) => pinKeys(k, keeps, known));
  });

  return {
    numbers: shown,
    kept: keeps,
    letters,
    labLetters,
    own,
    failed,
    used: (s) => {
      const at = shown.indexOf(s);
      if (at !== -1 && keeps[at] === null) save((k) => pinKeys(k, keeps.map((_, i) => (i === at ? speciesKey(s) : null)), known));
    },
    setNumber: (i, s) => {
      const showing = shown.map((x) => x && speciesKey(x));
      save((k) => ({ ...k, numbers: withNumber(k.numbers, showing, n, i, speciesKey(s)) }));
    },
    setLetter: (letter, s) => save((k) => withLetter(k, letter, s === undefined || s === labLetters.get(letter) ? undefined : s && speciesKey(s))),
  };
}
