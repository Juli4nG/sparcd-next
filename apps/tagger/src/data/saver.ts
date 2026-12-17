/** `kept`: edits wait in the browser draft while a slow save's hold runs; `saving`: a save is running or about to. */
export type SaveStatus = 'idle' | 'kept' | 'saving' | 'saved' | 'error';

/** A save that takes longer than `slowMs` holds the next timed one back for `holdFactor` times as long. */
export type SaverOptions = { debounceMs: number; retryMs: number[]; slowMs: number; holdFactor: number };

const DEFAULTS: SaverOptions = { debounceMs: 1200, retryMs: [2000, 5000, 15000, 30000], slowMs: 2000, holdFactor: 9 };

/**
 * Batches the photos edited within one quiet window into a single save, keeps
 * one save in flight at a time, and retries a failed batch on its own.
 *
 * A save writes the whole observations.csv however few photos it carries, megabytes on a big package, and on a
 * home connection that upload slows the photos loading beside it. So after a slow save the next timed one waits
 * until saving has had the connection for at most a tenth of the time. Leaving, hiding the page and `drain`
 * still save at once, and every edit waits in the browser draft meanwhile.
 */
export class Saver {
  private pending = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private disposed = false;
  /** No timed save starts before this, in Date.now() time. */
  private holdUntil = 0;
  status: SaveStatus = 'idle';

  constructor(
    private readonly save: (ids: string[]) => Promise<void>,
    private readonly onStatus: (status: SaveStatus) => void,
    private readonly options: SaverOptions = DEFAULTS,
  ) {}

  /** Unsaved photos, including those being written right now. */
  get busy(): boolean {
    return this.pending.size > 0 || this.inFlight !== null;
  }

  mark(ids: Iterable<string>): void {
    for (const id of ids) this.pending.add(id);
    if (!this.inFlight && this.status !== 'error') this.setStatus(this.waiting());
    this.schedule(this.options.debounceMs);
  }

  /** Edits held back after a slow save are `kept`; the short wait before an ordinary save already reads as saving. */
  private waiting(): SaveStatus {
    return this.holdUntil > Date.now() + this.options.debounceMs ? 'kept' : 'saving';
  }

  /** Save now. While a save is running, the next one starts as soon as it ends. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    if (!this.pending.size) return Promise.resolve();
    const ids = [...this.pending];
    this.pending.clear();
    if (this.status !== 'error') this.setStatus('saving');
    const started = Date.now();
    this.inFlight = this.save(ids)
      .then(
        () => {
          this.failures = 0;
          const took = Date.now() - started;
          this.holdUntil = took > this.options.slowMs ? Date.now() + took * this.options.holdFactor : 0;
        },
        () => {
          for (const id of ids) this.pending.add(id);
          this.failures++;
          // A failed save goes again on `retryMs`, whatever the last good one took.
          this.holdUntil = 0;
        },
      )
      .finally(() => {
        this.inFlight = null;
        this.settle();
      });
    return this.inFlight;
  }

  /** Saves until nothing is left. False when a save fails; the failed photos stay queued. */
  async drain(): Promise<boolean> {
    while (this.busy) {
      await this.flush();
      if (this.failures) return false;
    }
    return true;
  }

  /** Undoes `dispose`: React's development mode unmounts and mounts a screen once more with the same saver. */
  attach(): void {
    this.disposed = false;
  }

  /** No more timed saves. A failed batch stays in the browser draft, which the upload's next opening saves; a retry from here could land after that and undo a newer edit. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }

  private settle(): void {
    const again = this.again;
    this.again = false;
    if (this.failures) {
      this.setStatus('error');
      const { retryMs } = this.options;
      this.schedule(retryMs[Math.min(this.failures, retryMs.length) - 1]);
    } else if (this.pending.size) {
      if (again) void this.flush();
      else {
        this.setStatus(this.waiting());
        this.schedule(this.options.debounceMs);
      }
    } else this.setStatus('saved');
  }

  /** A timed save. One that comes due during a save is left to `settle`, so slow saves don't run back to back. */
  private schedule(ms: number): void {
    clearTimeout(this.timer);
    if (this.disposed) return;
    this.timer = setTimeout(() => void (this.inFlight || this.flush()), Math.max(ms, this.holdUntil - Date.now()));
  }

  private setStatus(status: SaveStatus): void {
    if (status === this.status) return;
    this.status = status;
    this.onStatus(status);
  }
}
