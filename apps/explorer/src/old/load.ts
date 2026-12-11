// Reading the picked collections. Each upload is turned into Next rows once
// and kept on this device with its files' ETags, so the next visit shows it
// at once and only lists its folder to see whether anything changed.

import { limited, sha256Hex, type Lab, type PackageRows, type Species } from '@sparcd/bucket';
import type { LoadedPerson } from '@/data/people';
import { dropUpload, keepUpload, type KeptUpload } from './cache';
import type { OldData } from './combine';
import { convertUpload, labSites, siteFinder, speciesMatcher } from './convert';
import { isOutOfReach, isRefusal, type OldServer, type Read } from './server';

/** Uploads, or collections, read at once; an upload read in full asks for its four files together. */
const IN_FLIGHT = 16;
/** Kept uploads checked at once: a check is one listing, so as many requests are in flight as for full reads. */
const CHECKS_IN_FLIGHT = IN_FLIGHT * 4;

const BUCKET = /^sparcd-([0-9a-f-]{36})$/;

/** UploadMeta.json marks an upload as finished; one without it never showed in the old apps. */
const FILES = ['UploadMeta.json', 'deployments.csv', 'media.csv', 'observations.csv'];

/** Uploads are kept with every photo and cut to the dates when shown. */
const ALL_DATES = { from: '0000-01-01', to: '9999-12-31' };

export type Collection = { uuid: string; bucket: string; name: string };

/**
 * The collections this login can read, by name. A bucket it can't read is
 * counted in `skipped`; `unreached` of those may still be readable, as the
 * server didn't answer or failed.
 */
export async function listCollections(server: OldServer): Promise<{ collections: Collection[]; skipped: number; unreached: number }> {
  const buckets = (await server.listBuckets()).filter((b) => BUCKET.test(b));
  let skipped = 0;
  let unreached = 0;
  const found = await limited(buckets, IN_FLIGHT, async (bucket) => {
    const uuid = BUCKET.exec(bucket)![1];
    try {
      const text = await server.getText(bucket, `Collections/${uuid}/collection.json`);
      if (text === null) throw new Error('no collection.json');
      const meta = JSON.parse(text) as { nameProperty?: string; name?: string };
      return { uuid, bucket, name: (meta.nameProperty || meta.name || uuid).trim() };
    } catch (err) {
      skipped++;
      if (isOutOfReach(err)) unreached++;
      return null;
    }
  });
  const collections = found.filter((c) => c !== null).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.bucket.localeCompare(b.bucket));
  return { collections, skipped, unreached };
}

/** An upload's key on this device: the server, the collection's bucket and the upload's prefix. */
export const uploadId = (endpoint: string, bucket: string, prefix: string) => `${endpoint}|${bucket}|${prefix}`;

/** The kept uploads of these collections on this server, by ID. */
export function keptOf(kept: KeptUpload[], endpoint: string, picked: Collection[]): Map<string, KeptUpload> {
  const starts = picked.map((c) => uploadId(endpoint, c.bucket, ''));
  return new Map(kept.filter((u) => starts.some((s) => u.id.startsWith(s))).map((u) => [u.id, u]));
}

export type LoadSettings = { lab: Lab; species: Species[]; sitesCsv: string | null };

export type Converter = {
  /** What the rows depend on besides the files; a kept upload made on another basis is read again. */
  basis: string;
  convert(id: string, prefix: string, etags: (string | null)[], texts: string[]): KeptUpload;
};

export async function converter(settings: LoadSettings): Promise<Converter> {
  const { lab, species, sitesCsv } = settings;
  const basis = await sha256Hex(new TextEncoder().encode(JSON.stringify([sitesCsv, species, lab.sitePositionDecimals ?? null, lab.timeZone])));
  const findSite = siteFinder(labSites(sitesCsv));
  return {
    basis,
    convert: (id, prefix, etags, [meta, deployments, media, observations]) => {
      const named = speciesMatcher(species);
      const timeZone = (JSON.parse(meta) as { captureTimeZone?: string }).captureTimeZone || lab.timeZone;
      const rows: PackageRows = { deployments: [], media: [], observations: [] };
      const ctx = { findSite, species: named, decimals: lab.sitePositionDecimals, timeZone, ...ALL_DATES };
      const { unknown, untimed } = convertUpload(prefix, { deployments, media, observations }, ctx, rows);
      let first: string | null = null;
      let last: string | null = null;
      for (const m of rows.media) {
        const date = m.timestamp.slice(0, 10);
        if (first === null || date < first) first = date;
        if (last === null || date > last) last = date;
      }
      return { id, basis, etags, first, last, rows, species: named.extra(), unknown, untimed };
    },
  };
}

