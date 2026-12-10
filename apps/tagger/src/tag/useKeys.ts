import { useEffect, useMemo, useState } from 'react';
import type { Session, Species } from '@sparcd/bucket';
import type { Card } from '../data/card';
import { speciesKey } from '../data/tags';
import { numberKeys, withNumber } from './favorites';
import { letterKeys, writeKeys, type SavedKeys } from './keys';

/** Where this computer kept each site's number keys before they were saved with the person's uploads. */
const OLD_KEYS = 'sparcd-tagger-number-keys';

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

function oldKeys(at: string): (string | null)[] {
  try {
    return JSON.parse(localStorage.getItem(at) ?? '[]');
  } catch {
    return [];
  }
}

const same = (a: (string | null)[], b: (string | null)[]) => a.length === b.length && a.every((k, i) => k === b[i]);

/** The person's keys for this upload, saved in their bucket whenever a key takes a species. */
export function useKeys(session: Session, species: Species[], card: Card, saved: SavedKeys | null, n: number): Keys {
  // A shared upload, or one with no site, has no history to rank by.
  const site = card.own || card.lab ? card.deployment.locationID : '';
  const [keys, setKeys] = useState(saved);
  const [failed, setFailed] = useState(false);
  // Until someone has keys of their own, they start from what this computer showed at this site, so nothing moves.
  const kept = useMemo(() => keys?.numbers ?? (site ? oldKeys(`${OLD_KEYS}.${session.code}.${site}`) : []), [keys, site, session.code]);
  const { shown, kept: keeps } = useMemo(
    () => numberKeys(species, card.site.observations, site ? card.site.cards : new Set(), n, kept),
    [species, card, site, n, kept],
  );
  const own = keys?.letters ?? {};
  const labLetters = useMemo(() => letterKeys(species), [species]);
  const letters = useMemo(() => letterKeys(species, keys?.letters), [species, keys]);

  const save = (next: SavedKeys) => {
    setKeys(next);
    writeKeys(session.bucket, next).then(
      () => setFailed(false),
      () => setFailed(true),
    );
  };
  // A free key that took a common species keeps it from now on.
  useEffect(() => {
    if (keys ? !same(keeps, keys.numbers) : keeps.some((k) => k !== null)) save({ numbers: keeps, letters: own });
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
      if (at !== -1 && keeps[at] === null) save({ numbers: keeps.map((k, i) => (i === at ? speciesKey(s) : k)), letters: own });
    },
    setNumber: (i, s) => save({ numbers: withNumber(keeps, n, i, s), letters: own }),
    setLetter: (letter, s) => {
      const { [letter]: _, ...rest } = own;
      save({ numbers: keeps, letters: s === undefined || s === labLetters.get(letter) ? rest : { ...rest, [letter]: s && speciesKey(s) } });
    },
  };
}
