import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

const pad = (n: number) => String(n).padStart(2, '0');

/** The latitude in every photo made here, 1° 2' 3", as its EXIF holds it. */
export const PHOTO_LATITUDE = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 1]);
export const PHOTO_MAKE = 'Acme Trail';

/** An APP1 segment holding Exif's Make, DateTimeOriginal ("YYYY:MM:DD HH:MM:SS") and GPSLatitude, big-endian. */
function exifSegment(dateTimeOriginal: string): Buffer {
  const tiff = Buffer.alloc(154);
  tiff.write('MM', 0, 'latin1');
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  const directory = (at: number, ...entries: [tag: number, type: number, count: number, value: number][]) => {
    tiff.writeUInt16BE(entries.length, at);
    entries.forEach(([tag, type, count, value], i) => {
      const e = at + 2 + i * 12;
      tiff.writeUInt16BE(tag, e);
      tiff.writeUInt16BE(type, e + 2);
      tiff.writeUInt32BE(count, e + 4);
      tiff.writeUInt32BE(value, e + 8);
    });
  };
  // Make, and the pointers to the Exif and GPS directories.
  directory(8, [0x010f, 2, PHOTO_MAKE.length + 1, 86], [0x8769, 4, 1, 50], [0x8825, 4, 1, 68]);
  directory(50, [0x9003, 2, 20, 98]);
  directory(68, [0x0002, 5, 3, 118]);
  tiff.write(PHOTO_MAKE, 86, 'latin1');
  tiff.write(dateTimeOriginal, 98, 'latin1');
  PHOTO_LATITUDE.copy(tiff, 118);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** Puts the APP1 segment right after JFIF's APP0, where cameras put it. */
function withExif(jpeg: Buffer, dateTimeOriginal: string): Buffer {
  const at = jpeg[2] === 0xff && jpeg[3] === 0xe0 ? 4 + jpeg.readUInt16BE(4) : 2;
  return Buffer.concat([jpeg.subarray(0, at), exifSegment(dateTimeOriginal), jpeg.subarray(at)]);
}

export type Folder = { dir: string; name: string; count: number; date: Date };

/**
 * Two small videos made with ffmpeg. VID_0001.MP4 is VP9, which Chromium
 * decodes, with a zero location tag and a creation time. VID_0002.MP4 is
 * MPEG-4 Part 2, which no browser decodes, with no time. (Playwright's
 * Chromium on Windows decodes H.264, so H.264 wouldn't reach the placeholder.)
 */
export const VIDEOS = ['VID_0001.MP4', 'VID_0002.MP4'];
export const VIDEO_LOCATION = '+00.0000+000.0000/';

export function addVideos(folder: Folder): void {
  for (const name of VIDEOS) copyFileSync(join(import.meta.dirname, '..', 'fixtures', name), join(folder.dir, name));
}

/**
 * A card folder named the way field volunteers name them, "<site>_MM.DD.YY_<count>.images",
 * of small distinct JPEGs drawn in Chromium, each with a DateTimeOriginal on the day before.
 */
export async function makeFolder(page: Page, site: string, count: number, daysAgo: number): Promise<Folder> {
  const date = new Date(Date.now() - daysAgo * 86_400_000);
  const name = `${site}_${pad(date.getMonth() + 1)}.${pad(date.getDate())}.${String(date.getFullYear()).slice(2)}_${count}.images`;
  const dir = join(mkdtempSync(join(tmpdir(), 'sparcd-e2e-')), name);
  mkdirSync(dir);

  const jpegs: string[] = await page.evaluate(async (n) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const canvas = new OffscreenCanvas(800, 600);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = `hsl(${(i * 360) / n} 45% 40%)`;
      ctx.fillRect(0, 0, 800, 600);
      for (let k = 0; k < 40; k++) {
        ctx.fillStyle = `hsl(${Math.random() * 360} 50% ${30 + Math.random() * 40}%)`;
        ctx.fillRect(Math.random() * 800, Math.random() * 600, 20 + Math.random() * 120, 20 + Math.random() * 120);
      }
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 96px sans-serif';
      ctx.fillText(`IMG ${i + 1}`, 60, 320);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer());
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      out.push(btoa(s));
    }
    return out;
  }, count);

  const shot = new Date(date.getTime() - 86_400_000);
  jpegs.forEach((b64, i) => {
    const t = new Date(shot.getFullYear(), shot.getMonth(), shot.getDate(), 6, i * 3, 0);
    const stamp = `${t.getFullYear()}:${pad(t.getMonth() + 1)}:${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:00`;
    writeFileSync(join(dir, `IMG_${String(i + 1).padStart(4, '0')}.JPG`), withExif(Buffer.from(b64, 'base64'), stamp));
  });
  return { dir, name, count, date };
}

/**
 * A copy of the playable VID_0001.MP4 whose creation time is `minute`:`second` past 06:00 on the folder's
 * photo day, as the camera's wall clock: between photos, since makeFolder's photo i is taken at 06:00 + 3i min.
 */
export function addVideoAt(folder: Folder, name: string, minute: number, second = 0): void {
  const bytes = readFileSync(join(import.meta.dirname, '..', 'fixtures', VIDEOS[0]));
  const shot = new Date(folder.date.getTime() - 86_400_000);
  const wall = Date.UTC(shot.getFullYear(), shot.getMonth(), shot.getDate(), 6, minute, second);
  const mvhd = bytes.indexOf('mvhd');
  bytes.writeUInt32BE((wall - Date.UTC(1904, 0, 1)) / 1000, mvhd + 8);
  writeFileSync(join(folder.dir, name), bytes);
}
