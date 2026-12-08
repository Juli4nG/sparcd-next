// The seam between the old SPARC'd data and Next's: both become one list of
// packages for `buildModel`, and a photo uploaded to both counts once.

import type { PackageRows, Species } from '@sparcd/bucket';
import { isNoLocation } from '@/data/locationIds';
import type { LoadedPerson } from '@/data/people';

/** What was read from the old SPARC'd storage. */
export type OldData = {
  /** One per collection, in the order picked. */
  people: LoadedPerson[];
  /** Animals the lab's list doesn't have, named as the old tags name them. */
  species: Species[];
  /** Camera-local dates read, inclusive. */
  from: string;
  to: string;
  /** Uploads that couldn't be read. */
  failed: number;
};

/** A photo by where and when it was taken and its file name: the same photo in both systems. */
function photoKeys({ rows }: LoadedPerson): Map<string, string> {
  const where = new Map(rows.deployments.map((d) => [d.deploymentID, isNoLocation(d.locationID ?? '') ? '' : d.locationID!.trim().toUpperCase()]));
  return new Map(rows.media.map((m) => [m.mediaID, `${where.get(m.deploymentID)}|${m.timestamp.slice(0, 19)}|${(m.fileName ?? '').toLowerCase()}`]));
}

const without = (rows: PackageRows, drop: Set<string>): PackageRows => ({
  deployments: rows.deployments,
  media: rows.media.filter((m) => !drop.has(m.mediaID)),
  observations: rows.observations.filter((o) => !drop.has(o.mediaID)),
});

/**
 * Next's packages and the old collections as one list. A photo in both (same
 * location, camera time to the second and file name, any case) is kept once:
 * the copy with tags, and Next's when both or neither have them.
 */
export function withOld(loaded: LoadedPerson[], old: OldData | null, species: Species[]): { counted: LoadedPerson[]; species: Species[]; inBoth: number } {
  if (!old) return { counted: loaded, species, inBoth: 0 };
  const next = new Map<string, { person: number; mediaID: string; tagged: boolean }>();
  loaded.forEach((p, person) => {
    const tagged = new Set(p.rows.observations.map((o) => o.mediaID));
    for (const [mediaID, key] of photoKeys(p)) next.set(key, { person, mediaID, tagged: tagged.has(mediaID) });
  });
  const dropNext = loaded.map(() => new Set<string>());
  let inBoth = 0;
  const kept = old.people.map((p) => {
    const tagged = new Set(p.rows.observations.map((o) => o.mediaID));
    const drop = new Set<string>();
    for (const [mediaID, key] of photoKeys(p)) {
      const twin = next.get(key);
      if (!twin) continue;
      inBoth++;
      if (tagged.has(mediaID) && !twin.tagged) dropNext[twin.person].add(twin.mediaID);
      else drop.add(mediaID);
    }
    return drop.size ? { ...p, rows: without(p.rows, drop) } : p;
  });
  const counted = loaded.map((p, i) => (dropNext[i].size ? { ...p, rows: without(p.rows, dropNext[i]) } : p));
  return { counted: [...counted, ...kept], species: [...species, ...old.species], inBoth };
}
