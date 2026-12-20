// The page's side of reading the lab (read/reader.ts): when someone signs in,
// when they ask, and when they come back to the tab.

import { savedSignIn, type Session } from '@sparcd/bucket';
import type { CamtrapFacts, Detection, Display, FilterResult, Photo } from '@/data';
import type { Ask, Tell } from '@/read/reader';
import { useStore } from '@/store';

/** A tab shown again reads again once what it has is this old. */
export const REREAD_MS = 60_000;

type Reading = {
  ask: (message: Ask) => void;
  stop: () => void;
  /** The pieces so far of the model on its way. */
  photos: Photo[];
  detections: Detection[];
  /** Downloads being made, by number. */
  files: Map<number, (files: Record<string, string> | null) => void>;
};
let reading: Reading | null = null;

/** Kept lists answer to this sign-in and what it may read, and only while the person is kept signed in. */
function keepFor({ parts: { login, who } }: Session): string | null {
  const signIn = savedSignIn();
  return signIn?.keep ? JSON.stringify([login, signIn.rev, who]) : null;
}

function hear(r: Reading, message: Tell): void {
  switch (message.tell) {
    case 'progress':
      return useStore.setState({ checking: true, progress: message.done });
    case 'photos':
      for (const p of message.photos) r.photos.push(p);
      return;
    case 'detections':
      for (const d of message.detections) r.detections.push(d);
      return;
    case 'model': {
      const { build, settings, rest, failed, checkedAt, checking } = message;
      const model = { ...rest, photos: r.photos, detections: r.detections };
      r.photos = [];
      r.detections = [];
      return useStore.getState().applyRead({ build, settings, model, failed, checkedAt, checking });
    }
    case 'same':
      return useStore.setState({ failed: message.failed, checkedAt: message.checkedAt, checking: false, checkError: null });
    case 'failed':
      return useStore.setState({
        checking: false,
        checkError: message.refused ? 'Log out and sign in again.' : 'Check your internet connection and try again.',
        // Photos a login may no longer see don't stay on screen.
        ...(message.refused && { model: null }),
      });
    case 'camtrap':
      r.files.get(message.id)?.(message.files);
      r.files.delete(message.id);
  }
}

function begin(session: Session): void {
  const worker = new Worker(new URL('../read/worker.ts', import.meta.url), { type: 'module' });
  const r: Reading = {
    ask: (message) => worker.postMessage(message),
    stop: () => {
      reading = null;
      worker.terminate();
      for (const end of r.files.values()) end(null);
    },
    photos: [],
    detections: [],
    files: new Map(),
  };
  reading = r;
  useStore.setState({ checking: true });
  worker.onmessage = ({ data }: MessageEvent<Tell>) => reading === r && hear(r, data);
  worker.onerror = () => {
    if (reading !== r) return;
    // It couldn't be loaded, so it answers nothing: the next thing asked starts another.
    r.stop();
    reading = { ...r, ask: () => begin(session), stop: () => (reading = null) };
    hear(r, { tell: 'failed', refused: false });
  };
  worker.postMessage({ ask: 'open', parts: session.parts, keep: keepFor(session) });
  const { old } = useStore.getState();
  if (old) r.ask({ ask: 'old', old });
}

/** Reads everyone's packages for `session`, and again whenever asked. Returns how to stop, after which nothing more lands. */
export function startReading(session: Session): () => void {
  begin(session);
  const stopOld = useStore.subscribe((s, before) => s.old !== before.old && reading?.ask({ ask: 'old', old: s.old }));
  return () => {
    stopOld();
    reading?.stop();
  };
}

/** Read what changed since. */
export function checkForUploads(): void {
  if (!reading || useStore.getState().checking) return;
  useStore.setState({ checking: true, progress: null, checkError: null });
  reading.ask({ ask: 'check' });
}

/** Read again when the tab is shown after a while. Returns how to stop. */
export function rereadWhenShown(): () => void {
  const shown = () => {
    if (document.visibilityState === 'visible' && Date.now() - (useStore.getState().checkedAt ?? 0) >= REREAD_MS) checkForUploads();
  };
  document.addEventListener('visibilitychange', shown);
  return () => document.removeEventListener('visibilitychange', shown);
}

let downloads = 0;

/** The Camtrap DP files of `result`, of model number `build`. The rows they are made from aren't on the page. */
export async function camtrapFiles(build: number, result: FilterResult, display: Display, facts: CamtrapFacts): Promise<Record<string, string>> {
  const id = ++downloads;
  const files = await new Promise<Record<string, string> | null>((resolve) => {
    if (!reading) return resolve(null);
    reading.files.set(id, resolve);
    reading.ask({ ask: 'camtrap', id, build, result, display, facts });
  });
  if (!files) throw new Error('What is shown changed while the files were made.');
  return files;
}

/** Where storage answers, without its final slash. */
export async function storageUrl({ bucket }: Session): Promise<string> {
  return (await bucket.presignGet('lab.json')).split(`/${bucket.name}/`)[0];
}
