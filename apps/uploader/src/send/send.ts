import {
  S3Error,
  isShared,
  mergeMedia,
  readRemovals,
  readTable,
  removedUploads,
  savePackage,
  uploadingCount,
  type Changes,
  type Deployment,
  type Lab,
  type Media,
  type PackageRows,
  type Session,
  type Site,
} from '@sparcd/bucket';
import type { ReadResult } from '../workers/photo.worker';
import { byteBudget } from './budget';
import { NOT_CLEANED } from '@sparcd/bucket/clean';
import { keysOf, mediaRow, planSend, toPhotos, uploadDeployments, type Photo, type PhotoKeys, type UploadSave } from './photos';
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
/**
 * Looks at storage for a photo whose PUT got no answer. Storage's own retries
 * (packages/bucket) cover a few seconds each time; these give a short outage
 * longer to pass.
 */
const CHECKS = 3;
const CHECK_PAUSE_MS = 500;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type Progress =
  | { phase: 'reading'; done: number; total: number; startedAt: number }
  | {
      phase: 'sending' | 'waiting';
      /** Files dealt with, uploaded or not. */
      done: number;
      /** Of those, the files that didn't upload. */
      failed: number;
      /** Of those, the files storage already had when this run began sending. */
      already: number;
      total: number;
      startedAt: number;
      /** Files dealt with before this run began sending; the pace leaves them out. */
      sentBefore: number;
    };

/**
 * Why a file didn't upload. `connection` and `unreadable` may go on another
 * try; the rest won't change by trying again.
 * - `connection`: storage didn't answer, even after the retries in shards.put.
 * - `unreadable`: the browser couldn't read the file from the folder.
 * - `damaged`: an empty file, or one that can't be opened as a photo or video.
 * - `notCleaned`: a video whose camera data couldn't all be found to remove.
 * - `tooBig`: over MAX_FILE_BYTES, never read.
 */
export type Reason = 'connection' | 'unreadable' | 'damaged' | 'notCleaned' | 'tooBig';

export const mayGoLater = (r: Reason) => r === 'connection' || r === 'unreadable';

export type Failure = { name: string; reason: Reason };

/** Files are named by their path inside the chosen folder. */
export type Outcome = {
  total: number;
  /**
   * Photos whose row is in another upload, or was in this one before; `site` is its location name, and `removed` is set when
   * an admin removed that upload, `shared` when it is a copy from a share link. They keep that upload.
   */
  alreadySaved: { deploymentID: string; site: string; names: string[]; removed?: boolean; shared?: boolean }[];
  /** Second copies of a photo on this card; the first copy is the one stored. */
  copies: string[];
  /** Files that didn't upload. A photo's copies share its reason. */
  failed: Failure[];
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

const BY_NAME = new Map<string, Reason>([
  [NOT_CLEANED, 'notCleaned'],
  ['NotReadableError', 'unreadable'],
  ['EncodingError', 'damaged'],
  ['InvalidStateError', 'damaged'],
]);

/** A problem with this one file; the rest of the card can still go. NotFoundError stays fatal: it means the card is gone. */
const reasonFor = (err: unknown): Reason | undefined =>
  err instanceof S3Error ? (err.status === 413 ? 'tooBig' : undefined) : err instanceof Error ? BY_NAME.get(err.name) : undefined;

/** What shards.put throws once its own retries are used up: fetch's TypeError, its own time limit, or the last status. */
const unanswered = (err: unknown) =>
  err instanceof TypeError ||
  (err instanceof Error && err.name === 'TimeoutError') ||
  (err instanceof S3Error && (err.status === 408 || err.status === 429 || err.status >= 500));

/** What the volunteer fills in while the photos go up. Photos are stored by fingerprint, so only the rows wait for this. */
export type Details = { site: Site; deploymentID: string; comments: string };

type Job = {
  session: Session;
  lab: Lab;
  details: Promise<Details>;
  card: CardFile[];
  /** Survives "Try again" so photos aren't read twice. */
  reads: Map<File, ReadResult>;
  /** The mediaIDs whose rows this folder's runs saved, so a run that starts again doesn't call them uploaded before. Survives "Try again". */
  mine: Set<string>;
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

/**
 * Takes away the row a run made when nothing came of it: its count is gone, and no photo, observation or file under
 * `tags/<id>/` has it. A package keeps at least one row, and anything that goes wrong leaves the row.
 */
async function dropIfEmpty(session: Session, saved: PackageRows, id: string, lab: Lab) {
  const row = saved.deployments.find((d) => d.deploymentID === id);
  const has = (rows: { deploymentID: string }[]) => rows.some((r) => r.deploymentID === id);
  if (!row || uploadingCount(row) !== undefined || saved.deployments.length < 2 || has(saved.media) || has(saved.observations)) return;
  try {
    if ((await session.bucket.listKeys(`tags/${id}/`)).length) return;
    // Without photos the row can't gain an observation or tags file meanwhile; another run can still give it photos or a count.
    const drop = (d: Deployment[], media: Media[]) =>
      d.length < 2 || has(media) ? d : d.filter((x) => x.deploymentID !== id || uploadingCount(x) !== undefined);
    await savePackage(session.bucket, { deployments: drop }, { personName: session.name, lab });
  } catch {
    // The package the last save wrote stands.
  }
}

async function readAll(job: Job, pool: Pool, files: CardFile[], fail: (c: CardFile, reason: Reason) => void): Promise<void> {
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
        fail(c, 'damaged');
        job.onProgress({ phase: 'reading', done: ++done, total, startedAt });
        return;
      }
      try {
        job.reads.set(c.file, await inFlight(c.file.size, () => pool.read(c.file)));
      } catch (err) {
        const reason = reasonFor(err);
        if (!reason) throw new PhotoError(c.path, err);
        fail(c, reason);
      }
      job.onProgress({ phase: 'reading', done: ++done, total, startedAt });
    }),
  );
}

