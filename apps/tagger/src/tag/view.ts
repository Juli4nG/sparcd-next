import type { Media } from '@sparcd/bucket';
import { tagState, type PhotoTag, type TagState } from '../data/tags';

export const isVideo = (m: Media): boolean => m.fileMediatype.startsWith('video/');

/** "photo" or "video", for words about one item. */
export const kindOf = (m: Media): 'photo' | 'video' => (isVideo(m) ? 'video' : 'photo');

/** What `all` items with `videos` videos among them are called, as the Uploader says it. */
export type Kinds = 'photo' | 'video' | 'both';
export const kindsOf = (videos: number, all: number): Kinds => (!videos ? 'photo' : videos === all ? 'video' : 'both');
const WORDS = { photo: ['photo', 'photos'], video: ['video', 'videos'], both: ['photo or video', 'photos and videos'] };

/** "photo", "videos", or "photos and videos", for `n` of them. */
export const itemWord = (n: number, kinds: Kinds): string => WORDS[kinds][n === 1 ? 0 : 1];

/** "1 photo", "14 videos", or "32 photos and videos". */
export const itemCount = (n: number, kinds: Kinds): string => `${n.toLocaleString()} ${itemWord(n, kinds)}`;

/**
 * Where tagging photo `from` moves to when "Next photo after tagging" is on. An untagged photo moves to the
 * next untagged one, wrapping round. A Blank one, as when checking photos all marked Blank at once, moves
 * to the next photo. Adding to a photo with a species stays put.
 */
export function nextAfterTagging(photos: Media[], tags: Map<string, PhotoTag[]>, from: number, before: TagState, moveOn: boolean): number | null {
  if (!moveOn || before === 'tagged') return null;
  if (before === 'nothing') return from + 1 < photos.length ? from + 1 : null;
  for (let k = 1; k < photos.length; k++) {
    const i = (from + k) % photos.length;
    if (tagState(tags.get(photos[i].mediaID)) === 'untagged') return i;
  }
  return null;
}

/**
 * The `n` photos to have loaded before they're asked for, nearest first: the next one, for →, then the way tagging on
 * goes from photo to photo: from an untagged one where `nextAfterTagging` goes, from any other to the next, as from a
 * photo marked blank or with → past one with a species. With "Next photo after tagging" off, the next in order.
 */
export function photosAhead(photos: Media[], tags: Map<string, PhotoTag[]>, from: number, moveOn: boolean, n: number): number[] {
  if (!photos.length) return [];
  const ahead = from + 1 < photos.length ? [from + 1] : [];
  const path = new Set([from]);
  for (let i = from; ahead.length < n; ) {
    const next =
      moveOn && tagState(tags.get(photos[i].mediaID)) === 'untagged'
        ? nextAfterTagging(photos, tags, i, 'untagged', true)
        : i + 1 < photos.length
          ? i + 1
          : null;
    if (next === null || path.has(next)) break;
    i = next;
    path.add(i);
    if (!ahead.includes(i)) ahead.push(i);
  }
  return ahead;
}

// Zoom on the big photo. The transform is translate(x, y) scale(s) about the box's centre.

export const MAX_ZOOM = 4;
/** Past this the full-size original is worth loading over view.jpg's 1600 px. */
export const ORIGINAL_AT = 1.5;
export const DOUBLE_TAP_ZOOM = 2.5;

export type Zoom = { s: number; x: number; y: number };
export type Size = { w: number; h: number };

export const NO_ZOOM: Zoom = { s: 1, x: 0, y: 0 };

/** The photo's size inside the box, as object-contain draws it. */
export function contained(image: Size, box: Size): Size {
  const k = Math.min(box.w / image.w, box.h / image.h);
  return { w: image.w * k, h: image.h * k };
}

/** Scale within 1–4×, and a pan that never shows past the photo's edge; a side smaller than the box stays centred. */
export function clampZoom({ s, x, y }: Zoom, photo: Size, box: Size): Zoom {
  s = Math.min(MAX_ZOOM, Math.max(1, s));
  const room = (side: number, boxSide: number) => Math.max(0, (side * s - boxSide) / 2);
  const rx = room(photo.w, box.w);
  const ry = room(photo.h, box.h);
  return { s, x: Math.min(rx, Math.max(-rx, x)), y: Math.min(ry, Math.max(-ry, y)) };
}

type Point = { x: number; y: number };

/**
 * Zoom to `s` so the spot of the photo under `from` ends up under `to` (both relative to the box's
 * centre): the same point for the wheel and a double tap, the fingers' moving midpoint for a pinch.
 */
export function zoomAt(z: Zoom, s: number, from: Point, photo: Size, box: Size, to: Point = from): Zoom {
  const k = Math.min(MAX_ZOOM, Math.max(1, s)) / z.s;
  return clampZoom({ s: z.s * k, x: to.x - (from.x - z.x) * k, y: to.y - (from.y - z.y) * k }, photo, box);
}

