// The seam between the old SPARC'd data and Next's: both become one list of
// packages for `buildModel`, and a photo uploaded to both counts once.

import type { PackageRows, Species } from '@sparcd/bucket';
import { isNoLocation } from '@/data/locationIds';
import { NO_OLD, type OldCounts } from '@/data/model';
import type { LoadedPerson } from '@/data/people';

/** What was read from the old SPARC'd storage. */
export type OldData = {
  /** One per collection, in the order picked. */
  people: LoadedPerson[];
  /** Animals the lab's list doesn't have, named as the old tags name them, as far as the photos read have them. */
  species: Species[];
  /** Camera-local dates read, inclusive. */
  from: string;
  to: string;
  /** Uploads that couldn't be read. */
  failed: number;
  /** Site codes of the photos read that the lab's list doesn't have. */
  unknownSites: number;
  /** Photos left out for a time that can't be read. */
  untimed: number;
};

/** Each deployment's location, as both systems can name the same one. */
const placesOf = ({ rows }: LoadedPerson) =>
  new Map(rows.deployments.map((d) => [d.deploymentID, isNoLocation(d.locationID ?? '') ? '' : d.locationID!.trim().toUpperCase()]));

/** A photo at one of `places` by where and when it was taken and its file name: the same photo in both systems. */
function eachPhoto({ rows }: LoadedPerson, where: Map<string, string>, places: Set<string>, visit: (mediaID: string, key: string) => void): void {
  for (const m of rows.media) {
    const place = where.get(m.deploymentID)!;
    if (places.has(place)) visit(m.mediaID, `${place}|${m.timestamp.slice(0, 19)}|${(m.fileName ?? '').toLowerCase()}`);
  }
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
 * stays as it is. `old.inBoth` counts the copies left out.
 */
export function withOld(loaded: LoadedPerson[], old: OldData | null, species: Species[]): { counted: LoadedPerson[]; species: Species[]; old: OldCounts } {
  if (!old) return { counted: loaded, species, old: NO_OLD };
  const all = [...loaded, ...old.people];
  const isOld = (person: number) => person >= loaded.length;
  const where = all.map(placesOf);
  // Only a location both have can have a photo in both.
  const oldPlaces = new Set(where.slice(loaded.length).flatMap((w) => [...w.values()]));
  const shared = new Set(where.slice(0, loaded.length).flatMap((w) => [...w.values()].filter((p) => oldPlaces.has(p))));
  // Each Next photo's copies, Next's first, then the old ones of the same photo; an old photo Next hasn't isn't looked at again.
  const copies = new Map<string, { person: number; mediaID: string; tagged: boolean }[]>();
  all.forEach((p, person) => {
    if (isOld(person) && !copies.size) return;
    let tagged: Set<string> | undefined;
    const isTagged = (mediaID: string) => (tagged ??= new Set(p.rows.observations.map((o) => o.mediaID))).has(mediaID);
    eachPhoto(p, where[person], shared, (mediaID, key) => {
      const list = copies.get(key);
      if (list) list.push({ person, mediaID, tagged: isTagged(mediaID) });
      else if (!isOld(person)) copies.set(key, [{ person, mediaID, tagged: isTagged(mediaID) }]);
    });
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
  return {
    counted,
    species: [...species, ...old.species],
    old: { inBoth, unknownSites: old.unknownSites, unknownSpecies: old.species.length, untimed: old.untimed },
  };
}
