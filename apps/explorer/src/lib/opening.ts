// Reading the lab: when someone signs in, when they ask, and when they come
// back to the tab. Tables that haven't changed aren't downloaded again.

import { S3Error, type Session } from '@sparcd/bucket';
import { openLab } from '@/data';
import { useStore } from '@/store';

/** A tab shown again reads again once what it has is this old. */
export const REREAD_MS = 60_000;

/** Read everyone's packages. A read that ends after a sign-out or another read changes nothing. */
export async function checkForUploads(session: Session | null = useStore.getState().session): Promise<void> {
  if (!session) return;
  const generation = useStore.getState().beginRead();
  const current = () => {
    const s = useStore.getState();
    return s.session === session && s.generation === generation;
  };
  try {
    const read = await openLab(session, (done, total) => current() && useStore.setState({ progress: { done, total } }));
    if (current()) useStore.getState().applyRead(read);
  } catch (err) {
    if (!current()) return;
    const refused = err instanceof S3Error && (err.status === 401 || err.status === 403);
    useStore.setState({
      checking: false,
      checkError: refused ? 'Log out and sign in again.' : 'Check your internet connection and try again.',
      // Rows a login may no longer read don't stay on screen.
      ...(refused && { loaded: [], model: null }),
    });
  }
}

/** Read again when the tab is shown after a while. Returns how to stop. */
export function rereadWhenShown(): () => void {
  const shown = () => {
    const { checking, checkedAt } = useStore.getState();
    if (document.visibilityState === 'visible' && !checking && Date.now() - (checkedAt ?? 0) >= REREAD_MS) void checkForUploads();
  };
  document.addEventListener('visibilitychange', shown);
  return () => document.removeEventListener('visibilitychange', shown);
}

/** Where storage answers, without its final slash. */
export async function storageUrl({ bucket }: Session): Promise<string> {
  return (await bucket.presignGet('lab.json')).split(`/${bucket.name}/`)[0];
}
