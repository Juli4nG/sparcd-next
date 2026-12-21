// People's packages as the Explorer counts them.

import { humanPhotos, isShared, withHelperTags, type HelperTags, type Lab, type Media, type PackageRows, type Species } from '@sparcd/bucket';

/**
 * One person's package as the Explorer counts it, helpers' tags included. A
 * collection read from the old SPARC'd storage has `old`, with the URL of the
 * server its photos are on.
 */
export type LoadedPerson = { code: string; name: string; bucket: string; rows: PackageRows; old?: { storage: string } };

export type LabSettings = { lab: Lab; species: Species[] };

/**
 * The rows that count. Copies from a share are their owner's photos, so they
 * are left out with their photos. Someone who may not see a photo doesn't get
 * its rows either: the gate refuses them another person's photo that isn't
 * public, that anyone tagged Human, or whose file isn't its own.
 */
export function countedRows(rows: PackageRows, helpers: HelperTags[], seesAll: boolean): PackageRows {
  const deployments = rows.deployments.filter((d) => !isShared(d));
  const uploads = new Set(deployments.map((d) => d.deploymentID));
  const people = humanPhotos(rows.observations, ...helpers.map((h) => h.observations));
  const offered = (m: Media) => m.filePublic === 'true' && !people.has(m.mediaID) && m.filePath.startsWith(`Media/${m.mediaID}/`);
  const media = rows.media.filter((m) => uploads.has(m.deploymentID) && (seesAll || offered(m)));
  const kept = new Set(media.map((m) => m.mediaID));
  return { deployments, media, observations: withHelperTags(rows, helpers).filter((o) => kept.has(o.mediaID)) };
}
