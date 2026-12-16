import { useMemo, useSyncExternalStore } from 'react';
import type { Species } from '@sparcd/bucket';
import { allKeys, letterKeys, withKey, withoutKeys, type LoadedKeys, type SaveProblem } from './keys';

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
export function useKeys(species: Species[], loaded: LoadedKeys): Keys {
  const { keys: own, problem } = useSyncExternalStore(loaded.subscribe, loaded.get);
  const all = useMemo(() => allKeys(species, own), [species, own]);
  const lab = useMemo(() => letterKeys(species), [species]);
  return {
    all,
    lab,
    problem,
    set: (s, key) => void loaded.save((k) => withKey(k, lab, s, key)),
    clear: (s) => void loaded.save((k) => withoutKeys(k, lab, s)),
  };
}
