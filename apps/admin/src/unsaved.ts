import { useEffect } from 'react';

const LEAVE = 'Leave without saving your changes?';
/** What to ask for each thing that would be lost. */
const open: string[] = [];

/** Asks before anything typed would be lost. True when it's fine to go on. */
export const mayLeave = () => !open.length || window.confirm(open.at(-1));

export function useUnsaved(dirty: boolean, question = LEAVE) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    open.push(question);
    window.addEventListener('beforeunload', warn);
    return () => {
      open.splice(open.lastIndexOf(question), 1);
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, question]);
}
