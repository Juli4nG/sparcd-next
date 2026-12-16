import { describe, expect, it } from 'vitest';
import { MAX_STALLS, newStalls } from '../src/send/stalls';

const fail = (s: ReturnType<typeof newStalls>, times: number, online = true) => Array.from({ length: times }, () => s.stalled(online)).at(-1);

describe('newStalls', () => {
  it('stops after MAX_STALLS runs in a row that upload nothing new', () => {
    const s = newStalls();
    expect(fail(s, MAX_STALLS - 1)).toBe(false);
    expect(s.stalled(true)).toBe(true);
  });

  it('doesn’t count what storage already had as something uploaded', () => {
    const s = newStalls();
    s.uploaded(40);
    expect(fail(s, MAX_STALLS - 1)).toBe(false);
    s.uploaded(40);
    expect(s.stalled(true)).toBe(true);
  });

  it('starts the count again after a run that uploads more than ever before, not after one that only catches up', () => {
    const s = newStalls();
    s.uploaded(0);
    fail(s, MAX_STALLS - 1);
    s.uploaded(100);
    expect(s.stalled(true)).toBe(false);
    expect(fail(s, MAX_STALLS - 1)).toBe(false);
    s.uploaded(100);
    expect(s.stalled(true)).toBe(true);
  });

  it('doesn’t count a run that ends while offline', () => {
    const s = newStalls();
    expect(fail(s, MAX_STALLS * 2, false)).toBe(false);
  });

  it('starts the count again on reset, as when the person presses Try again', () => {
    const s = newStalls();
    fail(s, MAX_STALLS);
    s.reset();
    expect(s.stalled(true)).toBe(false);
  });
});
