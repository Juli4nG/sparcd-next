/** Runs in a row that end in trouble without uploading anything new, before the upload stops starting again by itself. */
export const MAX_STALLS = 5;

/**
 * Counts the runs that end in trouble without uploading anything new. A run
 * that passes the most files ever uploaded starts the count again. A run that
 * ends while the browser is offline doesn't count: uploading carries on once
 * the internet is back, however long that takes.
 */
export function newStalls() {
  let best = 0;
  let moved = false;
  let stalls = 0;
  return {
    /** Files uploaded so far, as the running upload counts them. */
    uploaded(n: number) {
      if (n <= best) return;
      best = n;
      moved = true;
    },
    /** A run ended in trouble; true once it's time to stop and ask. */
    stalled(online: boolean) {
      if (moved) stalls = 0;
      else if (online) stalls++;
      moved = false;
      return stalls >= MAX_STALLS;
    },
    reset() {
      stalls = 0;
    },
  };
}
