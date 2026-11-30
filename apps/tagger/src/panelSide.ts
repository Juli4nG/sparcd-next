import { useSyncExternalStore } from 'react';

/** Which side of the photo the species panel sits on at wide widths, remembered on this computer. */
export type PanelSide = 'left' | 'right';

const KEY = 'sparcd-tagger-panel-side';
const listeners = new Set<() => void>();
// Held here too, so a choice still applies when storage refuses to keep it.
let side: PanelSide | undefined;

const get = (): PanelSide => {
  if (!side) {
    try {
      side = localStorage.getItem(KEY) === 'right' ? 'right' : 'left';
    } catch {
      side = 'left';
    }
  }
  return side;
};

const set = (next: PanelSide) => {
  side = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {}
  for (const l of listeners) l();
};

const subscribe = (l: () => void) => {
  // A choice made in another tab, or storage cleared there.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    side = undefined;
    l();
  };
  listeners.add(l);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
};

export function usePanelSide(): [PanelSide, (side: PanelSide) => void] {
  return [useSyncExternalStore(subscribe, get), set];
}
