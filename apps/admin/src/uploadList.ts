import {
  helperObservations,
  isShared,
  newestFirst,
  readPackageCached,
  readRemovals,
  removedUploads,
  uploadingCount,
  withHelperTags,
  type Bucket,
  type Deployment,
  type Observation,
  type PackageRows,
  type Removal,
  type Species,
} from '@sparcd/bucket';

/**
 * One upload as an admin sees it. `photos` counts photos and videos together; `videos` is how many of them are videos.
 * `removal` is the event that took it out, while it is out.
 */
export type Upload = { code: string; deployment: Deployment; photos: number; videos: number; tagged: number; uploading: boolean; removal?: Removal };

type Counts = Pick<Upload, 'photos' | 'videos' | 'tagged'>;

/** Every one of a person's own uploads, removed ones too, newest first. `observations` are the owner's tags and their helpers'. */
export function uploadsOf(code: string, rows: PackageRows, observations: Observation[], events: Removal[]): Upload[] {
  const tagged = new Set(observations.map((o) => o.mediaID));
  const removed = removedUploads(events);
  const counts = new Map<string, Counts>();
  for (const m of rows.media) {
    const c = counts.get(m.deploymentID) ?? counts.set(m.deploymentID, { photos: 0, videos: 0, tagged: 0 }).get(m.deploymentID)!;
    c.photos++;
    if (m.fileMediatype.startsWith('video/')) c.videos++;
    if (tagged.has(m.mediaID)) c.tagged++;
  }
  return rows.deployments
    .filter((d) => !isShared(d))
    .sort(newestFirst)
    .map((deployment) => ({
      code,
      deployment,
      ...(counts.get(deployment.deploymentID) ?? { photos: 0, videos: 0, tagged: 0 }),
      uploading: uploadingCount(deployment) !== undefined,
      removal: removed.get(deployment.deploymentID),
    }));
}

export async function readUploads(code: string, bucket: Bucket, species: Species[]): Promise<Upload[]> {
  const [rows, events] = await Promise.all([readPackageCached(bucket), readRemovals(bucket)]);
  const helpers = await helperObservations(bucket, rows.media, species, rows.observations);
  return uploadsOf(code, rows, withHelperTags(rows, helpers), events);
}