// Brighten: off, brighter, brightest. It lasts from photo to photo, since night photos come in runs.
// A gamma curve, not CSS brightness(): on infrared night photos brightness() lifts the dark woods only
// by turning the flash-lit animal into a white blob, while gamma lifts the shadows and keeps its detail.

export const BRIGHTEN = [
  { label: 'Brighten', state: 'off', gamma: 1 },
  { label: 'Brighter', state: 'brighter', gamma: 0.6 },
  { label: 'Brightest', state: 'brightest', gamma: 0.4 },
] as const;

export const nextBrighten = (level: number): number => (level + 1) % BRIGHTEN.length;

/** A Brighten level saved in this browser, or none when it isn't one. */
export function storedBrighten(text: string | null): number {
  const level = Number(text);
  return Number.isInteger(level) && level >= 0 && level < BRIGHTEN.length ? level : 0;
}

// Adjust: the sliders, on top of Brighten. They only change what's on screen, and go back to normal on the next photo unless kept for every photo.

export type Adjust = { brightness: number; contrast: number; saturation: number; hue: number };

export const NO_ADJUST: Adjust = { brightness: 100, contrast: 100, saturation: 100, hue: 0 };

export const SLIDERS: { id: keyof Adjust; label: string; min: number; max: number; unit: string; css: string; cssUnit: string }[] = [
  { id: 'brightness', label: 'Brightness', min: 20, max: 300, unit: '%', css: 'brightness', cssUnit: '%' },
  { id: 'contrast', label: 'Contrast', min: 20, max: 300, unit: '%', css: 'contrast', cssUnit: '%' },
  { id: 'saturation', label: 'Saturation', min: 0, max: 300, unit: '%', css: 'saturate', cssUnit: '%' },
  { id: 'hue', label: 'Hue', min: -180, max: 180, unit: '°', css: 'hue-rotate', cssUnit: 'deg' },
];

/** Adjust values saved in this browser, or null when they aren't four slider values in range. */
export function storedAdjust(text: string | null): Adjust | null {
  try {
    const a = JSON.parse(text ?? '');
    const ok = a && typeof a === 'object' && SLIDERS.every((s) => typeof a[s.id] === 'number' && a[s.id] >= s.min && a[s.id] <= s.max);
    return ok ? Object.fromEntries(SLIDERS.map((s) => [s.id, a[s.id]])) as Adjust : null;
  } catch {
    return null;
  }
}

export const isAdjusted = (a: Adjust): boolean => SLIDERS.some((s) => a[s.id] !== NO_ADJUST[s.id]);

/** The CSS filter for a Brighten level and the sliders; undefined when the photo shows as taken. */
export function photoFilter(level: number, adjust: Adjust): string | undefined {
  const parts = SLIDERS.filter((s) => adjust[s.id] !== NO_ADJUST[s.id]).map((s) => `${s.css}(${adjust[s.id]}${s.cssUnit})`);
  if (level) parts.unshift(`url(#brighten-${level})`);
  return parts.length ? parts.join(' ') : undefined;
}

// The grid of every photo in the upload.

export type GridFilter = 'left' | 'tagged' | 'all';

export function filterCounts(photos: Media[], tags: Map<string, PhotoTag[]>): Record<GridFilter, number> {
  const left = photos.filter((p) => tagState(tags.get(p.mediaID)) === 'untagged').length;
  return { left, tagged: photos.length - left, all: photos.length };
}

/** Each shown photo's place in the upload. */
export function filtered(photos: Media[], tags: Map<string, PhotoTag[]>, filter: GridFilter): number[] {
  const out: number[] = [];
  photos.forEach((p, i) => {
    const untagged = tagState(tags.get(p.mediaID)) === 'untagged';
    if (filter === 'all' || untagged === (filter === 'left')) out.push(i);
  });
  return out;
}

/** "Coyote", "Coyote +1", or the lab's name for blank; empty for an untagged photo. */
export function tileLabel(tags: PhotoTag[] | undefined, nameOf: (t: PhotoTag) => string): string {
  if (!tags?.length) return '';
  return tags.length > 1 ? `${nameOf(tags[0])} +${tags.length - 1}` : nameOf(tags[0]);
}

/** How big the grid's photos are. Small is three to a row at phone width; Extra large is one to a row on a laptop. */
export type TileSize = 's' | 'm' | 'l' | 'xl';
export const TILE_SIZES: { id: TileSize; short: string; name: string; fewest: number; each: number }[] = [
  { id: 's', short: 'S', name: 'Small', fewest: 3, each: 200 },
  { id: 'm', short: 'M', name: 'Medium', fewest: 2, each: 300 },
  { id: 'l', short: 'L', name: 'Large', fewest: 1, each: 520 },
  { id: 'xl', short: 'XL', name: 'Extra large', fewest: 1, each: 900 },
];

/** At least `fewest` columns, then one more for every `each` px. */
export function gridColumns(width: number, size: TileSize = 's'): number {
  const { fewest, each } = TILE_SIZES.find((t) => t.id === size)!;
  return Math.max(fewest, Math.floor(width / each));
}
