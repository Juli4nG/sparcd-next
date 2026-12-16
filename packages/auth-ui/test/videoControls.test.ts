// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { SPEEDS, bufferedEnd, controlsRect, formatTime, fractionAt, speedLabel, stepSpeed } from '../src/app/videoControls';

describe('speed', () => {
  it('steps through ¼× ½× 1× 1½× 2× 4× and stops at either end', () => {
    expect(SPEEDS.map(speedLabel)).toEqual(['¼×', '½×', '1×', '1½×', '2×', '4×']);
    const up = [0.25];
    while (up.length < 8) up.push(stepSpeed(up[up.length - 1], 1));
    expect(up).toEqual([0.25, 0.5, 1, 1.5, 2, 4, 4, 4]);
    expect(stepSpeed(1, -1)).toBe(0.5);
    expect(stepSpeed(0.25, -1)).toBe(0.25);
  });

  it('steps from a speed off the list to the nearest one on it', () => {
    expect(stepSpeed(1.25, 1)).toBe(1.5);
    expect(stepSpeed(1.25, -1)).toBe(1);
    expect(stepSpeed(8, -1)).toBe(4);
    expect(speedLabel(1.25)).toBe('1.25×');
  });
});

describe('formatTime', () => {
  it('writes m:ss, and h:mm:ss from an hour', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(9.9)).toBe('0:09');
    expect(formatTime(75)).toBe('1:15');
    expect(formatTime(3600 + 62)).toBe('1:01:02');
  });

  it('writes 0:00 while the length is unknown', () => {
    expect(formatTime(NaN)).toBe('0:00');
    expect(formatTime(Infinity)).toBe('0:00');
  });
});

it('turns a pointer position into a place along the bar, inside it', () => {
  const bar = { left: 100, width: 200 };
  expect(fractionAt(150, bar)).toBe(0.25);
  expect(fractionAt(50, bar)).toBe(0);
  expect(fractionAt(400, bar)).toBe(1);
  expect(fractionAt(150, { left: 0, width: 0 })).toBe(0);
});

it('finds where the loaded stretch around the playhead ends', () => {
  const ranges = (...r: [number, number][]) => ({ length: r.length, start: (i: number) => r[i][0], end: (i: number) => r[i][1] }) as TimeRanges;
  expect(bufferedEnd(ranges([0, 4], [10, 20]), 2)).toBe(4);
  expect(bufferedEnd(ranges([0, 4], [10, 20]), 12)).toBe(20);
  expect(bufferedEnd(ranges([0, 4]), 7)).toBe(7);
});

describe('controlsRect', () => {
  it('fits the picture as object-contain draws it, so the controls sit on the frame', () => {
    // A 16:9 video in a 3:2 box has bars above and below.
    expect(controlsRect({ w: 1920, h: 1080 }, { w: 600, h: 400 }, 320)).toEqual({ left: 0, top: 31.25, width: 600, height: 337.5 });
    // A 4:3 video in a wide box has bars at the sides.
    expect(controlsRect({ w: 640, h: 480 }, { w: 1000, h: 450 }, 320)).toEqual({ left: 200, top: 0, width: 600, height: 450 });
  });

  it('keeps the controls wide enough for a tall, narrow video, within the box', () => {
    expect(controlsRect({ w: 360, h: 640 }, { w: 800, h: 400 }, 320)).toEqual({ left: 240, top: 0, width: 320, height: 400 });
    expect(controlsRect({ w: 360, h: 640 }, { w: 280, h: 400 }, 320)).toEqual({ left: 0, top: 0, width: 280, height: 400 });
  });

  it('covers the whole box until the video says its size', () => {
    expect(controlsRect(null, { w: 600, h: 400 }, 320)).toEqual({ left: 0, top: 0, width: 600, height: 400 });
    expect(controlsRect({ w: 0, h: 0 }, { w: 600, h: 400 }, 320)).toEqual({ left: 0, top: 0, width: 600, height: 400 });
  });
});
