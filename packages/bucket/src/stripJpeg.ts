const startsWith = (payload: Uint8Array, tag: string) =>
  payload.length >= tag.length && String.fromCharCode(...payload.subarray(0, tag.length)) === tag;

/** Segments a decoder needs: tables and frame headers, JFIF, the color profile, Adobe's color transform. */
function keep(marker: number, payload: Uint8Array): boolean {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0) return startsWith(payload, 'JFIF\0');
  if (marker === 0xe2) return startsWith(payload, 'ICC_PROFILE\0');
  if (marker === 0xee) return startsWith(payload, 'Adobe');
  return false;
}

// A per-photo failure the Uploader already knows how to skip.
const unreadable = (message: string) => Object.assign(new Error(message), { name: 'EncodingError' });

const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];

type Segment = { marker: number; bytes: Uint8Array; payload: Uint8Array };

/**
 * A photo's segments from the first to its end marker, an SOS with the image data after it. A progressive photo's later
 * scans and tables are walked the same way as the first.
 */
function segments(input: ArrayBuffer): Segment[] {
  const b = new Uint8Array(input);
  if (b[0] !== 0xff || b[1] !== 0xd8) throw unreadable('not a JPEG');
  const found: Segment[] = [];
  let i = 2;
  for (;;) {
    if (i + 2 > b.length || b[i] !== 0xff) throw unreadable('JPEG ends before its end marker');
    const marker = b[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd9) return found;
    if (i + 4 > b.length) throw unreadable('JPEG ends inside a segment');
    let end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    if (end > b.length) throw unreadable('JPEG segment runs past the end');
    if (marker === 0xda) {
      // Entropy-coded data runs to the next marker: 0xFF is followed by a
      // stuffed 0x00 or a restart marker inside it, by anything else after it.
      while (end < b.length && !(b[end] === 0xff && b[end + 1] !== 0x00 && (b[end + 1] < 0xd0 || b[end + 1] > 0xd7))) {
        end += 1;
      }
    }
    found.push({ marker, bytes: b.subarray(i, end), payload: b.subarray(i + 4, end) });
    i = end;
  }
}

/** A JPEG of these segments. */
function jpegOf(parts: Segment[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.bytes.length, SOI.length + EOI.length));
  out.set(SOI);
  let at = SOI.length;
  for (const p of parts) {
    out.set(p.bytes, at);
    at += p.bytes.length;
  }
  out.set(EOI, at);
  return out;
}

/**
 * The photo without camera data: no EXIF (time, GPS, camera serial, maker
 * notes), XMP, IPTC, comments, or bytes after the image. The time the tables
 * need is read before this. Image data is copied unchanged.
 */
export const stripJpeg = (input: ArrayBuffer): Uint8Array<ArrayBuffer> => jpegOf(segments(input).filter((s) => keep(s.marker, s.payload)));

/**
 * What `stripJpeg` takes out of a photo, but where it was taken: a JPEG with no picture, which ExifTool reads. EXIF is
 * copied byte for byte, since maker notes hold offsets into it, with its GPS and thumbnail zeroed in place. EXIF whose
 * GPS can't be looked for, and any other segment that names a position, is left out.
 */
export const jpegCameraData = (input: ArrayBuffer): Uint8Array<ArrayBuffer> =>
  jpegOf(
    segments(input)
      .filter((s) => !keep(s.marker, s.payload))
      .flatMap((s) => {
        if (!startsWith(s.payload, 'Exif\0\0')) return namesPosition(s.payload) ? [] : [s];
        const bytes = s.bytes.slice();
        try {
          erasePosition(bytes.subarray(10));
        } catch {
          return [];
        }
        return [{ ...s, bytes }];
      }),
  );

/**
 * Whether text in these bytes says where: a GPS or location field, or coordinates such as +31.1234-110.1234. NULs are
 * skipped, so UTF-16 reads too. A picture with EXIF of its own, and XMP split over segments, count as saying so: this
 * can't look in them.
 */
export const namesPosition = (b: Uint8Array): boolean =>
  /GPS|\xa9xyz|loci|[Ll]ocation|[Ll]atitude|[Ll]ongitude|[+-]\d{1,3}\.\d{3}|Exif(II|MM)|xmp\/extension/.test(
    new TextDecoder('latin1').decode(b).replaceAll('\0', ''),
  );

const POINTERS = new Set([0x8769, 0xa005, 0x014a]);
/** Bytes per value of each TIFF type, 1 to 12. */
const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
/** Text that isn't of the ASCII type: UserComment, and Windows' title, comment, author, keywords and subject. */
const TEXTS = new Set([0x9286, 0x9c9b, 0x9c9c, 0x9c9d, 0x9c9e, 0x9c9f]);

/**
 * Zeroes a TIFF's GPS directories with their values, text that says where, and its thumbnail, which can hold EXIF of its
 * own. Throws for one it can't read. All is found before any is zeroed, since one can lie over another.
 */
function erasePosition(tiff: Uint8Array): void {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = view.getUint16(0) === 0x4949;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  if ((!little && u16(0) !== 0x4d4d) || u16(2) !== 42) throw unreadable('not a TIFF');
  const entries = (ifd: number) =>
    Array.from({ length: u16(ifd) }, (_, i) => {
      const e = ifd + 2 + i * 12;
      const [tag, type, count] = [u16(e), u16(e + 2), u32(e + 4)];
      const length = count * (SIZES[type] ?? 0);
      return { tag, type, count, length, value: u32(e + 8), at: length > 4 ? u32(e + 8) : e + 8 };
    });
  const seen = new Set<number>();
  const erase: [from: number, length: number][] = [];
  const walk = (ifd: number) => {
    // Some cameras leave a stray pointer after their last directory: past the end, it leads nowhere.
    if (!ifd || ifd + 2 > tiff.length || seen.has(ifd)) return;
    seen.add(ifd);
    const here = entries(ifd);
    for (const e of here) {
      if (e.tag === 0x8825) {
        const gps = entries(e.value);
        erase.push([e.value, 2 + gps.length * 12], ...gps.filter((g) => g.length > 4).map((g): [number, number] => [g.at, g.length]));
      } else if (POINTERS.has(e.tag)) for (let i = 0; i < e.count; i++) walk(u32(e.at + i * 4));
      else if ((e.type === 2 || TEXTS.has(e.tag)) && namesPosition(tiff.subarray(e.at, e.at + e.length))) erase.push([e.at, e.length]);
    }
    const thumbnail = here.find((e) => e.tag === 0x0201);
    const length = here.find((e) => e.tag === 0x0202);
    if (thumbnail && length) erase.push([thumbnail.value, length.value]);
    const next = ifd + 2 + here.length * 12;
    if (next + 4 <= tiff.length) walk(u32(next));
  };
  walk(u32(4));
  if (erase.some(([from, length]) => from + length > tiff.length)) throw unreadable('EXIF value lies outside its segment');
  for (const [from, length] of erase) tiff.fill(0, from, from + length);
}
