// Old photos' grid pictures: the thumbnail a camera embeds in its EXIF,
// found in the first bytes of a JPEG built here, and the order of the ways
// a picture is had.

import { describe, expect, it, vi } from 'vitest';
import { HEAD_BYTES, exifThumbnail, oldThumbnail, type ThumbSource } from '../src/old/thumbs';

const THUMB = Uint8Array.of(0xff, 0xd8, 0xff, 0xda, 0, 2, 1, 2, 3, 4, 0xff, 0xd9);

/** A JPEG whose APP1 holds EXIF with IFD0 and, unless `ifd1` is false, an IFD1 pointing at `thumb`. */
function jpeg(thumb: Uint8Array, { little = true, ifd1 = true, jfif = false } = {}): Uint8Array {
  const tiff = new Uint8Array(44 + thumb.length);
  const v = new DataView(tiff.buffer);
  v.setUint16(0, little ? 0x4949 : 0x4d4d);
  v.setUint16(2, 42, little);
  v.setUint32(4, 8, little);
  // IFD0: no entries, then the offset of IFD1.
  v.setUint16(8, 0, little);
  v.setUint32(10, ifd1 ? 14 : 0, little);
  v.setUint16(14, 2, little);
  const entry = (at: number, tag: number, value: number) => {
    v.setUint16(at, tag, little);
    v.setUint16(at + 2, 4, little);
    v.setUint32(at + 4, 1, little);
    v.setUint32(at + 8, value, little);
  };
  entry(16, 0x0201, 44);
  entry(28, 0x0202, thumb.length);
  v.setUint32(40, 0, little);
  tiff.set(thumb, 44);
  const app1 = [0xff, 0xe1, (8 + tiff.length) >> 8, (8 + tiff.length) & 0xff, ...new TextEncoder().encode('Exif'), 0, 0, ...tiff];
  const app0 = jfif ? [0xff, 0xe0, 0, 7, ...new TextEncoder().encode('JFIF'), 0] : [];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...app1, 0xff, 0xda, 0, 2, 9, 9, 9, 0xff, 0xd9]);
}

describe("a camera's embedded thumbnail", () => {
  it('is found in a little- or big-endian EXIF, after other segments', () => {
    expect(exifThumbnail(jpeg(THUMB))).toEqual(THUMB);
    expect(exifThumbnail(jpeg(THUMB, { little: false }))).toEqual(THUMB);
    expect(exifThumbnail(jpeg(THUMB, { jfif: true }))).toEqual(THUMB);
  });

  it("isn't there without IFD1, past the bytes read, or in a file that isn't a JPEG", () => {
    expect(exifThumbnail(jpeg(THUMB, { ifd1: false }))).toBeNull();
    const whole = jpeg(THUMB);
    expect(exifThumbnail(whole.subarray(0, whole.indexOf(0xd9, 60) - 2))).toBeNull();
    expect(exifThumbnail(whole.subarray(0, 30))).toBeNull();
    expect(exifThumbnail(Uint8Array.of(0x89, 0x50, 0x4e, 0x47))).toBeNull();
    expect(exifThumbnail(jpeg(Uint8Array.of(1, 2, 3, 4)))).toBeNull();
  });

  it('is looked for inside its EXIF segment only', () => {
    // The thumbnail is inside the segment, but IFD1, which points at it, is past the segment's end.
    const tiff = new Uint8Array(52);
    const v = new DataView(tiff.buffer);
    v.setUint16(0, 0x4949);
    v.setUint16(2, 42, true);
    v.setUint32(4, 8, true);
    v.setUint16(8, 0, true);
    v.setUint32(10, 22, true);
    tiff.set(THUMB, 14);
    v.setUint16(22, 2, true);
    for (const [at, tag, value] of [[24, 0x0201, 14], [36, 0x0202, THUMB.length]]) {
      v.setUint16(at, tag, true);
      v.setUint16(at + 2, 4, true);
      v.setUint32(at + 4, 1, true);
      v.setUint32(at + 8, value, true);
    }
    const app1 = [0xff, 0xe1, 0, 8 + 22, ...new TextEncoder().encode('Exif'), 0, 0, ...tiff];
    expect(exifThumbnail(Uint8Array.from([0xff, 0xd8, ...app1, 0xff, 0xd9]))).toBeNull();
  });
});

describe("an old photo's grid picture", () => {
  function source(photo: Uint8Array, kept?: Blob, decodes = true) {
    const s = {
      kept: vi.fn(async () => kept),
      keep: vi.fn(),
      fetch: vi.fn(async (_signal: AbortSignal, range?: string) => new Response((range ? photo.slice(0, HEAD_BYTES) : photo) as Uint8Array<ArrayBuffer>)),
      shrink: vi.fn(async (_original: Blob) => new Blob(['small'])),
      decodes: vi.fn(async (_picture: Blob) => decodes),
    } satisfies ThumbSource;
    return s;
  }
  const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

  it('is the one this device kept, with no request', async () => {
    const s = source(jpeg(THUMB), new Blob(['kept']));
    expect(await (await oldThumbnail(s, new AbortController().signal)).text()).toBe('kept');
    expect(s.fetch).not.toHaveBeenCalled();
  });

  it("is the camera's own, from the photo's first bytes only, and kept", async () => {
    const s = source(jpeg(THUMB));
    const thumb = await oldThumbnail(s, new AbortController().signal);
    expect(await bytes(thumb)).toEqual(THUMB);
    expect(s.fetch).toHaveBeenCalledOnce();
    expect(s.fetch.mock.calls[0][1]).toBe(`bytes=0-${HEAD_BYTES - 1}`);
    expect(s.shrink).not.toHaveBeenCalled();
    expect(s.keep).toHaveBeenCalledWith(thumb);
  });

  it('is the photo made small when its camera embedded none, and kept', async () => {
    const photo = jpeg(THUMB, { ifd1: false });
    const s = source(photo);
    const thumb = await oldThumbnail(s, new AbortController().signal);
    expect(await thumb.text()).toBe('small');
    expect(s.fetch.mock.calls.map((c) => c[1])).toEqual([`bytes=0-${HEAD_BYTES - 1}`, undefined]);
    expect(await bytes(s.shrink.mock.calls[0][0])).toEqual(photo);
    expect(s.keep).toHaveBeenCalledWith(thumb);
  });

  it("is the photo made small when its camera's own doesn't decode, and only that is kept", async () => {
    const s = source(jpeg(THUMB), undefined, false);
    const thumb = await oldThumbnail(s, new AbortController().signal);
    expect(await bytes(s.decodes.mock.calls[0][0])).toEqual(THUMB);
    expect(await thumb.text()).toBe('small');
    expect(s.keep.mock.calls).toEqual([[thumb]]);
  });

  it('asks for nothing once its tile has gone', async () => {
    const s = source(jpeg(THUMB));
    const gone = new AbortController();
    gone.abort();
    await expect(oldThumbnail(s, gone.signal)).rejects.toThrow();
    expect(s.fetch).not.toHaveBeenCalled();
  });
});
