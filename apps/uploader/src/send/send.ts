import {
  S3Error,
  mergeDeployments,
  mergeMedia,
  readTable,
  savePackage,
  type Changes,
  type Lab,
  type PackageRows,
  type Session,
  type Site,
} from '@sparcd/bucket';
import type { ReadResult } from '../workers/photo.worker';
import { byteBudget } from './budget';
import { NOT_CLEANED } from './mp4';
import { deploymentRow, keysOf, mediaRow, planSend, toPhotos, type Photo } from './photos';
import { createPool, type Pool } from './pool';
import { openShards, type Shards } from './shards';
import { isVideo, mediaTypeOf, type CardFile } from './scan';
import { stillFrame } from './still';

export const CHECKPOINT_EVERY = 250;
/** The first rows go early, so the rest of the lab can start on a long upload within seconds. */
export const FIRST_CHECKPOINT = 25;
/** The gate's body limit. A bigger file is left out before it is read. */
export const MAX_FILE_BYTES = 256 * 2 ** 20;
/**
 * Bytes of files being read or uploaded at once. The gate holds each body in
 * memory and caps a person at 256 MiB; this leaves room for the CSV writes.
 */
export const IN_FLIGHT_BYTES = 192 * 2 ** 20;
/** Photos in flight: about three per endpoint, within what browser memory takes comfortably. */
const lanesFor = (endpoints: number) => Math.min(16, Math.max(6, endpoints * 3));

export type Progress =
  | { phase: 'reading'; done: number; total: number; startedAt: number }
  | { phase: 'sending' | 'waiting'; done: number; total: number; startedAt: number; sentBefore: number };

/** Files are named by their path inside the chosen folder. */
export type Outcome = {
  total: number;
  /** Photos whose row is in another upload, or was in this one before; `site` is its location name. They keep that upload. */
  alreadySaved: { deploymentID: string; site: string; names: string[] }[];
  /** Second copies of a photo on this card; the first copy is the one stored. */
  copies: string[];
  /** Files that couldn't be read, decoded, or stored. */
  leftOut: string[];
  /** Videos whose camera data couldn't all be found to remove, so they weren't uploaded. */
  notCleaned: string[];
  /** Files over MAX_FILE_BYTES, never read. */
  tooBig: string[];
  deploymentID: string;
  /** False when every photo on the card was already saved under another card. */
  cardHasPhotos: boolean;
  timings: Record<string, number>;
};

