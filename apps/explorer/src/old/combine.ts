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
 * a tagged copy, Next's before the old storage's, or Next's when none is
 * tagged. The same photo twice within Next, or within the old storage only,
 * stays as it is. `inBoth` counts the copies left out.
 */
export function withOld(loaded: LoadedPerson[], old: OldData | null, species: Species[]): { counted: LoadedPerson[]; species: Species[]; inBoth: number } {
  if (!old) return { counted: loaded, species, inBoth: 0 };
  const all = [...loaded, ...old.people];
  const isOld = (person: number) => person >= loaded.length;
  // Each photo's copies, Next's first.
  const copies = new Map<string, { person: number; mediaID: string; tagged: boolean }[]>();
  all.forEach((p, person) => {
    const tagged = new Set(p.rows.observations.map((o) => o.mediaID));
    for (const [mediaID, key] of photoKeys(p)) {
      const copy = { person, mediaID, tagged: tagged.has(mediaID) };
      const list = copies.get(key);
      if (list) list.push(copy);
      else copies.set(key, [copy]);
    }
  });
  const drop = all.map(() => new Set<string>());
  let inBoth = 0;
  for (const list of copies.values()) {
    if (isOld(list[0].person) || !isOld(list[list.length - 1].person)) continue;
    const kept = list.find((c) => c.tagged) ?? list[0];
    for (const c of list) if (c !== kept) drop[c.person].add(c.mediaID);
    inBoth += list.length - 1;
  }
  const counted = all.map((p, i) => (drop[i].size ? { ...p, rows: without(p.rows, drop[i]) } : p));
  return { counted, species: [...species, ...old.species], inBoth };
}
