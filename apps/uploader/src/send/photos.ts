import {
  ESTIMATED_TIME_COMMENT,
  cameraDataKey,
  cameraTime,
  estimateTimes,
  mergeDeployments,
  originalKey,
  thumbKey,
  timeRange,
  uploadingCount,
  videoTime,
  viewKey,
  withUploading,
  type Deployment,
  type Media,
  type Site,
} from '@sparcd/bucket';
import type { ReadResult } from '../workers/photo.worker';
import { mediaTypeOf, type CardFile } from './scan';

export type Photo = {
  path: string;
  file: File;
  mediaID: string;
  timestamp: string;
  estimated: boolean;
  camera?: string;
  /** The camera fields its row holds, as JSON; none for a video or a photo without them. */
  exifData?: string;
};

export function toPhotos(card: CardFile[], reads: ReadResult[], timeZone: string): Photo[] {
  const camera = reads.map((r, i) => {
    const { name } = card[i].file;
    const written = mediaTypeOf(name).startsWith('video/') ? videoTime(name, r.dateTimeOriginal) : r.dateTimeOriginal;
    return cameraTime(written, r.offsetTimeOriginal, timeZone);
  });
  const estimates = estimateTimes(
    card.map((c, i) => ({ id: c.path, name: c.path, timestamp: camera[i], lastModified: c.file.lastModified })),
    timeZone,
  );
  return card.map((c, i) => ({
    path: c.path,
    file: c.file,
    mediaID: reads[i].sha256,
    timestamp: camera[i] ?? estimates.get(c.path)!,
    estimated: !camera[i],
    camera: reads[i].make && reads[i].model ? `${reads[i].make}-${reads[i].model}` : undefined,
    exifData: reads[i].exifData,
  }));
}

export type PhotoKeys = { original: string; thumb: string; view: string; cameraData: string };

export const keysOf = (p: Photo): PhotoKeys => ({
  original: originalKey(p.mediaID, p.file.name),
  thumb: thumbKey(p.mediaID),
  view: viewKey(p.mediaID),
  cameraData: cameraDataKey(p.mediaID),
});

export type Plan = {
  /** Already in media.csv, or a second copy of a photo on this card. */
  skip: Photo[];
  /** All its files stored but no row yet. */
  rowOnly: Photo[];
  /** Needs at least one file; `missing` lists which. */
  send: { photo: Photo; missing: (keyof PhotoKeys)[] }[];
};

export function planSend(photos: Photo[], knownMediaIDs: Set<string>, storedKeys: Set<string>): Plan {
  const plan: Plan = { skip: [], rowOnly: [], send: [] };
  const seen = new Set<string>();
  for (const photo of photos) {
    if (knownMediaIDs.has(photo.mediaID) || seen.has(photo.mediaID)) {
      plan.skip.push(photo);
      continue;
    }
    seen.add(photo.mediaID);
    const keys = keysOf(photo);
    const missing = (Object.keys(keys) as (keyof PhotoKeys)[]).filter((k) => !storedKeys.has(keys[k]));
    if (missing.length) plan.send.push({ photo, missing });
    else plan.rowOnly.push(photo);
  }
  return plan;
}

export const mediaRow = (p: Photo, deploymentID: string): Media => ({
  mediaID: p.mediaID,
  deploymentID,
  timestamp: p.timestamp,
  filePath: keysOf(p).original,
  filePublic: 'true',
  fileName: p.file.name,
  fileMediatype: mediaTypeOf(p.file.name),
  exifData: p.exifData ?? '',
  mediaComments: p.estimated ? ESTIMATED_TIME_COMMENT : '',
});

