import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { Species } from '@sparcd/bucket';
import { allKeys, letterKeys, shiftTap, withKey, withoutKeys, type LoadedKeys, type SaveProblem } from './keys';

export type Keys = {
  /** Every key, lower-case but Shift, to the species it tags. */
  all: Map<string, Species>;
  /** The lab's keys: letters and Shift. */
  lab: Map<string, Species>;
  /** Puts the species on `key`, a letter, 1 to 9 or Shift, and on no other key. */
  set: (s: Species, key: string) => void;
  /** Takes every key off the species, the lab's included. */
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

/** Calls `onShift` with the key release that ends a press of Shift on its own (`shiftTap`). */
export function useShiftTap(onShift: (e: KeyboardEvent) => void): void {
  const latest = useRef(onShift);
  latest.current = onShift;
  useEffect(() => {
    const tap = shiftTap();
    const down = (e: KeyboardEvent) => tap.down(e);
    const up = (e: KeyboardEvent) => tap.up(e) && latest.current(e);
    const cancel = () => tap.cancel();
    const blur = () => tap.blur();
    // Capture, so a dialog that keeps a key press to itself still spoils a Shift held meanwhile.
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('pointerdown', cancel, true);
    // A pointer that went down before Shift and is let go while it's held.
    window.addEventListener('click', cancel, true);
    window.addEventListener('wheel', cancel, { capture: true, passive: true });
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('click', cancel, true);
      window.removeEventListener('wheel', cancel, true);
      window.removeEventListener('blur', blur);
    };
  }, []);
}
