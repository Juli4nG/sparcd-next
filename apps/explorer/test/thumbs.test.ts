import { describe, expect, it, vi } from 'vitest';
import { IMAGES_IN_FLIGHT, RETRY_MS, SIGNED_REUSE_MS, ThumbCache, ThumbQueue, keepSigned, loadPicture, type Thumb, type ThumbIo } from '../src/data';

const picture = (url: string): Thumb => ({ url, expires: Infinity });

/** Fails its first `failures` fetches. */
function fakeIo(failures = 0): ThumbIo & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    presign: async (key) => `https://server.example.org/${key}?signed`,
    preload: async (url) => {
      calls.push(`preload ${url}`);
      if (failures-- > 0) throw new Error('429');
    },
    wait: async (ms) => void calls.push(`wait ${ms}`),
    now: () => 0,
  };
}

describe('a picture', () => {
  const { signal } = new AbortController();
  const URL_A = 'https://server.example.org/a?signed';

  it('is signed, fetched, and reused until the link nears its end', async () => {
    expect(await loadPicture(fakeIo(), 'a', signal)).toEqual({ url: URL_A, expires: SIGNED_REUSE_MS });
  });

  it('waits and tries again when storage is busy, then gives up', async () => {
    const busy = fakeIo(1);
    await loadPicture(busy, 'a', signal);
    expect(busy.calls).toEqual([`preload ${URL_A}`, `wait ${RETRY_MS[0]}`, `preload ${URL_A}`]);
    const down = fakeIo(Infinity);
    await expect(loadPicture(down, 'a', signal)).rejects.toThrow('429');
    expect(down.calls.filter((c) => c.startsWith('preload'))).toHaveLength(1 + RETRY_MS.length);
  });

  it('is not fetched once cancelled', async () => {
    const io = fakeIo();
    await expect(loadPicture(io, 'a', AbortSignal.abort())).rejects.toThrow();
    expect(io.calls).toEqual([]);
  });
});

describe('the thumbnail cache', () => {
  it('evicts the least recently used', () => {
    const cache = new ThumbCache(2);
    cache.set('a', picture('a'));
    cache.set('b', picture('b'));
    expect(cache.get('a')?.url).toBe('a');
    cache.set('c', picture('c'));
    expect([cache.peek('a'), cache.peek('b'), cache.peek('c')].map((t) => t?.url)).toEqual(['a', undefined, 'c']);
  });

  it('stops reusing a signed link before it expires', () => {
    let now = 0;
    const cache = new ThumbCache(5, () => now);
    cache.set('a', { url: 'https://server.example.org/a', expires: 100 });
    expect(cache.get('a')).toBeDefined();
    now = 100;
    expect(cache.get('a')).toBeUndefined();
  });
});

type Pending = { key: string; signal: AbortSignal; resolve: (t: Thumb) => void; reject: (e: unknown) => void };

function queue(limit = IMAGES_IN_FLIGHT) {
  const pending: Pending[] = [];
  const q = new ThumbQueue(
    (key, signal) =>
      new Promise<Thumb>((resolve, reject) => {
        pending.push({ key, signal, resolve, reject });
        signal.addEventListener('abort', () => reject(signal.reason));
      }),
    new ThumbCache(100),
    limit,
  );
  return { q, pending };
}
const settle = () => new Promise((r) => setTimeout(r));

