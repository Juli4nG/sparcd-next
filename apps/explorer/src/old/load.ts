// Reading the picked collections: their uploads, a few at once, each turned
// into Next rows as it arrives so only the photos in the dates are kept.

import { limited, type Lab, type PackageRows, type Species } from '@sparcd/bucket';
import type { LoadedPerson } from '@/data/people';
import type { OldData } from './combine';
import { convertUpload, labSites, mayHaveDates, siteFinder, speciesMatcher } from './convert';
import type { OldServer } from './server';

/** Requests in flight at once. */
const IN_FLIGHT = 6;

const BUCKET = /^sparcd-([0-9a-f-]{36})$/;

export type Collection = { uuid: string; bucket: string; name: string };

/** The collections this login can read, by name. A bucket it can't read is counted in `skipped`. */
export async function listCollections(server: OldServer): Promise<{ collections: Collection[]; skipped: number }> {
  const buckets = (await server.listBuckets()).filter((b) => BUCKET.test(b));
  let skipped = 0;
  const found = await limited(buckets, IN_FLIGHT, async (bucket) => {
    const uuid = BUCKET.exec(bucket)![1];
    try {
      const text = await server.getText(bucket, `Collections/${uuid}/collection.json`);
      if (text === null) throw new Error('no collection.json');
      const meta = JSON.parse(text) as { nameProperty?: string; name?: string };
      return { uuid, bucket, name: (meta.nameProperty || meta.name || uuid).trim() };
    } catch {
      skipped++;
      return null;
    }
  });
  const collections = found.filter((c) => c !== null).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.bucket.localeCompare(b.bucket));
  return { collections, skipped };
}

export type LoadSettings = { lab: Lab; species: Species[]; sitesCsv: string | null; from: string; to: string };

/** `done` of `total` uploads read; `total` is null while the collections are still being listed. */
export type Progress = (done: number, total: number | null) => void;

/** The picked collections' uploads between the dates, as one package per collection. */
export async function loadCollections(server: OldServer, picked: Collection[], settings: LoadSettings, onProgress: Progress): Promise<OldData> {
  const { lab, from, to } = settings;
  const findSite = siteFinder(labSites(settings.sitesCsv));
  const species = speciesMatcher(settings.species);
  let failed = 0;
  onProgress(0, null);
  const listed = await limited(picked, IN_FLIGHT, async (c) => {
    try {
      return (await server.listFolders(c.bucket, `Collections/${c.uuid}/Uploads/`)).map((prefix) => ({ c, prefix }));
    } catch {
      failed++;
      return [];
    }
  });
  const uploads = listed.flat();
  const rows = new Map<string, PackageRows>(picked.map((c) => [c.uuid, { deployments: [], media: [], observations: [] }]));
  let done = 0;
  onProgress(0, uploads.length);
  await limited(uploads, IN_FLIGHT, async ({ c, prefix }) => {
    try {
      // UploadMeta.json marks an upload as finished; one without it never showed in the old apps.
      const meta = await server.getText(c.bucket, `${prefix}UploadMeta.json`);
      if (meta === null) return;
      const deployments = (await server.getText(c.bucket, `${prefix}deployments.csv`)) ?? '';
      if (!mayHaveDates(deployments, from, to)) return;
      const [media, observations] = await Promise.all([
        server.getText(c.bucket, `${prefix}media.csv`),
        server.getText(c.bucket, `${prefix}observations.csv`),
      ]);
      const timeZone = (JSON.parse(meta) as { captureTimeZone?: string }).captureTimeZone || lab.timeZone;
      convertUpload(
        prefix,
        { deployments, media: media ?? '', observations: observations ?? '' },
        { findSite, species, decimals: lab.sitePositionDecimals, timeZone, from, to },
        rows.get(c.uuid)!,
      );
    } catch {
      failed++;
    } finally {
      onProgress(++done, uploads.length);
    }
  });
  const people: LoadedPerson[] = picked.map((c) => ({
    code: `old-${c.uuid}`,
    name: c.name,
    bucket: c.bucket,
    rows: rows.get(c.uuid)!,
    old: { storage: server.endpoint.replace(/\/+$/, '') },
  }));
  return { people, species: species.extra(), from, to, failed };
}
