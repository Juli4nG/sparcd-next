import { NOTHING_KEPT, keptOn } from './kept';
import { reader, type Ask, type Tell } from './reader';

const scope = self as unknown as { postMessage: (message: Tell) => void; onmessage: ((e: MessageEvent<Ask & { keep?: string | null }>) => void) | null };

let keep: string | null = null;
const ask = reader(
  (message) => scope.postMessage(message),
  // The built file's name changes with the code in it.
  () => (keep === null ? NOTHING_KEPT : keptOn(keep, import.meta.url)),
);
scope.onmessage = ({ data }) => {
  if (data.ask === 'open') keep = data.keep ?? null;
  void ask(data);
};