/**
 * One upload: `kept` when one listing of its folder shows none of its files
 * changed, else read in full and converted again. Null when it has no
 * UploadMeta.json.
 */
export async function readUpload(
  server: OldServer,
  conv: Converter,
  bucket: string,
  prefix: string,
  kept: KeptUpload | undefined,
  signal?: AbortSignal,
): Promise<KeptUpload | null> {
  if (kept?.basis === conv.basis) {
    const listed = await server.listFiles(bucket, prefix, signal);
    if (!listed.has(FILES[0])) return null;
    if (FILES.every((f, i) => (listed.get(f) ?? null) === kept.etags[i])) return kept;
  }
  // Only rows are kept, so a file that didn't change, beside one that did, is read whole again.
  const files = (await Promise.all(FILES.map((f) => server.read(bucket, prefix + f, null, signal)))) as Exclude<Read, 'same'>[];
  if (files[0] === null) return null;
  return conv.convert(
    uploadId(server.endpoint, bucket, prefix),
    prefix,
    files.map((f) => f?.etag ?? null),
    files.map((f) => f?.text ?? ''),
  );
}

const outside = (u: KeptUpload, from: string, to: string) => u.first === null || u.last! < from || u.first > to;

/** An upload's photos between the dates, with their tags and deployments. */
function cut(u: KeptUpload, from: string, to: string): PackageRows {
  if (outside(u, from, to)) return { deployments: [], media: [], observations: [] };
  if (u.first! >= from && u.last! <= to) return u.rows;
  const media = u.rows.media.filter((m) => {
    const date = m.timestamp.slice(0, 10);
    return date >= from && date <= to;
  });
  const ids = new Set(media.map((m) => m.mediaID));
  const spans = new Map<string, [string, string]>();
  for (const { deploymentID, timestamp } of media) {
    const span = spans.get(deploymentID);
    if (!span) spans.set(deploymentID, [timestamp, timestamp]);
    else if (timestamp < span[0]) span[0] = timestamp;
    else if (timestamp > span[1]) span[1] = timestamp;
  }
  return {
    deployments: u.rows.deployments
      .filter((d) => spans.has(d.deploymentID))
      .map((d) => ({ ...d, deploymentStart: spans.get(d.deploymentID)![0], deploymentEnd: spans.get(d.deploymentID)![1] })),
    media,
    observations: u.rows.observations.filter((o) => ids.has(o.mediaID)),
  };
}

/** The picked collections as packages from their uploads, cut to the dates. */
export function assemble(endpoint: string, picked: Collection[], uploads: KeptUpload[], from: string, to: string, failed = 0): OldData {
  const sorted = [...uploads].sort((a, b) => (a.id < b.id ? -1 : 1));
  const extra = new Map<string, Species>();
  const named = new Set<string>();
  const unknownSites = new Set<string>();
  let untimed = 0;
  const people: LoadedPerson[] = picked.map((c) => {
    const start = uploadId(endpoint, c.bucket, '');
    const rows: PackageRows = { deployments: [], media: [], observations: [] };
    for (const u of sorted) {
      if (!u.id.startsWith(start)) continue;
      untimed += u.untimed;
      for (const s of u.species) if (!extra.has(s.scientificName)) extra.set(s.scientificName, s);
      const part = cut(u, from, to);
      const unknown = new Set(u.unknown);
      for (const d of part.deployments) {
        rows.deployments.push(d);
        if (unknown.has(d.deploymentID)) unknownSites.add(d.locationID!.toUpperCase());
      }
      for (const m of part.media) rows.media.push(m);
      for (const o of part.observations) {
        rows.observations.push(o);
        named.add(o.scientificName!);
      }
    }
    return { code: `old-${c.uuid}`, name: c.name, bucket: c.bucket, rows, old: { storage: endpoint.replace(/\/+$/, '') } };
  });
  const species = [...extra.values()].filter((s) => named.has(s.scientificName));
  return { people, species, from, to, failed, unknownSites: unknownSites.size, untimed };
}

/** An upload as listed, or as this device kept it when its collection couldn't be listed. */
type Listed = { c: Collection; prefix: string; unlisted?: boolean };

