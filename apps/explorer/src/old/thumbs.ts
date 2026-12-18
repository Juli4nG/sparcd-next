// Small pictures of old photos for the grid. The old storage keeps only the
// ~3 MB originals, but cameras embed a small JPEG in each photo's EXIF, in
// its first few kilobytes. Failing that, the original is made small once.

import { stripJpeg } from '@sparcd/bucket/clean';

/** Bytes read from the start of a photo for its embedded thumbnail. */
export const HEAD_BYTES = 65_536;
/** Width of a thumbnail made from an original. */
export const THUMB_PX = 320;

/**
 * The JPEG a camera embedded in a JPEG's EXIF (IFD1's JPEGInterchangeFormat
 * and its length), or null when there's none in `bytes`, which may be only
 * the start of the file.
 */
export function exifThumbnail(bytes: Uint8Array): Uint8Array | null {
  try {
    const tiff = exifTiff(bytes);
    return tiff && inTiff(tiff);
  } catch {
    // Cut off, or not EXIF as written: no thumbnail here.
    return null;
  }
}

/** The TIFF in a JPEG's EXIF segment, or null when it has none; a read past the bytes throws. */
export function exifTiff(bytes: Uint8Array): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0) !== 0xffd8) return null;
  for (let at = 2; ; ) {
    const marker = view.getUint16(at);
    // Metadata comes before the image data starts.
    if (marker >> 8 !== 0xff || marker === 0xffda) return null;
    const size = view.getUint16(at + 2);
    if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966 && view.getUint16(at + 8) === 0) return bytes.subarray(at + 10, at + 2 + size);
    at += 2 + size;
  }
}

/** Reads a TIFF's numbers in its own byte order; throws for one that isn't a TIFF. */
export function tiffReader(tiff: Uint8Array) {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const order = view.getUint16(0);
  const little = order === 0x4949;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  if ((!little && order !== 0x4d4d) || u16(2) !== 42) throw new Error('not a TIFF');
  return { u16, u32 };
}

/** The thumbnail in an APP1 segment's TIFF; a read past the segment throws. */
function inTiff(tiff: Uint8Array): Uint8Array | null {
  const { u16, u32 } = tiffReader(tiff);
  const ifd0 = u32(4);
  const ifd1 = u32(ifd0 + 2 + u16(ifd0) * 12);
  if (!ifd1) return null;
  let offset = 0;
  let length = 0;
  for (let i = 0, n = u16(ifd1); i < n; i++) {
    const entry = ifd1 + 2 + i * 12;
    const tag = u16(entry);
    if (tag === 0x0201) offset = u32(entry + 8);
    else if (tag === 0x0202) length = u32(entry + 8);
  }
  if (!offset || !length || offset + length > tiff.byteLength) return null;
  const thumb = tiff.subarray(offset, offset + length);
  // Some cameras write their data into it as well.
  return thumb[0] === 0xff && thumb[1] === 0xd8 ? stripJpeg(thumb.slice().buffer) : null;
}

export type ThumbSource = {
  /** The thumbnail this device kept. */
  kept(): Promise<Blob | undefined>;
  keep(thumb: Blob): void;
  /** The photo, or with `range` part of it. */
  fetch(signal: AbortSignal, range?: string): Promise<Response>;
  /** The photo made `THUMB_PX` wide. */
  shrink(original: Blob): Promise<Blob>;
  /** Whether a picture decodes. */
  decodes(picture: Blob): Promise<boolean>;
};

/**
 * An old photo's thumbnail: as kept, else the one its camera embedded when it
 * decodes, else the photo made small. Kept for next time.
 */
export async function oldThumbnail(source: ThumbSource, signal: AbortSignal): Promise<Blob> {
  const had = await source.kept();
  if (had) return had;
  signal.throwIfAborted();
  const head = await source.fetch(signal, `bytes=0-${HEAD_BYTES - 1}`);
  const embedded = exifThumbnail(new Uint8Array(await head.arrayBuffer()));
  const small = embedded && new Blob([embedded as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' });
  const thumb = small && (await source.decodes(small)) ? small : await source.shrink(await (await source.fetch(signal)).blob());
  source.keep(thumb);
  return thumb;
}

export async function decodes(picture: Blob): Promise<boolean> {
  try {
    (await createImageBitmap(picture)).close();
    return true;
  } catch {
    return false;
  }
}

/** A photo `THUMB_PX` wide, as a small JPEG; the decoded original is let go at once. */
export async function shrink(original: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(original, { resizeWidth: THUMB_PX, resizeQuality: 'medium' });
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

/** A picture as a `data:` URL, which needs no letting go. */
export const dataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
