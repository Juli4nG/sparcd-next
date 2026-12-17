import {
  ESTIMATED_TIME_COMMENT,
  cameraTime,
  estimateTimes,
  mergeDeployments,
  originalKey,
  thumbKey,
  timeRange,
  uploadingCount,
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
};

export function toPhotos(card: CardFile[], reads: ReadResult[], timeZone: string): Photo[] {
  const camera = reads.map((r) => cameraTime(r.dateTimeOriginal, r.offsetTimeOriginal, timeZone));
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
  }));
}

export type PhotoKeys = { original: string; thumb: string; view: string };

export const keysOf = (p: Photo): PhotoKeys => ({
  original: originalKey(p.mediaID, p.file.name),
  thumb: thumbKey(p.mediaID),
  view: viewKey(p.mediaID),
});

export type Plan = {
  /** Already in media.csv, or a second copy of a photo on this card. */
  skip: Photo[];
  /** All three files stored but no row yet. */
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
  mediaComments: p.estimated ? ESTIMATED_TIME_COMMENT : '',
});

/** One save of an upload's run: `added` are the media rows it adds, `planned` the rows the run plans for the upload, `added` among them. */
export type UploadSave = { site: Site; deploymentID: string; comments: string; cameraModel?: string; added: Media[]; planned: Media[]; finished: boolean };

/**
 * deployments.csv as one save of an upload leaves it; `media` is media.csv before the save. Until the run is `finished`, the
 * upload's row says in `uploading:<n>` how many photos and videos it should end up with: those it has and those planned it
 * doesn't have yet, or the larger count another run wrote. Its dates take in the planned ones too. Once finished, the tag goes
 * and the dates are its photos' own. A row no photo ended up in goes too, unless it's the only one: a package describes at
 * least one deployment.
 */
export function uploadDeployments(deployments: Deployment[], media: Media[], u: UploadSave): Deployment[] {
  const have = new Set(media.map((m) => m.mediaID));
  const here = media.filter((m) => m.deploymentID === u.deploymentID);
  const old = deployments.find((d) => d.deploymentID === u.deploymentID);
  const fresh = (rows: Media[]) => ({ ...deploymentRow(u.site, u.deploymentID, rows, u.cameraModel), deploymentComments: u.comments });
  if (u.finished) {
    const landed = [...here, ...u.added.filter((m) => !have.has(m.mediaID))];
    if (!old) return landed.length ? [...deployments, fresh(landed)] : deployments;
    const others = deployments.filter((d) => d !== old);
    if (!landed.length) return others.length ? others : [{ ...old, deploymentTags: withUploading(old.deploymentTags) }];
    const [deploymentStart, deploymentEnd] = timeRange(landed.map((m) => m.timestamp));
    return [...others, { ...old, deploymentStart, deploymentEnd, deploymentTags: withUploading(old.deploymentTags) }];
  }
  const span = [...here, ...u.planned.filter((m) => !have.has(m.mediaID))];
  if (!span.length) return deployments;
  const n = Math.max(span.length, (old && uploadingCount(old)) ?? 0);
  return mergeDeployments(deployments, [fresh(span)], 'widen').map((d) => (d.deploymentID === u.deploymentID ? { ...d, deploymentTags: withUploading(d.deploymentTags, n) } : d));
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
