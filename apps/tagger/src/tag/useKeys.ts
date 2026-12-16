import { useEffect, useMemo, useState } from 'react';
import type { Session, Species } from '@sparcd/bucket';
import { NO_KEYS, allKeys, fromStart, keysSaver, letterKeys, withKey, withoutKeys, type KeysEdit, type LoadedKeys, type SaveProblem } from './keys';

export type Keys = {
  /** Every key, lower-case, to the species it tags. */
  all: Map<string, Species>;
  /** The lab's letter keys. */
  lab: Map<string, Species>;
  /** Puts the species on `key`, a letter or 1 to 9, and on no other key. */
  set: (s: Species, key: string) => void;
  /** Takes every key off the species, a lab letter included. */
  clear: (s: Species) => void;
  /** A save failed and goes again with the next change, or a change was dropped since the keys changed elsewhere. */
  problem: SaveProblem;
};

/** The person's keys, saved in their bucket whenever they change one. Nothing changes a key but the person. */
export function useKeys(session: Session, species: Species[], loaded: LoadedKeys): Keys {
  const [saved, setSaved] = useState(loaded.saved);
  const [problem, setProblem] = useState<SaveProblem>(null);
  const all = useMemo(
    () => allKeys(species, saved?.numbers.length ? saved : { ...(saved ?? NO_KEYS), numbers: loaded.start }),
    [species, saved, loaded.start],
  );
  const lab = useMemo(() => letterKeys(species), [species]);

  // The screen shows an edit at once; the saver applies it to the file as it is then.
  const [saver] = useState(() =>
    keysSaver(session.bucket, (latest, problem) => {
      setProblem(problem);
      if (latest) setSaved(latest);
    }),
  );
  const save = (change: KeysEdit) => {
    const edit = fromStart(loaded.start, change);
    setSaved((k) => edit(k ?? NO_KEYS));
    setProblem((p) => (p === 'changed' ? null : p));
    void saver(edit);
  };

  // Number keys kept only on this computer go into the file once, so they follow the person too.
  useEffect(() => {
    if (loaded.start.length && !loaded.saved?.numbers.length) save((k) => k);
  }, []);

  return {
    all,
    lab,
    problem,
    set: (s, key) => save((k) => withKey(k, lab, s, key)),
    clear: (s) => save((k) => withoutKeys(k, lab, s)),
  };
}
