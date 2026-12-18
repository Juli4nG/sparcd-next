import { stripJpeg, stripMp4 } from '@sparcd/bucket/clean';
import { exifTiff, tiffReader } from './thumbs';

/**
 * An old photo or video as it may be shown or saved. The old storage keeps files as it took them in, most with the site's
 * exact position inside; Next's lost theirs at upload. All that stays is which way up a photo goes. Throws when the rest
 * can't be taken out, so no file is shown with it.
 */
export function withoutCameraData(file: ArrayBuffer): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(file);
  if (b[0] !== 0xff || b[1] !== 0xd8) return stripMp4(file);
  const turn = orientation(b);
  const clean = stripJpeg(file);
  if (turn === 1) return clean;
  const out = new Uint8Array(clean.length + 36);
  out.set(clean.subarray(0, 2));
  out.set(exifWith(turn), 2);
  out.set(clean.subarray(2), 38);
  return out;
}

/** EXIF's Orientation, 1 to 8: 1, as the picture is, when there's none. */
function orientation(photo: Uint8Array): number {
  try {
    const { u16, u32 } = tiffReader(exifTiff(photo)!);
    const ifd0 = u32(4);
    for (let i = 0; i < u16(ifd0); i++) {
      const entry = ifd0 + 2 + i * 12;
      if (u16(entry) !== 0x0112) continue;
      const turn = u16(entry + 8);
      return turn >= 1 && turn <= 8 ? turn : 1;
    }
  } catch {
    // No EXIF, or not as written.
  }
  return 1;
}

/** An APP1 segment whose EXIF holds an Orientation and nothing else. */
const exifWith = (turn: number) =>
  Uint8Array.of(0xff, 0xe1, 0, 34, ...new TextEncoder().encode('Exif\0\0MM'), 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0);
