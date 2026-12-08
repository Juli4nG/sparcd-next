// Pictures for the photo grid and the detail view: the `thumb.jpg` and
// `view.jpg` the Uploader stores beside every photo and video. Few load at
// once, because storage answers 429 to a burst. Everything here runs over
// injected I/O, so tests drive it without a browser or a server.

/** Image requests in flight at once. */
export const IMAGES_IN_FLIGHT = 6;
/** Pictures kept in memory. */
export const THUMBS_KEPT = 400;
/** How long a signed link is used before it is signed again, under the hour it has left at least. */
export const SIGNED_REUSE_MS = 50 * 60_000;
/** Waits before the second and third try of a picture that didn't load, so a 429 passes. */
export const RETRY_MS = [800, 2500];

/** `url` is a signed link, and `expires` when it stops being reused. */
export type Thumb = { url: string; expires: number };

export type ThumbIo = {
  presign(key: string): Promise<string>;
  /** Fetch an image URL, resolving once it has arrived, so its slot frees only then. */
  preload(url: string, signal: AbortSignal): Promise<void>;
  wait(ms: number): Promise<void>;
  now(): number;
};

/** One picture, fetched so it shows at once. Nothing is fetched once cancelled, even mid-signing. */
export async function loadPicture(io: ThumbIo, key: string, signal: AbortSignal): Promise<Thumb> {
  for (let attempt = 0; ; attempt++) {
    const url = await io.presign(key);
    signal.throwIfAborted();
    try {
      await io.preload(url, signal);
      return { url, expires: io.now() + SIGNED_REUSE_MS };
    } catch (err) {
      if (signal.aborted || attempt === RETRY_MS.length) throw err;
      await io.wait(RETRY_MS[attempt]);
      signal.throwIfAborted();
    }
  }
}

/** Pictures by key, least recently used first out. */
export class ThumbCache {
  private readonly entries = new Map<string, Thumb>();

  constructor(
    private readonly capacity: number,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /** The thumbnail, marked as just used. */
  get(key: string): Thumb | undefined {
    const thumb = this.peek(key);
    if (thumb) {
      this.entries.delete(key);
      this.entries.set(key, thumb);
    }
    return thumb;
  }

  /** The thumbnail, without touching its place in line. */
  peek(key: string): Thumb | undefined {
    const thumb = this.entries.get(key);
    if (thumb && thumb.expires <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return thumb;
  }

  set(key: string, thumb: Thumb): void {
    this.entries.delete(key);
    this.entries.set(key, thumb);
    while (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
  }

  /** Lets go of the pictures whose keys match. */
  forget(match: (key: string) => boolean): void {
    for (const key of this.entries.keys()) if (match(key)) this.entries.delete(key);
  }
}

/** Hears once when a wanted thumbnail is ready, or null when it can't be shown. */
export type ThumbListener = (thumb: Thumb | null) => void;

export type ThumbRequest = {
  /** Already cached: no request was made. */
  thumb?: Thumb;
  /** Lower goes first: 0 for a tile in view, more the further away it is. */
  setPriority(priority: number): void;
  /** No longer wanted: dropped from the line, or aborted when it is the last one waiting on it. */
  release(): void;
};

type Job = {
  key: string;
  priority: number;
  listeners: Set<ThumbListener>;
  controller: AbortController;
  running: boolean;
  /** Its picture isn't kept, even should it land. */
  forgotten?: boolean;
};

/**
 * At most `limit` loads in flight, the lowest priority first. Several tiles
 * wanting one key share one load; the load aborts when the last lets go.
 */
export class ThumbQueue {
  private readonly jobs = new Map<string, Job>();
  private inFlight = 0;
  private disposed = false;

  constructor(
    private readonly load: (key: string, signal: AbortSignal) => Promise<Thumb>,
    readonly cache: ThumbCache,
    private readonly limit = IMAGES_IN_FLIGHT,
  ) {}

  /** Loads running now, including aborted ones still settling. */
  get running(): number {
    return this.inFlight;
  }

  want(key: string, priority: number, listener: ThumbListener): ThumbRequest {
    const cached = this.cache.get(key);
    if (cached) return { thumb: cached, setPriority() {}, release() {} };
    let job = this.jobs.get(key);
    if (!job) {
      job = { key, priority, listeners: new Set(), controller: new AbortController(), running: false };
      this.jobs.set(key, job);
    }
    const mine = job;
    mine.listeners.add(listener);
    mine.priority = Math.min(mine.priority, priority);
    this.pump();
    return {
      setPriority: (p) => {
        mine.priority = p;
        this.pump();
      },
      release: () => {
        if (!mine.listeners.delete(listener) || mine.listeners.size) return;
        if (this.jobs.get(key) === mine) this.jobs.delete(key);
        if (mine.running) mine.controller.abort();
      },
    };
  }

  /** Stop everything and let every thumbnail go, as when someone signs out. */
  dispose(): void {
    this.disposed = true;
    this.forget(() => true);
  }

  /** Stop the loads and let go of the pictures whose keys match, as when the old SPARC'd login goes. */
  forget(match: (key: string) => boolean): void {
    for (const job of this.jobs.values()) {
      if (!match(job.key)) continue;
      job.forgotten = true;
      job.listeners.clear();
      job.controller.abort();
      this.jobs.delete(job.key);
    }
    this.cache.forget(match);
  }

  private pump(): void {
    while (!this.disposed && this.inFlight < this.limit) {
      let next: Job | undefined;
      for (const job of this.jobs.values()) if (!job.running && (!next || job.priority < next.priority)) next = job;
      if (!next) return;
      this.start(next);
    }
  }

  private start(job: Job): void {
    job.running = true;
    this.inFlight++;
    this.load(job.key, job.controller.signal)
      .then(
        (thumb) => {
          // A load that finished after its tiles let go is still worth keeping.
          if (this.disposed || job.forgotten) return;
          this.cache.set(job.key, thumb);
          for (const listener of job.listeners) listener(thumb);
        },
        () => {
          for (const listener of job.listeners) listener(null);
        },
      )
      .finally(() => {
        this.inFlight--;
        if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
        this.pump();
      });
  }
}

/**
 * Keeps a presigned URL of `key` usable for as long as it is wanted: signed
 * now, again shortly before it expires, and at once when `wake` fires (the
 * page shown or focused again, as timers sleep in a hidden tab) after it has
 * expired. Returns the stop function.
 */
export function keepSigned(
  io: Pick<ThumbIo, 'presign' | 'now'>,
  key: string,
  onUrl: (url: string) => void,
  wake: (check: () => void) => () => void,
): () => void {
  let stopped = false;
  let due = Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sign = () => {
    clearTimeout(timer);
    due = Infinity;
    io.presign(key).then(
      (url) => {
        if (stopped) return;
        due = io.now() + SIGNED_REUSE_MS;
        onUrl(url);
        timer = setTimeout(sign, SIGNED_REUSE_MS);
      },
      () => {},
    );
  };
  sign();
  const unwake = wake(() => {
    if (!stopped && io.now() >= due) sign();
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
    unwake();
  };
}
