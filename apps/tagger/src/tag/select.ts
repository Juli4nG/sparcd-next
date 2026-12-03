import { burstEventId, instant, type Media } from '@sparcd/bucket';
import { addTag, NOTHING, tagState, type PhotoTag } from '../data/tags';

// Choosing several photos in the grid and tagging them in one step. A selection is places in the upload.

/** Photos no more than this apart are one burst, as in the old Tagger. */
export const BURST_GAP_MS = 60_000;

/** Each photo's burst, as the place of the burst's first photo. `photos` are in time order. */
export function burstStarts(photos: Media[]): number[] {
  const out: number[] = [];
  let before = NaN;
  photos.forEach((p, i) => {
    const at = instant(p.timestamp);
    out.push(i > 0 && at - before <= BURST_GAP_MS ? out[i - 1] : i);
    before = at;
  });
  return out;
}

/** The selection grown to whole bursts, among the photos shown. */
export function withBursts(selected: Set<number>, starts: number[], shown: number[]): Set<number> {
  const bursts = new Set([...selected].map((i) => starts[i]));
  return new Set(shown.filter((i) => bursts.has(starts[i])));
}

/** `base` plus every shown photo from `a` to `b`, whichever comes first. */
export function withRange(base: Set<number>, shown: number[], a: number, b: number): Set<number> {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const out = new Set(base);
  for (const i of shown) if (i >= lo && i <= hi) out.add(i);
  return out;
}

/** The eventID its rows share when the selection is exactly one whole burst of two or more photos. */
export function burstEvent(selected: Set<number>, photos: Media[], starts: number[]): string | undefined {
  const first = Math.min(...selected);
  let size = 0;
  while (starts[first + size] === starts[first]) size++;
  if (selected.size < 2 || selected.size !== size || starts[first] !== first) return undefined;
  for (const i of selected) if (starts[i] !== first) return undefined;
  return burstEventId(photos[first].deploymentID, photos[first].mediaID);
}

export type BatchCounts = { all: number; untagged: number; blank: number; tagged: number };

export function batchCounts(lists: (PhotoTag[] | undefined)[]): BatchCounts {
  const n = { all: lists.length, untagged: 0, blank: 0, tagged: 0 };
  for (const list of lists) {
    const state = tagState(list);
    n[state === 'nothing' ? 'blank' : state]++;
  }
  return n;
}

/**
 * One photo's tags after the step. A species joins the tags already there, whose counts stay, and
 * replaces Blank; Blank goes only on untagged photos. A species the photo already had joins the
 * event too, since every row of a burst tagged at once carries its eventID.
 */
export function batchTag(list: PhotoTag[], tag: PhotoTag, eventID: string | undefined): PhotoTag[] {
  const event = eventID ? { eventID } : {};
  if (tag.observationType === 'blank') return tagState(list) === 'untagged' ? [{ ...NOTHING, ...event }] : list;
  if (list.some((t) => t.key === tag.key)) return eventID ? list.map((t) => (t.key === tag.key ? { ...t, ...event } : t)) : list;
  return addTag(list, { ...tag, ...event });
}