/** `done` of `total` uploads read; `total` is null while the collections are still being listed. */
export type Progress = (done: number, total: number | null) => void;

export type LoadOptions = {
  /** Camera-local dates, inclusive. */
  from: string;
  to: string;
  /** What this device kept of these collections, by upload ID. */
  kept: Map<string, KeptUpload>;
  onProgress: Progress;
  signal?: AbortSignal;
};

/** What a check found: `data` again when something changed, else null; `unchecked` kept uploads it couldn't reach. */
export type Checked = { data: OldData | null; unchecked: number };

/**
 * The picked collections' uploads between the dates. A kept upload whose
 * photos all fell outside them is checked after the rest and not waited for:
 * `later` says whether one of those changed. `changed` is false when every
 * upload waited for is as kept; `unchecked` counts those shown as kept as the
 * server couldn't be reached. What changed is kept, and what's gone or
 * refused let go.
 */
export async function loadCollections(
  server: OldServer,
  picked: Collection[],
  conv: Converter,
  { from, to, kept, onProgress, signal }: LoadOptions,
): Promise<{ data: OldData; changed: boolean; unchecked: number; later: Promise<Checked> }> {
  let failed = 0;
  let changed = false;
  let unchecked = 0;
  onProgress(0, null);
  const listed = await limited(picked, IN_FLIGHT, async (c): Promise<Listed[]> => {
    try {
      return (await server.listFolders(c.bucket, `Collections/${c.uuid}/Uploads/`, signal)).map((prefix) => ({ c, prefix }));
    } catch (err) {
      failed++;
      // A collection the login may no longer read lets go of what this device has of it; one out of reach keeps it.
      if (isRefusal(err)) return [];
      const start = uploadId(server.endpoint, c.bucket, '');
      const had = [...kept.values()].filter((u) => u.id.startsWith(start));
      unchecked += had.length;
      return had.map((u) => ({ c, prefix: u.id.slice(start.length), unlisted: true }));
    }
  });
  const uploads = listed.flat();
  const idOf = ({ c, prefix }: Listed) => uploadId(server.endpoint, c.bucket, prefix);
  const check = async (upload: Listed): Promise<KeptUpload | null> => {
    const had = kept.get(idOf(upload));
    if (upload.unlisted) return had!;
    try {
      const got = await readUpload(server, conv, upload.c.bucket, upload.prefix, had, signal);
      if (got !== (had ?? null)) {
        changed = true;
        if (got) void keepUpload(got, server.session);
        else void dropUpload(had!.id, server.session);
      }
      return got;
    } catch (err) {
      // A kept upload out of reach stays as it was; one the login may no longer read is let go.
      if (had && !isRefusal(err)) {
        unchecked++;
        return had;
      }
      failed++;
      if (had) {
        changed = true;
        void dropUpload(had.id, server.session);
      }
      return null;
    }
  };
  // An upload with no readable time is never skipped: its photos' times may have been mended since.
  const skips = (upload: Listed) => {
    const had = kept.get(idOf(upload));
    return !upload.unlisted && had?.basis === conv.basis && had.first !== null && outside(had, from, to);
  };
  const now = uploads.filter((u) => !skips(u));
  const skipped = uploads.filter(skips);
  const hadSkipped = skipped.map((u) => kept.get(idOf(u))!);
  const checked = (u: Listed) => kept.get(idOf(u))?.basis === conv.basis;
  let done = 0;
  onProgress(0, now.length);
  const counted = async (upload: Listed) => {
    try {
      return await check(upload);
    } finally {
      onProgress(++done, now.length);
    }
  };
  const read = (
    await Promise.all([limited(now.filter(checked), CHECKS_IN_FLIGHT, counted), limited(now.filter((u) => !checked(u)), IN_FLIGHT, counted)])
  ).flat();
  const listedIds = new Set(uploads.map(idOf));
  for (const id of kept.keys()) {
    if (listedIds.has(id)) continue;
    changed = true;
    void dropUpload(id, server.session);
  }
  const shown = (others: (KeptUpload | null)[]) => assemble(server.endpoint, picked, [...read, ...others].filter((u) => u !== null), from, to, failed);
  const waited = unchecked;
  const later = limited(skipped, CHECKS_IN_FLIGHT, check).then(
    (again): Checked => ({ data: again.some((u, i) => u !== hadSkipped[i]) ? shown(again) : null, unchecked: unchecked - waited }),
  );
  return { data: shown(hadSkipped), changed, unchecked: waited, later };
}