describe('loading thumbnails', () => {
  it(`keeps at most ${IMAGES_IN_FLIGHT} in flight, the tiles in view first`, async () => {
    const { q, pending } = queue();
    for (let i = 0; i < 10; i++) q.want(`far${i}`, 5 + i, () => {});
    q.want('inView', 0, () => {});
    expect(pending.map((p) => p.key)).toEqual(['far0', 'far1', 'far2', 'far3', 'far4', 'far5']);
    expect(q.running).toBe(IMAGES_IN_FLIGHT);
    pending[0].resolve(picture('blob:far0'));
    await settle();
    expect(pending.map((p) => p.key).slice(6)).toEqual(['inView']);
    expect(q.running).toBe(IMAGES_IN_FLIGHT);
  });

  it('moves a tile up the line when it scrolls into view', async () => {
    const { q, pending } = queue(1);
    q.want('first', 0, () => {});
    q.want('near', 2, () => {});
    const later = q.want('later', 3, () => {});
    later.setPriority(0);
    pending[0].resolve(picture('blob:first'));
    await settle();
    expect(pending.map((p) => p.key)).toEqual(['first', 'later']);
  });

  it('tells every tile wanting a photo, from one load, and keeps it for next time', async () => {
    const { q, pending } = queue();
    const heard: (Thumb | null)[] = [];
    q.want('a', 1, (t) => heard.push(t));
    q.want('a', 0, (t) => heard.push(t));
    expect(pending).toHaveLength(1);
    pending[0].resolve(picture('blob:a'));
    await settle();
    expect(heard.map((t) => t?.url)).toEqual(['blob:a', 'blob:a']);
    expect(q.want('a', 0, () => {}).thumb?.url).toBe('blob:a');
    expect(pending).toHaveLength(1);
  });

  it('never starts a tile scrolled away while it waited, and aborts one scrolled away while loading', async () => {
    const { q, pending } = queue(1);
    const loading = q.want('loading', 0, () => {});
    const waiting = q.want('waiting', 1, () => {});
    waiting.release();
    loading.release();
    expect(pending[0].signal.aborted).toBe(true);
    await settle();
    expect(pending.map((p) => p.key)).toEqual(['loading']);
    expect(q.running).toBe(0);
  });

  it('keeps loading while another tile still wants the photo', () => {
    const { q, pending } = queue();
    const one = q.want('a', 0, () => {});
    q.want('a', 0, () => {});
    one.release();
    expect(pending[0].signal.aborted).toBe(false);
  });

  it('says when a photo cannot be shown', async () => {
    const { q, pending } = queue();
    const heard: (Thumb | null)[] = [];
    q.want('gone', 0, (t) => heard.push(t));
    pending[0].reject(new Error('NoSuchKey'));
    await settle();
    expect(heard).toEqual([null]);
  });

  it('lets everything go when someone signs out, and starts nothing after', async () => {
    const { q, pending } = queue();
    const listener = vi.fn();
    q.want('a', 0, () => {});
    q.want('late', 0, listener);
    pending[0].resolve(picture('blob:a'));
    await settle();
    q.dispose();
    expect(q.cache.size).toBe(0);
    expect(pending[1].signal.aborted).toBe(true);
    q.want('after', 0, () => {});
    expect(pending).toHaveLength(2);
    expect(listener).not.toHaveBeenCalled();
  });

  it("lets the old SPARC'd pictures go, waiting, loading or kept, and keeps the rest", async () => {
    const { q, pending } = queue(2);
    const listener = vi.fn();
    q.want('old:0/kept', 0, () => {});
    q.want('next/kept', 0, () => {});
    pending[0].resolve(picture('blob:old'));
    pending[1].resolve(picture('blob:next'));
    await settle();
    q.want('old:0/loading', 0, listener);
    q.want('next/loading', 0, () => {});
    q.want('old:0/waiting', 0, listener);
    q.forget((key) => key.startsWith('old:'));
    expect([q.cache.peek('old:0/kept'), q.cache.peek('next/kept')].map((t) => t?.url)).toEqual([undefined, 'blob:next']);
    expect(pending.map((p) => [p.key, p.signal.aborted])).toEqual([
      ['old:0/kept', false],
      ['next/kept', false],
      ['old:0/loading', true],
      ['next/loading', false],
    ]);
    await settle();
    // The slot it freed doesn't go to the forgotten one waiting.
    expect(pending).toHaveLength(4);
    pending[3].resolve(picture('blob:next2'));
    await settle();
    expect(listener).not.toHaveBeenCalled();
    expect(q.running).toBe(0);
  });

  it('keeps no forgotten picture that lands anyway', async () => {
    const pending: ((t: Thumb) => void)[] = [];
    const q = new ThumbQueue((_key, _signal) => new Promise<Thumb>((resolve) => pending.push(resolve)), new ThumbCache(10));
    q.want('old:0/a', 0, () => {});
    q.forget(() => true);
    pending[0](picture('blob:a'));
    await settle();
    expect(q.cache.size).toBe(0);
  });
});

describe('a slot taken by a load cancelled mid-signing', () => {
  it('frees as soon as the tile scrolls away, and the picture is never fetched', async () => {
    let signed!: (url: string) => void;
    const io = fakeIo();
    io.presign = (key) => {
      io.calls.push(`presign ${key}`);
      return new Promise((resolve) => (signed = resolve));
    };
    const q = new ThumbQueue((key, s) => loadPicture(io, key, s), new ThumbCache(10), 1);
    const tile = q.want('slow', 0, () => {});
    tile.release();
    signed('https://server.example.org/slow?signed');
    await settle();
    expect(q.running).toBe(0);
    q.want('next', 0, () => {});
    expect(io.calls).toEqual(['presign slow', 'presign next']);
  });
});

describe('a link kept signed while it is shown', () => {
  it('is signed again before it expires, and at once when the page comes back after it has', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      let wake = () => {};
      const urls: string[] = [];
      const io = { presign: async () => `https://server.example.org/a?sig=${++n}`, now: () => Date.now() };
      const stop = keepSigned(io, 'a', (u) => urls.push(u), (check) => {
        wake = check;
        return () => (wake = () => {});
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(urls).toEqual(['https://server.example.org/a?sig=1']);
      wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(urls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(SIGNED_REUSE_MS);
      expect(urls).toEqual(['https://server.example.org/a?sig=1', 'https://server.example.org/a?sig=2']);
      // A hidden tab's timers sleep: coming back past the due time signs at once.
      vi.setSystemTime(Date.now() + SIGNED_REUSE_MS + 1);
      wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(urls.at(-1)).toBe('https://server.example.org/a?sig=3');
      stop();
      await vi.advanceTimersByTimeAsync(2 * SIGNED_REUSE_MS);
      expect(urls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
