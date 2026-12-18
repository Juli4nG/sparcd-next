import { RETRY_MS } from '@/data';

/** Does `work`, again after each wait in `RETRY_MS` while it fails, so a burst's 429 passes; not once `signal` is aborted. */
export async function retrying<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (signal.aborted || attempt === RETRY_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS[attempt]));
      signal.throwIfAborted();
    }
  }
}