export class PhotoError extends Error {
  constructor(readonly path: string, cause: unknown) {
    super(`${path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** A problem with this one photo; the rest of the card can still go. NotFoundError stays fatal: it means the card is gone. */
const photoProblem = (err: unknown) =>
  (err instanceof S3Error && err.status === 413) ||
  (err instanceof Error && ['NotReadableError', 'EncodingError', 'InvalidStateError'].includes(err.name));

/** What the volunteer fills in while the photos go up. Photos are stored by fingerprint, so only the rows wait for this. */
export type Details = { site: Site; deploymentID: string; comments: string };

type Job = {
  session: Session;
  lab: Lab;
  details: Promise<Details>;
  card: CardFile[];
  /** Survives "Try again" so photos aren't read twice. */
  reads: Map<File, ReadResult>;
  onProgress: (p: Progress) => void;
  signal: AbortSignal;
};

/** Waits for `p`, or rejects once the upload is cancelled. */
const unlessAborted = <T>(p: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    p.then(resolve, reject);
  });

/** The path inside the chosen folder: "MISC/IMG_0011.JPG". */
const inFolder = (path: string) => path.slice(path.indexOf('/') + 1);

async function readAll(job: Job, pool: Pool, files: CardFile[], unread: CardFile[]): Promise<void> {
  const total = job.card.length;
  const startedAt = performance.now();
  const inFlight = byteBudget(IN_FLIGHT_BYTES, job.signal);
  let done = total - files.filter((c) => !job.reads.has(c.file)).length;
  job.onProgress({ phase: 'reading', done, total, startedAt });
  await Promise.all(
    files.map(async (c) => {
      if (job.reads.has(c.file)) return;
      // An empty file decodes as nothing at all; a 0-byte video would otherwise go up with a placeholder still.
      if (!c.file.size) {
        unread.push(c);
        job.onProgress({ phase: 'reading', done: ++done, total, startedAt });
        return;
      }
      try {
        job.reads.set(c.file, await inFlight(c.file.size, () => pool.read(c.file)));
      } catch (err) {
        if (!photoProblem(err)) throw new PhotoError(c.path, err);
        unread.push(c);
      }
      job.onProgress({ phase: 'reading', done: ++done, total, startedAt });
    }),
  );
}

export async function sendCard(job: Job): Promise<Outcome> {
  const { session } = job;
  let details: Details | undefined;
  void job.details.then((d) => (details = d));
  const pool = createPool();
  job.signal.addEventListener('abort', pool.close);
  const shards = await openShards(session);
  const t0 = performance.now();
  try {
    const unread: CardFile[] = [];
    const tooBig = job.card.filter((c) => c.file.size > MAX_FILE_BYTES);
    await readAll(job, pool, job.card.filter((c) => c.file.size <= MAX_FILE_BYTES), unread);
    const t1 = performance.now();
    const readable = job.card.filter((c) => job.reads.has(c.file));
    const photos = toPhotos(readable, readable.map((c) => job.reads.get(c.file)!), job.lab.timeZone);
    const leftOut = unread.map((c) => inFolder(c.path));
    const notCleaned: string[] = [];
    /** Which list a photo that didn't go up is in, so its copies join it. */
    const failed = new Map<string, string[]>();
    const [known, stored] = await Promise.all([
      readTable(session.bucket, 'media').then((rows) => new Map(rows.map((m) => [m.mediaID, m.deploymentID]))),
      session.bucket.listKeys('Media/').then((keys) => new Set(keys)),
    ]);
    const plan = planSend(photos, new Set(known.keys()), stored);
    const cameraModel = photos.find((p) => p.camera)?.camera;

    const total = job.card.length;
    const sentBefore = tooBig.length + unread.length + plan.skip.length + plan.rowOnly.length;
    let done = sentBefore;
    let startedAt = performance.now();
    job.onProgress({ phase: 'sending', done, total, startedAt, sentBefore });

    let saving: Promise<unknown> = Promise.resolve();
    let wrote = false;
    const save = (photos: Photo[]): Promise<PackageRows> => {
      const { site, deploymentID, comments } = details!;
      const rows = photos.map((p) => mediaRow(p, deploymentID));
      wrote ||= rows.length > 0;
      const changes: Changes = rows.length
        ? {
            // Another tab may have stored some of these photos since the plan; their rows stay, and only the rest shape the deployment.
            deployments: (d, media) => {
              const have = new Set(media.map((m) => m.mediaID));
              const added = rows.filter((r) => !have.has(r.mediaID));
              if (!added.length) return d;
              return mergeDeployments(d, [{ ...deploymentRow(site, deploymentID, added, cameraModel), deploymentComments: comments }], 'widen');
            },
            media: (m) => mergeMedia(m, rows),
          }
        : {};
      const saved = saving.then(() => {
        job.signal.throwIfAborted();
        return savePackage(session.bucket, changes, { personName: session.name, lab: job.lab });
      });
      saving = saved;
      return saved;
    };

    const pending: Photo[] = [...plan.rowOnly];
    const inFlight = byteBudget(IN_FLIGHT_BYTES, job.signal);
    const sendOne = async ({ photo, missing }: (typeof plan.send)[number]) => {
      try {
        await inFlight(photo.file.size, () => putPhoto(shards, photo, missing, pool));
        pending.push(photo);
      } catch (err) {
        const list = err instanceof Error && err.name === NOT_CLEANED ? notCleaned : photoProblem(err) ? leftOut : undefined;
        if (!list) throw new PhotoError(photo.path, err);
        list.push(inFolder(photo.path));
        failed.set(photo.mediaID, list);
      }
      job.onProgress({ phase: 'sending', done: ++done, total, startedAt, sentBefore });
      // Long uploads save rows as they go, once the details are in.
      if (details && pending.length >= (wrote ? CHECKPOINT_EVERY : FIRST_CHECKPOINT)) await save(pending.splice(0));
    };

    let next = 0;
    let failure: unknown;
    const lane = async () => {
      while (next < plan.send.length && !failure && !job.signal.aborted) {
        try {
          await sendOne(plan.send[next++]);
        } catch (err) {
          failure ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: lanesFor(shards.live()) }, lane));
    await saving;
    if (failure) throw failure;
    job.onProgress({ phase: 'waiting', done, total, startedAt, sentBefore });
    details = await unlessAborted(job.details, job.signal);
    const { deploymentID } = details;
    for (let i = 0; i < pending.length; i += CHECKPOINT_EVERY) await save(pending.slice(i, i + CHECKPOINT_EVERY));
    // The last save rewrites datapackage.json, repairing an earlier interrupted
    // write. A bucket with no photo rows at all has no package to describe yet.
    const saved = wrote || known.size ? await save([]) : null;
    const t2 = performance.now();
    const siteOf = new Map(saved?.deployments.map((d) => [d.deploymentID, d.locationName || d.locationID || d.deploymentID]));
    const landed = new Map(saved?.media.map((m) => [m.mediaID, m.deploymentID]));
    const sameID = new Map<string, Photo[]>();
    for (const p of photos) sameID.set(p.mediaID, [...(sameID.get(p.mediaID) ?? []), p]);
    const alreadySaved = new Map<string, string[]>();
    const copies: string[] = [];
    // A photo and its copies share one result: the first copy's.
    for (const [id, [first, ...rest]] of sameID) {
      const names = rest.map((p) => inFolder(p.path));
      const list = failed.get(id);
      if (list) {
        list.push(...names);
        continue;
      }
      copies.push(...names);
      const upload = landed.get(id)!;
      if (upload !== deploymentID || known.get(id) === deploymentID) alreadySaved.set(upload, [...(alreadySaved.get(upload) ?? []), inFolder(first.path)]);
    }
    return {
      total,
      alreadySaved: [...alreadySaved].map(([id, names]) => ({ deploymentID: id, site: siteOf.get(id) ?? id, names })),
      copies,
      leftOut,
      notCleaned,
      tooBig: tooBig.map((c) => inFolder(c.path)),
      deploymentID,
      // This folder's photos, not whatever else that upload already held.
      cardHasPhotos: photos.some((p) => landed.get(p.mediaID) === deploymentID),
      timings: { readMs: t1 - t0, sendMs: t2 - t1, totalMs: t2 - t0 },
    };
  } finally {
    pool.close();
  }
}

/**
 * Every file is made before any is stored, so a photo that can't be decoded
 * never has its original stored. The original goes up without its camera data.
 * A video's thumb and view are a still frame.
 */
async function putPhoto(shards: Shards, photo: Photo, missing: string[], pool: Pool) {
  const keys = keysOf(photo);
  const needsStill = isVideo(photo.file.name) && (missing.includes('thumb') || missing.includes('view'));
  const d = await pool.derive(photo.file, needsStill ? await stillFrame(photo.file) : undefined);
  await Promise.all([
    missing.includes('thumb') && shards.put(keys.thumb, d.thumb, d.thumbSha256, 'image/jpeg'),
    missing.includes('view') && shards.put(keys.view, d.view, d.viewSha256, 'image/jpeg'),
    missing.includes('original') && shards.put(keys.original, d.original, d.originalSha256, mediaTypeOf(photo.file.name)),
  ]);
}
