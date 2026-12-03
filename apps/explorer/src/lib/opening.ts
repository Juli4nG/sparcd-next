// Opening the lab: what was read last time shows at once, then every package
// is read again and what changed is applied.

import type { Session } from '@sparcd/bucket';
import { ExplorerDb, openLab } from '@/data';
import { useStore } from '@/store';

const db = new ExplorerDb();

/** Read everyone's packages. A read that ends after a sign-out or another read changes nothing. */
export async function checkForUploads(session: Session | null = useStore.getState().session): Promise<void> {
  if (!session) return;
  const generation = useStore.getState().beginRead();
  const current = () => {
    const s = useStore.getState();
    return s.session === session && s.generation === generation;
  };
  try {
    const read = await openLab(session, db, {
      onCached: (cached) => current() && !useStore.getState().model && useStore.getState().applyRead(cached, true),
      onProgress: (done, total) => current() && useStore.setState({ progress: { done, total } }),
    });
    if (current()) useStore.getState().applyRead(read);
  } catch {
    if (current()) useStore.setState({ checking: false, checkError: 'Check your internet connection and try again.' });
  }
}
