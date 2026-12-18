import { describe, expect, it } from 'vitest';
import { jpegCameraData, stripJpeg } from '../src/clean';

const seg = (marker: number, payload: string) => {
  const body = new TextEncoder().encode(payload);
  return [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
};
const SOS = [0xff, 0xda, 0x00, 0x02, 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];
const jpeg = new Uint8Array([
  0xff, 0xd8,
  ...seg(0xe0, 'JFIF\0x'),
  ...seg(0xe1, 'Exif\0\0GPS 31.1234 -110.5678 serial 42'),
  ...seg(0xe2, 'ICC_PROFILE\0p'),
  ...seg(0xe2, 'FPXR\0x'),
  ...seg(0xed, 'Photoshop 3.0\0iptc'),
  ...seg(0xfe, 'a comment'),
  ...seg(0xdb, 'tables'),
  ...seg(0xc0, 'frame'),
  ...SOS,
  0xff, 0xd9,
  ...new TextEncoder().encode('trailing camera data'),
]);
const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

describe('stripJpeg', () => {
  it('keeps what a decoder needs and drops camera data, comments and trailing bytes', () => {
    const out = text(stripJpeg(jpeg.slice().buffer));
    for (const kept of ['JFIF', 'ICC_PROFILE', 'tables', 'frame']) expect(out).toContain(kept);
    for (const gone of ['Exif', 'GPS', 'FPXR', 'Photoshop', 'comment', 'trailing']) expect(out).not.toContain(gone);
    expect(out.endsWith('\x56\xff\xd9')).toBe(true);
  });

  it('walks every scan of a progressive photo, dropping metadata between scans', () => {
    const between = new Uint8Array([
      0xff, 0xd8,
      ...seg(0xdb, 'tables'),
      ...SOS.slice(0, -1),
      ...seg(0xfe, 'mid comment ÿÙ fake end'),
      ...seg(0xc4, 'huffman'),
      ...SOS,
      0xff, 0xd9,
    ]);
    const out = text(stripJpeg(between.slice().buffer));
    expect(out).not.toContain('comment');
    expect(out).toContain('huffman');
    expect(out.split('ÿÚ')).toHaveLength(3);
    expect(out.endsWith('VÿÙ')).toBe(true);
  });

  it('refuses something that is not a whole JPEG', () => {
    expect(() => stripJpeg(new TextEncoder().encode('not a photo').buffer)).toThrow();
    expect(() => stripJpeg(jpeg.slice(0, 40).buffer)).toThrow();
  });
});

/** A TIFF of directories at the places given, each entry `[tag, type, count, value or offset]`, and bytes at others. */
function tiff(little: boolean, length: number, dirs: Record<number, { entries: [number, number, number, number][]; next?: number }>, data: Record<number, string>) {
  const b = new Uint8Array(length);
  const v = new DataView(b.buffer);
  b.set(new TextEncoder().encode(little ? 'II' : 'MM'));
  v.setUint16(2, 42, little);
  v.setUint32(4, 8, little);
  for (const [at, { entries, next = 0 }] of Object.entries(dirs)) {
    const ifd = Number(at);
    v.setUint16(ifd, entries.length, little);
    entries.forEach(([tag, type, count, value], i) => {
      const e = ifd + 2 + i * 12;
      v.setUint16(e, tag, little);
      v.setUint16(e + 2, type, little);
      v.setUint32(e + 4, count, little);
      v.setUint32(e + 8, value, little);
    });
    const end = ifd + 2 + entries.length * 12;
    if (end + 4 <= length) v.setUint32(end, next, little);
  }
  for (const [at, s] of Object.entries(data)) b.set(new TextEncoder().encode(s), Number(at));
  // Not TextDecoder's latin1, which is windows-1252 and changes bytes from 0x80 to 0x9f.
  return Array.from(b, (c) => String.fromCharCode(c)).join('');
}

describe('jpegCameraData', () => {
  const bytes = (payload: string) => Uint8Array.from(payload, (c) => c.charCodeAt(0));
  const app1 = (payload: string) => [0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...bytes(payload)];
  const photo = (...head: number[][]) => Uint8Array.from([0xff, 0xd8, ...head.flat(), ...seg(0xdb, 'tables'), ...SOS, 0xff, 0xd9]).buffer;
  const file = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');
  // The camera's make, its maker note in the Exif directory, a position, and a thumbnail with EXIF of its own.
  const exif = (little: boolean) =>
    `Exif\0\0${tiff(
      little,
      240,
      {
        8: { entries: [[0x010f, 2, 5, 120], [0x8769, 4, 1, 60], [0x8825, 4, 1, 80]], next: 170 },
        60: { entries: [[0x927c, 7, 20, 130]] },
        80: { entries: [[0x0002, 5, 1, 150]] },
        170: { entries: [[0x0201, 4, 1, 210], [0x0202, 4, 1, 12]] },
      },
      { 120: 'Boly', 130: 'temperature 21C, 93%', 150: 'LATITUDE', 210: 'A PICTURE...' },
    )}`;

  it.each([true, false])('keeps EXIF byte for byte, but its position and thumbnail are zeros (little-endian: %s)', (little) => {
    const card = exif(little);
    const out = jpegCameraData(photo(app1(card)));
    const blank = (s: string, from: number, length: number) => s.slice(0, 6 + from) + '\0'.repeat(length) + s.slice(6 + from + length);
    // The GPS directory with its value, and the thumbnail.
    const want = [[80, 14], [150, 8], [210, 12]].reduce((s, [from, length]) => blank(s, from, length), card);
    expect(file(out)).toBe(file(Uint8Array.from([0xff, 0xd8, ...app1(want), 0xff, 0xd9])));
    expect(want).toContain('temperature 21C, 93%');
  });

  it('keeps the other segments cleaning takes out, unless they name a position, and no picture', () => {
    const out = file(jpegCameraData(photo(seg(0xe0, 'JFIF\0x'), seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x exif:GPSLatitude="31,5N"/>'), seg(0xe5, 'sensor log'), seg(0xfe, 'a comment'))));
    expect(out).toBe(file(Uint8Array.from([0xff, 0xd8, ...seg(0xe5, 'sensor log'), ...seg(0xfe, 'a comment'), 0xff, 0xd9])));
  });

  it('leaves out a segment with coordinates, UTF-16 text that names a position, a picture with EXIF of its own, or extended XMP', () => {
    const wide = [...'exif:GPSLatitude'].join('\0');
    for (const said of ['at +31.1234-110.1234/', wide, 'JFXX\0\x10 Exif\0\0MM\0*', 'http://ns.adobe.com/xmp/extension/\0'])
      expect(jpegCameraData(photo(seg(0xe0, said))), said).toHaveLength(4);
  });

  it('zeroes text that says where, and GPS one directory of several leads to, though another lies over it', () => {
    const card = tiff(
      true,
      260,
      {
        8: { entries: [[0x010e, 2, 20, 200], [0x010f, 2, 5, 225], [0x014a, 4, 2, 70]] },
        80: { entries: [[0x8825, 4, 1, 120]] },
        100: { entries: [[0x8825, 4, 1, 140]] },
        // The first position's value covers the second directory's count.
        120: { entries: [[0x0002, 5, 2, 134]] },
        140: { entries: [[0x0004, 5, 1, 180]] },
      },
      { 180: 'LONGITUD', 200: 'at 31.1, -110.1234 W', 225: 'Boly' },
    );
    const b = Uint8Array.from(card, (c) => c.charCodeAt(0));
    new DataView(b.buffer).setUint32(70, 80, true);
    new DataView(b.buffer).setUint32(74, 100, true);
    const out = file(jpegCameraData(photo(app1(`Exif\0\0${file(b)}`))));
    expect(out).toContain('Boly');
    expect(out).not.toMatch(/LONGITUD|110/);
  });

  it('leaves out EXIF whose position it could not look for, and takes a stray pointer past the end for none', () => {
    const cut = `Exif\0\0${tiff(true, 60, { 8: { entries: [[0x8825, 4, 1, 900]] } }, {})}`;
    expect(jpegCameraData(photo(app1(cut)))).toHaveLength(4);
    expect(jpegCameraData(photo(seg(0xe1, 'Exif\0\0not a TIFF')))).toHaveLength(4);
    const stray = `Exif\0\0${tiff(true, 60, { 8: { entries: [[0x010f, 2, 5, 40]], next: 9_000_000 } }, { 40: 'Boly' })}`;
    expect(file(jpegCameraData(photo(app1(stray))))).toContain('Boly');
  });

  it('is four bytes for a photo that held nothing', () => {
    expect([...jpegCameraData(photo())]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  });
});
