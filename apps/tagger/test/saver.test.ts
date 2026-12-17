import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Saver, type SaveStatus } from '../src/data/saver';

function setup(save: (ids: string[]) => Promise<void>) {
  const statuses: SaveStatus[] = [];
  const saver = new Saver(save, (s) => statuses.push(s), { debounceMs: 1000, retryMs: [2000, 5000], slowMs: 1000, holdFactor: 9 });
  return { saver, statuses };
}

describe('Saver', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('batches every photo edited in the quiet window into one save', async () => {
    const save = vi.fn(async (_ids: string[]) => {});
    const { saver, statuses } = setup(save);
    saver.mark(['a']);
    await vi.advanceTimersByTimeAsync(600);
    saver.mark(['b', 'a']);
    await vi.advanceTimersByTimeAsync(999);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(['a', 'b']);
    expect(statuses).toEqual(['kept', 'saving', 'saved']);
  });

  it('says the edits are kept on this computer while no save runs, and saving only while one does', async () => {
    const save = vi.fn((_ids: string[]) => new Promise<void>((resolve) => setTimeout(resolve, 5000)));
    const { saver, statuses } = setup(save);
    saver.mark(['a']);
    expect(statuses).toEqual(['kept']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(statuses).toEqual(['kept', 'saving']);
    saver.mark(['b']);
    expect(statuses).toEqual(['kept', 'saving']);
    // The slow save ends at 6 s and holds b back until 51 s.
    await vi.advanceTimersByTimeAsync(5000);
    expect(statuses).toEqual(['kept', 'saving', 'kept']);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(statuses).toEqual(['kept', 'saving', 'kept']);
    await vi.advanceTimersByTimeAsync(1);
    expect(statuses).toEqual(['kept', 'saving', 'kept', 'saving']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(statuses).toEqual(['kept', 'saving', 'kept', 'saving', 'saved']);
  });

  it('keeps one save in flight; edits made meanwhile go in the next one', async () => {
    let finish!: () => void;
    const save = vi.fn((_ids: string[]) => new Promise<void>((resolve) => (finish = resolve)));
    const { saver } = setup(save);
    saver.mark(['a']);
    void saver.flush();
    saver.mark(['b']);
    void saver.flush();
    expect(save).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls.map((c) => c[0])).toEqual([['a'], ['b']]);
  });

  it('after a slow save, edits made during it and after wait until saving has had a tenth of the time', async () => {
    // Each save takes 5 s, as a big package's observations.csv does going up a home connection.
    const save = vi.fn((_ids: string[]) => new Promise<void>((resolve) => setTimeout(resolve, 5000)));
    const { saver } = setup(save);
    saver.mark(['a']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1);
    // Tagging on, one photo a second, with pauses past the quiet window.
    for (const id of ['b', 'c', 'd']) {
      saver.mark([id]);
      await vi.advanceTimersByTimeAsync(1500);
    }
    // The first save ended at 6 s; nothing more goes before 6 + 45 s.
    for (const id of ['e', 'f']) {
      saver.mark([id]);
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toEqual(['b', 'c', 'd', 'e', 'f']);
  });

  it('a slow save never holds back saving now, as on leaving the upload', async () => {
    const save = vi.fn((_ids: string[]) => new Promise<void>((resolve) => setTimeout(resolve, 5000)));
    const { saver } = setup(save);
    saver.mark(['a']);
    await vi.advanceTimersByTimeAsync(6000);
    saver.mark(['b']);
    const drained = saver.drain();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await drained).toBe(true);
    expect(save.mock.calls.map((c) => c[0])).toEqual([['a'], ['b']]);
  });

  it('a save now that fails right after a slow save goes again on its retry time, not the hold', async () => {
    let n = 0;
    const save = vi.fn((_ids: string[]) => (++n === 2 ? Promise.reject(new Error('offline')) : new Promise<void>((resolve) => setTimeout(resolve, 5000))));
    const { saver, statuses } = setup(save);
    saver.mark(['a']);
    await vi.advanceTimersByTimeAsync(6000);
    // Hiding the page saves at once, and that save fails.
    saver.mark(['b']);
    void saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(statuses.at(-1)).toBe('error');
    await vi.advanceTimersByTimeAsync(1999);
    expect(save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(3);
    expect(save.mock.calls[2][0]).toEqual(['b']);
  });

  it('a quick save holds nothing back', async () => {
    const save = vi.fn((_ids: string[]) => new Promise<void>((resolve) => setTimeout(resolve, 500)));
    const { saver } = setup(save);
    saver.mark(['a']);
    await vi.advanceTimersByTimeAsync(1500);
    saver.mark(['b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('stops retrying once disposed, so a late retry cannot undo a newer save', async () => {
    let fail!: (e: Error) => void;
    const save = vi.fn((_ids: string[]) => new Promise<void>((_, reject) => (fail = reject)));
    const { saver } = setup(save);
    saver.mark(['a']);
    void saver.flush();
    saver.dispose();
    fail(new Error('offline'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('retries a failed batch by itself and reports when it gets through', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
    const { saver, statuses } = setup(save);
    saver.mark(['a', 'b']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(statuses).toEqual(['kept', 'saving', 'error']);
    expect(saver.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toEqual(['a', 'b']);
    expect(statuses).toEqual(['kept', 'saving', 'error', 'saved']);
    expect(saver.busy).toBe(false);
  });
});
