import { useEffect } from 'react';

let open = 0;

/** Asks before anything typed would be lost. True when it's fine to go on. */
export const mayLeave = () => !open || window.confirm('Leave without saving your changes?');

export function useUnsaved(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    open++;
    window.addEventListener('beforeunload', warn);
    return () => {
      open--;
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty]);
}
