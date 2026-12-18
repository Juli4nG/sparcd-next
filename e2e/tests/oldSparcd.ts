import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { AwsClient } from 'aws4fetch';
import { localGateEnv } from '../../apps/gate/local/up.mjs';
import { buildUploadMeta, serializeDeployments, serializeMedia, serializeObservations, serializeUploadMeta } from '../../packages/camtrap/src/index';
import type { Folder } from './photos';

// An old SPARC'd collection in the local MinIO, which plays the old server.
// Its name, IDs and site are made up.

export const OLD = 'http://127.0.0.1:9000';
const UUID = 'e2e0d5ad-0000-4000-8000-0000000000e2';
const BUCKET = `sparcd-${UUID}`;
export const NAME = 'E2E Old Canyon';
const UPLOAD = `Collections/${UUID}/Uploads/2026.01.20.10.00.00_e2e/`;
export const SITE = 'owl-canyon';

export const env = localGateEnv();
const root = new AwsClient({ accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY, service: 's3', region: 'us-east-1' });

const pad = (n: number) => String(n).padStart(2, '0');
/** The camera time `makeFolder` writes for photo `i`, as the old apps wrote one: the wall clock and no zone. */
const shotTime = (f: Folder, i: number, hoursLater = 0) => {
  const shot = new Date(f.date.getTime() - 86_400_000);
  return `${shot.getFullYear()}-${pad(shot.getMonth() + 1)}-${pad(shot.getDate())}T${pad(6 + hoursLater)}:${pad(i * 3)}:00`;
};

async function put(key: string, body: string | Buffer) {
  const res = await root.fetch(`${OLD}/${BUCKET}/${key}`, { method: 'PUT', body });
  if (!res.ok) throw new Error(`seeding ${key}: ${res.status}`);
}

/**
 * One finished upload at the lab's Owl Canyon: the photo Ola also uploaded,
 * tagged here; a Bobcat two hours later; an untagged one; and one from two
 * years ago. A second upload has no UploadMeta.json, so the old apps never
 * showed it.
 */
export async function seedOldCollection(folder: Folder, oldPhotos: Folder) {
  const made = await root.fetch(`${OLD}/${BUCKET}`, { method: 'PUT' });
  if (!made.ok && made.status !== 409) throw new Error(`making ${BUCKET}: ${made.status}`);
  await put(`Collections/${UUID}/collection.json`, JSON.stringify({ nameProperty: NAME, organizationProperty: 'E2E' }));
  const photos: [string, string, Buffer][] = [
    ['IMG_0001.JPG', shotTime(folder, 0), readFileSync(join(folder.dir, 'IMG_0001.JPG'))],
    ['IMG_0101.JPG', shotTime(folder, 0, 2), readFileSync(join(oldPhotos.dir, 'IMG_0001.JPG'))],
    ['IMG_0102.JPG', shotTime(folder, 1, 2), readFileSync(join(oldPhotos.dir, 'IMG_0002.JPG'))],
    ['IMG_0900.JPG', '2024-06-01T06:00:00', readFileSync(join(oldPhotos.dir, 'IMG_0002.JPG'))],
  ];
  const deploymentId = `${UUID}:${SITE}`;
  await put(`${UPLOAD}deployments.csv`, serializeDeployments([{ deploymentId, locationId: SITE, locationName: 'Owl Canyon', latitude: 31.95, longitude: -110.7, elevation: 1200 }]));
  await put(
    `${UPLOAD}media.csv`,
    serializeMedia(photos.map(([file, timestamp]) => ({ mediaId: UPLOAD + file, deploymentId, mediaPath: UPLOAD + file, fileName: file, timestamp, mimeType: 'image/jpeg' }))),
  );
  const tag = (file: string, scientificName: string, common: string, count?: number) => ({
    observationId: `${file}:0`,
    mediaId: UPLOAD + file,
    deploymentId,
    timestamp: photos.find((p) => p[0] === file)![1],
    observationType: 'animal' as const,
    scientificName,
    count,
    tags: common && `[COMMONNAME:${common}]`,
  });
  await put(
    `${UPLOAD}observations.csv`,
    serializeObservations([tag('IMG_0001.JPG', 'Lynx rufus', 'Bobcat', 1), tag('IMG_0101.JPG', 'Lynx rufus', 'Bobcat', 2), tag('IMG_0102.JPG', '', ''), tag('IMG_0900.JPG', 'Lynx rufus', 'Bobcat', 1)]),
  );
  for (const [file, , bytes] of photos) await put(UPLOAD + file, bytes);
  await put(
    `${UPLOAD}UploadMeta.json`,
    serializeUploadMeta(buildUploadMeta({ uploadUser: 'e2e', date: new Date(), imageCount: 4, imagesWithSpecies: 3, bucket: BUCKET, uploadPath: UPLOAD.slice(0, -1), description: 'E2E' })),
  );
  const unfinished = `Collections/${UUID}/Uploads/2026.01.21.10.00.00_e2e/`;
  await put(`${unfinished}deployments.csv`, serializeDeployments([{ deploymentId, locationId: SITE, locationName: 'Owl Canyon', latitude: 31.95, longitude: -110.7, elevation: 0 }]));
  await put(`${unfinished}media.csv`, serializeMedia([{ mediaId: `${unfinished}x.jpg`, deploymentId, mediaPath: `${unfinished}x.jpg`, fileName: 'x.jpg', timestamp: shotTime(folder, 5), mimeType: 'image/jpeg' }]));
}

/** The lab names the local MinIO as its old SPARC'd server, for this page only. */
export async function offerOldData(p: Page) {
  await p.route('**/sparcd-next-settings/lab.json', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), oldSparcdStorage: OLD } });
  });
}

/** The files of a zip, as text. */
export const unzip = (zip: Buffer): Record<string, string> =>
  Object.fromEntries(Object.entries(unzipBytes(zip)).map(([name, bytes]) => [name, bytes.toString('utf8')]));

export function unzipBytes(zip: Buffer): Record<string, Buffer> {
  const files: Record<string, Buffer> = {};
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const [method, size, nameLength] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28)];
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    files[name] = method === 8 ? inflateRawSync(data) : data;
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}