/** One save of an upload's run: `added` are the media rows it adds, `planned` the rows the run plans for the upload, `added` among them. */
export type UploadSave = {
  site: Site;
  deploymentID: string;
  comments: string;
  cameraModel?: string;
  added: Media[];
  planned: Media[];
  /** The upload's row as this run's first save found it, null when there was none. */
  before: Deployment | null;
  /** The run's last save, with nothing it planned that could still go on another try. */
  finished: boolean;
  /** A file of the folder couldn't be read this time, so a count an earlier run wrote may still be waiting on it. */
  unread?: boolean;
};

/**
 * deployments.csv as one save of an upload leaves it; `media` is media.csv before the save. Until the run is `finished`, the
 * upload's row says in `uploading:<n>` how many photos and videos it should end up with: those it has and those planned it
 * doesn't have yet, or the larger count another run wrote, and its dates take in the planned ones too. Finishing a row with
 * the tag takes the tag away and gives it its photos' own dates, never narrower than the row the run found, unless a file
 * that couldn't be read may be what the count still waits on. Any other save only widens, as it always has. The run's notes
 * go under those the row has.
 */
export const uploadDeployments = (deployments: Deployment[], media: Media[], u: UploadSave): Deployment[] =>
  countedAndDated(deployments, media, u).map((d) => (d.deploymentID === u.deploymentID ? withNotes(d, u.comments) : d));

/** Every save of a run, and of the run that resumes it, brings the same notes, so ones the row has aren't added again. */
function withNotes(d: Deployment, notes: string): Deployment {
  const old = d.deploymentComments ?? '';
  if (!notes || `\n${old}\n`.includes(`\n${notes}\n`)) return d;
  return { ...d, deploymentComments: old ? `${old}\n${notes}` : notes };
}

function countedAndDated(deployments: Deployment[], media: Media[], u: UploadSave): Deployment[] {
  const id = u.deploymentID;
  const have = new Set(media.map((m) => m.mediaID));
  const here = media.filter((m) => m.deploymentID === id);
  const added = u.added.filter((m) => !have.has(m.mediaID));
  const old = deployments.find((d) => d.deploymentID === id);
  const count = old && uploadingCount(old);
  const fresh = (rows: Media[]) => ({ ...deploymentRow(u.site, id, rows, u.cameraModel), deploymentComments: u.comments });
  const widen = (rows: Media[]) => (rows.length ? mergeDeployments(deployments, [fresh(rows)], 'widen') : deployments);
  if (u.finished && count === undefined) {
    const widened = widen(added);
    return widened.length ? widened : [fresh(u.planned)];
  }
  const landed = [...here, ...added];
  if (u.finished && !(u.unread && count! > landed.length)) {
    const kept = u.before ? [u.before.deploymentStart, u.before.deploymentEnd] : [];
    const times = [...landed.map((m) => m.timestamp), ...kept];
    // A row this run made and nothing landed in keeps the dates it had; the run's caller decides whether it goes.
    const [deploymentStart, deploymentEnd] = times.length ? timeRange(times) : [old!.deploymentStart, old!.deploymentEnd];
    const done = { ...old!, deploymentTags: withUploading(old!.deploymentTags), deploymentStart, deploymentEnd };
    return deployments.map((d) => (d === old ? done : d));
  }
  const ahead = u.planned.filter((m) => !have.has(m.mediaID));
  if (!ahead.length) return deployments;
  const n = Math.max(here.length + ahead.length, count ?? 0);
  return widen(ahead).map((d) => (d.deploymentID === id ? { ...d, deploymentTags: withUploading(d.deploymentTags, n) } : d));
}

export function deploymentRow(site: Site, deploymentID: string, rows: Media[], cameraModel = ''): Deployment {
  const [deploymentStart, deploymentEnd] = timeRange(rows.map((r) => r.timestamp));
  return {
    deploymentID,
    locationID: site.locationID,
    locationName: site.locationName,
    latitude: String(site.latitude),
    longitude: String(site.longitude),
    coordinateUncertainty: site.coordinateUncertainty,
    deploymentStart,
    deploymentEnd,
    cameraModel,
    deploymentGroups: site.deploymentGroups,
  };
}
