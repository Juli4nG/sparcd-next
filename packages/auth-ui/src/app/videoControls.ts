export const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 4] as const;
const SPEED_LABELS = new Map<number, string>([
  [0.25, '¼×'],
  [0.5, '½×'],
  [1, '1×'],
  [1.5, '1½×'],
  [2, '2×'],
  [4, '4×'],
]);

export const speedLabel = (rate: number): string => SPEED_LABELS.get(rate) ?? `${rate}×`;

/** The next listed speed slower (-1) or faster (+1) than `rate`; the same at either end. */
export function stepSpeed(rate: number, dir: -1 | 1): number {
  if (dir > 0) return SPEEDS.find((s) => s > rate) ?? SPEEDS[SPEEDS.length - 1];
  return [...SPEEDS].reverse().find((s) => s < rate) ?? SPEEDS[0];
}

let remembered = 1;
/** The speed last picked, which every video after it starts at until the page is left. */
export const rememberedSpeed = () => remembered;
export const rememberSpeed = (rate: number) => {
  remembered = rate;
};

/** m:ss, or h:mm:ss from an hour; 0:00 while the length isn't known. */
export function formatTime(seconds: number): string {
  const t = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Where along the bar a pointer at `x` is, 0–1. */
export const fractionAt = (x: number, bar: { left: number; width: number }): number =>
  bar.width > 0 ? Math.min(1, Math.max(0, (x - bar.left) / bar.width)) : 0;

/** The end of the loaded stretch that `time` sits in, or `time` when that part isn't loaded. */
export function bufferedEnd(ranges: TimeRanges, time: number): number {
  for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= time && time <= ranges.end(i)) return ranges.end(i);
  return time;
}

type Size = { w: number; h: number };
export type Rect = { left: number; top: number; width: number; height: number };

/**
 * Where the controls go: over the picture as object-contain draws it in `box`, so they sit on the frame and not in
 * its black bars, but at least `minWidth` wide (within the box) so a tall, narrow video still fits them.
 */
export function controlsRect(video: Size | null, box: Size, minWidth: number): Rect {
  if (!video || !video.w || !video.h) return { left: 0, top: 0, width: box.w, height: box.h };
  const k = Math.min(box.w / video.w, box.h / video.h);
  const height = video.h * k;
  const width = Math.min(box.w, Math.max(video.w * k, minWidth));
  return { left: (box.w - width) / 2, top: (box.h - height) / 2, width, height };
}
