import { instant, readTable, type Bucket, type Deployment } from '@sparcd/bucket';

/** `files` counts photos and videos together; `videos` is how many of them are videos. */
export type Counts = { files: number; videos: number; tagged: number };

/** A row copied in from a share is not one of the person's own uploads. */
const isShared = (d: Deployment): boolean => /(^|\|)\s*share:/.test(d.deploymentGroups ?? '');

/** The date the volunteer gave the upload, the end of its deployment ID: "2026-11-19". */
const dayOf = (d: Deployment) => d.deploymentID.slice(-10);

/** The person's own uploads, newest first by the date the list shows, then by their last photo. */
export const ownUploads = (deployments: Deployment[]): Deployment[] =>
  deployments
    .filter((d) => !isShared(d))
    .sort((a, b) => (dayOf(a) < dayOf(b) ? 1 : dayOf(a) > dayOf(b) ? -1 : instant(b.deploymentEnd) - instant(a.deploymentEnd)));

/**
 * The upload list as soon as deployments.csv arrives, and each upload's file
 * and tagged counts once media.csv and observations.csv do. All three are read
 * at once, each a single time. A photo with any observation row is tagged.
 */
export function readUploads(bucket: Bucket): { uploads: Promise<Deployment[]>; counts: Promise<Map<string, Counts>> } {
  const deployments = readTable(bucket, 'deployments');
  const counts = Promise.all([deployments, readTable(bucket, 'media'), readTable(bucket, 'observations')]).then(([deployments, media, observations]) => {
    const tagged = new Set(observations.map((o) => o.mediaID));
    const counts = new Map(ownUploads(deployments).map((d): [string, Counts] => [d.deploymentID, { files: 0, videos: 0, tagged: 0 }]));
    for (const m of media) {
      const c = counts.get(m.deploymentID);
      if (!c) continue;
      c.files++;
      if (m.fileMediatype.startsWith('video/')) c.videos++;
      if (tagged.has(m.mediaID)) c.tagged++;
    }
    return counts;
  });
  return { uploads: deployments.then(ownUploads), counts };
}
