// What an old file keeps when it's shown or saved: the picture, which way up it goes, and nothing its camera or old
// SPARC'd wrote in it.

import { describe, expect, it } from 'vitest';
import { withoutCameraData } from '../src/old/strip';
import { exifThumbnail, exifTiff } from '../src/old/thumbs';

const text = (s: string) => [...new TextEncoder().encode(s)];
const segment = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];

/** An EXIF segment with these two-byte values in its first directory, and `rest` after them. */
function exif(tags: [tag: number, value: number][], rest: number[], little: boolean): number[] {
  const n = (value: number, bytes: number) => {
    const big = Array.from({ length: bytes }, (_, i) => (value >> (8 * (bytes - 1 - i))) & 0xff);
    return little ? big.reverse() : big;
  };
  const entries = tags.flatMap(([tag, value]) => [...n(tag, 2), ...n(3, 2), ...n(1, 4), ...n(value, 2), 0, 0]);
  return segment(0xe1, [...text('Exif\0\0'), ...text(little ? 'II' : 'MM'), ...n(42, 2), ...n(8, 4), ...n(tags.length, 2), ...entries, 0, 0, 0, 0, ...rest]);
}
const photo = (app1: number[]) =>
  Uint8Array.from([0xff, 0xd8, ...app1, ...segment(0xdb, text('tables')), ...segment(0xda, []), ...text('the image'), 0xff, 0xd9]).buffer;
const read = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

describe("an old SPARC'd file", () => {
  it.each([true, false])('keeps its picture and loses its camera data (little-endian: %s)', (little) => {
    const out = read(withoutCameraData(photo(exif([[0x0100, 800], [0x0112, 1]], text('GPS 31.5 -110.5'), little))));
    expect(out).toContain('the image');
    expect(out).not.toMatch(/Exif|GPS/);
  });

  it.each([true, false])('still goes the right way up (little-endian: %s)', (little) => {
    const out = withoutCameraData(photo(exif([[0x0100, 800], [0x0112, 6]], text('GPS 31.5 -110.5'), little)));
    expect(read(out)).toContain('the image');
    expect(read(out)).not.toContain('GPS');
    // Orientation 6 and nothing else.
    expect([...exifTiff(out)!]).toEqual([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  });

  it("isn't handed out when its camera data can't be found", () => {
    expect(() => withoutCameraData(Uint8Array.from(text('GPS 31.5 -110.5')).buffer)).toThrow();
    expect(() => withoutCameraData(photo(text('GPS 31.5 -110.5')))).toThrow();
  });
});

it("a camera's embedded thumbnail loses its camera data too", () => {
  const small = new Uint8Array(photo(segment(0xe1, text('Exif\0\0GPS 31.5 -110.5'))));
  // IFD0 is empty and leads to IFD1, whose two entries say where the thumbnail is and how long.
  const n4 = (v: number) => [0, 0, v >> 8, v & 0xff];
  const tiff = [...text('MM'), 0, 42, ...n4(8), 0, 0, ...n4(14), 0, 2, 0x02, 0x01, 0, 4, ...n4(1), ...n4(44), 0x02, 0x02, 0, 4, ...n4(1), ...n4(small.length), ...n4(0), ...small];
  const thumb = exifThumbnail(new Uint8Array(photo(segment(0xe1, [...text('Exif\0\0'), ...tiff]))))!;
  expect(read(thumb)).toContain('the image');
  expect(read(thumb)).not.toMatch(/Exif|GPS/);
});