export async function sendCard(job: Job): Promise<Outcome> {
  const { session } = job;
  let details: Details | undefined;
  void job.details.then((d) => (details = d));
  /** Until the run is at its last saves, details that come in save the upload's row at once. */
  let early = false;
  const shards = await openShards(session);
  const pool = createPool();
  job.signal.addEventListener('abort', pool.close);
  /** How often the internet has gone during this run. */
  let outages = 0;
  const lost = () => void outages++;
  window.addEventListener('offline', lost);
  const t0 = performance.now();
  try {
    const failed: Failure[] = [];
    const fail = (c: { path: string }, reason: Reason) => failed.push({ name: inFolder(c.path), reason });
    for (const c of job.card) if (c.file.size > MAX_FILE_BYTES) fail(c, 'tooBig');
    await readAll(job, pool, job.card.filter((c) => c.file.size <= MAX_FILE_BYTES), fail);
    const t1 = performance.now();
    const readable = job.card.filter((c) => job.reads.has(c.file));
    const photos = toPhotos(readable, readable.map((c) => job.reads.get(c.file)!), job.lab.timeZone);
    const [known, stored] = await Promise.all([
      readTable(session.bucket, 'media').then((rows) => new Map(rows.map((m) => [m.mediaID, m.deploymentID]))),
      session.bucket.listKeys('Media/').then((keys) => new Set(keys)),
    ]);
    const plan = planSend(photos, new Set(known.keys()), stored);
    const cameraModel = photos.find((p) => p.camera)?.camera;
    /** A photo and its copies on this card share one result: the first copy's. */
    const sameID = new Map<string, Photo[]>();
    for (const p of photos) sameID.set(p.mediaID, [...(sameID.get(p.mediaID) ?? []), p]);
    /** Why a photo didn't go up. */
    const failedIDs = new Map<string, Reason>();
    const failPhoto = (photo: Photo, reason: Reason) => {
      for (const p of sameID.get(photo.mediaID)!) fail(p, reason);
      failedIDs.set(photo.mediaID, reason);
    };

    const total = job.card.length;
    const toSend = new Set(plan.send.map((s) => s.photo.mediaID));
    // The copies of a photo still to send count once its own result is in.
    const already = photos.filter((p) => !toSend.has(p.mediaID)).length;
    const sentBefore = failed.length + already;
    let done = sentBefore;
    const settle = (photo: Photo) => (done += sameID.get(photo.mediaID)!.length);
    const startedAt = performance.now();
    const progress = (phase: 'sending' | 'waiting') => job.onProgress({ phase, done, failed: failed.length, already, total, startedAt, sentBefore });
    progress('sending');

    /** The photos and videos this run means to put in the upload: what the count in its row is made of. */
    const planned = [...plan.rowOnly, ...plan.send.map((s) => s.photo)];
    let saving: Promise<unknown> = Promise.resolve();
    /** A save of this run's went through, so the package describes at least one upload. */
    let opened = false;
    /** The run tried to save the upload's row before its photos, so its last save has a row to finish whatever came of it. */
    let attempted = false;
    /** The upload's row as the run's first save found it: what finishing never narrows, and, when null, a row this run made. */
    let before: Deployment | null | undefined;
    /** `end` on the run's last save. */
    const save = (photos: Photo[], end?: Pick<UploadSave, 'finished' | 'unread'>): Promise<PackageRows> => {
      const { site, deploymentID, comments } = details!;
      const rows = photos.map((p) => mediaRow(p, deploymentID));
      for (const r of rows) job.mine.add(r.mediaID);
      const upload = { site, deploymentID, comments, cameraModel, added: rows, planned: planned.map((p) => mediaRow(p, deploymentID)), finished: false, ...end };
      const changes: Changes = {
        // Another tab may have stored some of these photos since the plan; their rows stay, and only the rest count here.
        deployments: (d, media) => {
          if (before === undefined) before = d.find((x) => x.deploymentID === deploymentID) ?? null;
          return uploadDeployments(d, media, { ...upload, before });
        },
        media: rows.length ? (m) => mergeMedia(m, rows) : undefined,
      };
      const saved = saving.then(async () => {
        job.signal.throwIfAborted();
        const written = await savePackage(session.bucket, changes, { personName: session.name, lab: job.lab });
        opened = true;
        return written;
      });
      // The chain only keeps the saves in order; each caller gets its own save's result.
      saving = saved.catch(() => {});
      return saved;
    };

    /** Whether all of a photo's files are in storage; undefined when storage couldn't say, even after looking again. */
    const isStored = async (photo: Photo): Promise<boolean | undefined> => {
      for (let check = 1; check <= CHECKS; check++) {
        try {
          const keys = await session.bucket.listKeys(`Media/${photo.mediaID}/`);
          return Object.values(keysOf(photo)).every((k) => keys.includes(k));
        } catch {
          if (check < CHECKS) await sleep(CHECK_PAUSE_MS * check);
        }
      }
      return undefined;
    };

    const pending: Photo[] = [...plan.rowOnly];
    /**
     * Set before the photo that ends the sending gives up its share of the budget, so the photos waiting on it don't start.
     * When storage stopped answering, the photos not tried are listed with that photo and the rows of the ones stored are saved.
     */
    let halted = false;
    const notTried: Photo[] = [];
    /** Uploads one photo, or says why it can't go while the rest still can. */
    const tryPhoto = async (photo: Photo, missing: (keyof PhotoKeys)[]): Promise<'stored' | Reason> => {
      const online = navigator.onLine;
      const before = outages;
      try {
        await putPhoto(shards, photo, missing, pool);
        return 'stored';
      } catch (err) {
        const reason = reasonFor(err);
        if (reason) return reason;
        // A PUT whose answer never came may have stored its file all the same. A photo storage couldn't
        // vouch for counts as not uploaded, never as uploaded without its row, so the next run looks again.
        if (unanswered(err) && (await isStored(photo)) === true) return 'stored';
        halted = true;
        // Otherwise starting the run again carries on sooner: before the answers are in, finishing would
        // wait for them, and after an outage, uploading starts again by itself once the internet is back.
        // It may be back already: the photo's tries and the look in storage can outlast the outage.
        if (unanswered(err) && details && online && navigator.onLine && outages === before) return 'connection';
        throw new PhotoError(photo.path, err);
      }
    };
    const inFlight = byteBudget(IN_FLIGHT_BYTES, job.signal);
    /** How many photos waiting for their rows bring on the next save. One that fails puts it off, and the run goes on saving after. */
    let dueAt = FIRST_CHECKPOINT;
    const putOff = () => void (dueAt = pending.length + CHECKPOINT_EVERY);
    /** One save at a time: on a slow connection a long list can take longer to save than the next photos to upload. */
    let checkpointing = false;
    // The upload's row and its count go before its photos, or as soon as the details are in, so a run cut short still
    // says how many photos it had. A run already at its last saves leaves the row to them.
    early = planned.length > 0;
    const first = job.details.then(() => {
      if (!early) return;
      attempted = true;
      // Like a checkpoint that fails, the row then waits for the next save.
      return save([]).catch(putOff);
    });
    if (details) await first;

    const due = () => details && !checkpointing && pending.length >= dueAt;
    const sendOne = async ({ photo, missing }: (typeof plan.send)[number]) => {
      const result = await inFlight(photo.file.size, async () => (halted ? undefined : tryPhoto(photo, missing)));
      if (!result) return void notTried.push(photo);
      if (result === 'stored') pending.push(photo);
      else failPhoto(photo, result);
      settle(photo);
      progress('sending');
      // Long uploads save rows as they go, once the details are in and the row's opening save has come through.
      if (!due()) return;
      await first;
      // Enough photos for the next one may have come in during a slow save.
      while (due()) {
        checkpointing = true;
        const batch = pending.splice(0);
        try {
          await save(batch);
          dueAt = CHECKPOINT_EVERY;
        } catch {
          // Its rows wait for the next save, with the photos the other lanes finish meanwhile.
          pending.push(...batch);
          putOff();
        }
        checkpointing = false;
      }
    };

    let next = 0;
    let failure: unknown;
    const lane = async () => {
      while (next < plan.send.length && !halted && !job.signal.aborted) {
        try {
          await sendOne(plan.send[next++]);
        } catch (err) {
          failure ??= err;
          halted = true;
        }
      }
    };
    await Promise.all(Array.from({ length: lanesFor(shards.live()) }, lane));
    await saving;
    if (failure) {
      // The photos stored get their rows even when every later run fails the same way, as when the card is taken out.
      // The failure is what to report, whether or not storage takes them.
      if (details && pending.length) await save(pending.splice(0)).catch(() => {});
      throw failure;
    }
    for (const photo of [...notTried, ...plan.send.slice(next).map((s) => s.photo)]) {
      failPhoto(photo, 'connection');
      settle(photo);
    }
    early = false;
    progress('waiting');
    details = await unlessAborted(job.details, job.signal);
    const { deploymentID } = details;
    if (pending.length) await save(pending);
    // The last save rewrites datapackage.json, repairing an earlier interrupted write, and takes the count away once
    // nothing planned could still go. A bucket with no rows at all has no package to describe yet.
    const end = { finished: ![...failedIDs.values()].some(mayGoLater), unread: failed.some((f) => f.reason === 'unreadable') };
    const saved = opened || attempted || known.size ? await save([], end) : null;
    if (saved && before === null) await dropIfEmpty(session, saved, deploymentID, job.lab);
    const t2 = performance.now();
    const siteOf = new Map(saved?.deployments.map((d) => [d.deploymentID, d.locationName || d.locationID || d.deploymentID]));
    // Only for what the Done screen says: the photos are saved whether or not this can be read.
    const removed = removedUploads(await readRemovals(session.bucket).catch(() => []));
    const shared = new Set(saved?.deployments.filter(isShared).map((d) => d.deploymentID));
    const landed = new Map(saved?.media.map((m) => [m.mediaID, m.deploymentID]));
    const alreadySaved = new Map<string, string[]>();
    const copies: string[] = [];
    for (const [id, [first, ...rest]] of sameID) {
      if (failedIDs.has(id)) continue;
      copies.push(...rest.map((p) => inFolder(p.path)));
      const upload = landed.get(id)!;
      if (upload !== deploymentID || (known.get(id) === deploymentID && !job.mine.has(id)))
        alreadySaved.set(upload, [...(alreadySaved.get(upload) ?? []), inFolder(first.path)]);
    }
    return {
      total,
      alreadySaved: [...alreadySaved].map(([id, names]) => ({
        deploymentID: id,
        site: siteOf.get(id) ?? id,
        names,
        ...(removed.has(id) && { removed: true }),
        ...(shared.has(id) && { shared: true }),
      })),
      copies,
      failed,
      deploymentID,
      // This folder's photos, not whatever else that upload already held.
      cardHasPhotos: photos.some((p) => landed.get(p.mediaID) === deploymentID),
      timings: { readMs: t1 - t0, sendMs: t2 - t1, totalMs: t2 - t0 },
    };
  } finally {
    early = false;
    window.removeEventListener('offline', lost);
    pool.close();
  }
}

/**
 * Every file is made before any is stored, so a photo that can't be decoded
 * never has its original stored. The original goes up without its camera data,
 * which goes beside it, less the position.
 * A video's thumb and view are a still frame.
 */
async function putPhoto(shards: Shards, photo: Photo, missing: string[], pool: Pool) {
  const keys = keysOf(photo);
  const needsStill = isVideo(photo.file.name) && (missing.includes('thumb') || missing.includes('view'));
  const d = await pool.derive(photo.file, needsStill ? await stillFrame(photo.file) : undefined);
  // All of them settle before the photo's result is known, so nothing of it is still going up when a later run looks.
  const puts = await Promise.allSettled([
    missing.includes('thumb') && shards.put(keys.thumb, d.thumb, d.thumbSha256, 'image/jpeg'),
    missing.includes('view') && shards.put(keys.view, d.view, d.viewSha256, 'image/jpeg'),
    missing.includes('cameraData') && shards.put(keys.cameraData, d.cameraData, d.cameraDataSha256, 'application/octet-stream'),
    missing.includes('original') && shards.put(keys.original, d.original, d.originalSha256, mediaTypeOf(photo.file.name)),
  ]);
  const refused = puts.find((r) => r.status === 'rejected');
  if (refused) throw refused.reason;
}
