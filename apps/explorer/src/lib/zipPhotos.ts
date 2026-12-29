// Photos saved together as .zip files. Everything here runs over injected I/O,
// so tests drive it without a browser or a server.

import { formatTimestamp24, photoAt, type Model } from '@/data';
import { downloadName } from './download';

/** Files fetched at once: few, because storage answers 429 to a burst. */
const IN_FLIGHT = 4;
/** A .zip is saved once it holds this much and the next one begins, so a long list never fills the browser's memory. */
export const ZIP_BYTES = 500_000_000;
/** A .zip of this kind holds under 65,536 files, however small they are. */
const ZIP_FILES = 60_000;
/** This many errors in a row mean the connection or the sign-in is gone, not the files. */
export const GIVE_UP = 10;

/** `key` is the stored file's, `name` its name in the .zip, `time` when it was taken by the camera's clock. */
export type ZipItem = { key: string; name: string; time: string };

export type ZipIo = {
  /** Null for a file that isn't there; rejects when it can't be fetched. */
  read(key: string): Promise<Uint8Array | null>;
  save(name: string, zip: Blob): void;
};

/**
 * The files for a list of photos: "WHE19_2026-07-06_203903_IMG_0042.JPG". Names on the card start again
 * with every card, so the location and time come first, and two that are still the same are numbered.
 */
export function zipItems(model: Model, photos: number[], keyOf: (photo: number) => string): ZipItem[] {
  const used = new Set<string>();
  return photos.map((i) => {
    const photo = photoAt(model, i);
    const site = model.sites[photo.site];
    const time = formatTimestamp24(photo.timestamp);
    const parts = [site.noLocation ? '' : site.locationId, time.replace(' ', '_').replace(/:/g, ''), downloadName(photo)];
    // What Windows doesn't take in a file name.
    const full = parts.filter(Boolean).join('_').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-');
    const dot = full.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [full.slice(0, dot), full.slice(dot)] : [full, ''];
    let name = full;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`;
    used.add(name.toLowerCase());
    return { key: keyOf(i), name, time };
  });
}

/**
 * Fetches the files and saves them as `base.zip`, or `base-1.zip`, `base-2.zip` and on once they're too much for one.
 * Resolves with how many .zip files that made, and the photos it couldn't fetch; the rest are saved all the same.
 * Cancelled, it rejects and saves no more.
 */
export async function zipPhotos(
  items: ZipItem[],
  base: string,
  io: ZipIo,
  signal: AbortSignal,
  onDone: (done: number) => void,
  { bytes: zipBytes = ZIP_BYTES, files: zipFiles = ZIP_FILES } = {},
): Promise<{ zips: number; failed: ZipItem[] }> {
  const { Zip, ZipPassThrough } = await import('fflate');
  signal.throwIfAborted();
  const failed: ZipItem[] = [];
  let zips = 0;
  let open: { zip: InstanceType<typeof Zip>; parts: Blob[]; bytes: number; files: number } | null = null;
  const begin = () => {
    const parts: Blob[] = [];
    const zip = new Zip((err, chunk) => {
      if (err) throw err;
      // As blobs the browser may keep them on disk.
      parts.push(new Blob([chunk as Uint8Array<ArrayBuffer>]));
    });
    return { zip, parts, bytes: 0, files: 0 };
  };
  const finish = (last: boolean) => {
    if (!open) return;
    open.zip.end();
    zips++;
    io.save(last && zips === 1 ? `${base}.zip` : `${base}-${zips}.zip`, new Blob(open.parts, { type: 'application/zip' }));
    open = null;
  };

  const coming: Promise<Uint8Array | null | 'error'>[] = [];
  let next = 0;
  const fetchNext = () => {
    if (next < items.length) coming.push(io.read(items[next++].key).catch(() => 'error' as const));
  };
  for (let i = 0; i < IN_FLIGHT; i++) fetchNext();
  let errors = 0;
  for (const [i, item] of items.entries()) {
    const bytes = await coming.shift()!;
    signal.throwIfAborted();
    errors = bytes === 'error' ? errors + 1 : 0;
    if (!bytes || bytes === 'error') {
      failed.push(item);
      if (errors === GIVE_UP) {
        failed.push(...items.slice(i + 1));
        break;
      }
    } else {
      if (open && (open.bytes + bytes.length > zipBytes || open.files === zipFiles)) finish(false);
      open ??= begin();
      // Photos are compressed already.
      const file = new ZipPassThrough(item.name);
      const taken = new Date(item.time.replace(' ', 'T'));
      // The years a .zip can hold.
      if (taken.getFullYear() >= 1980 && taken.getFullYear() <= 2099) file.mtime = taken;
      open.zip.add(file);
      file.push(bytes, true);
      open.bytes += bytes.length;
      open.files++;
    }
    onDone(i + 1);
    fetchNext();
  }
  finish(true);
  return { zips, failed };
}
