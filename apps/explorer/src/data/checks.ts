// Data checks: problems in the files that change what the numbers mean. Each
// check is a pure function over the whole model (filters don't hide a
// problem) and returns its items; an empty list means nothing was found.

import { normalizeLocationId } from './locationIds';
import type { Position } from './coords';
import { NO_DAY, type Model } from './model';
import { spanOf } from './time';

export type NoLocationCheck = { kind: 'no-location'; photos: number; untagged: number; years: number[] };
export type MovedCheck = { kind: 'moved'; locationId: string; pairs: number; sites: number[] };
export type NearDuplicateCheck = { kind: 'near-duplicate-ids'; ids: string[] };
export type NoCoordinatesCheck = { kind: 'no-coordinates'; site: number; deployments: number };
export type SharedLocationCheck = {
  kind: 'shared-location';
  ids: string[];
  spans: { person: number; first: string | null; last: string | null }[];
};
export type BadTimestampsCheck = { kind: 'bad-timestamps'; upload: number; photos: number[] };
export type InBothCheck = { kind: 'in-both'; photos: number };
export type OldCheck = { kind: 'old-sites' | 'old-species' | 'old-untimed'; n: number };

export type DataCheck =
  | NoLocationCheck
  | MovedCheck
  | NearDuplicateCheck
  | NoCoordinatesCheck
  | SharedLocationCheck
  | BadTimestampsCheck
  | InBothCheck
  | OldCheck;

/** Photos whose location is 0000, empty or missing: kept in every count, never on the map. */
export function checkNoLocation(model: Model): NoLocationCheck[] {
  const { length, site, tagged, day, year } = model.photos;
  let photos = 0;
  let untagged = 0;
  const years = new Set<number>();
  for (let i = 0; i < length; i++) {
    if (!model.sites[site[i]].noLocation) continue;
    photos++;
    if (!tagged[i]) untagged++;
    if (day[i] !== NO_DAY) years.add(year[i]);
  }
  return photos ? [{ kind: 'no-location', photos, untagged, years: [...years].sort() }] : [];
}

/** An exact position and the same one rounded by the lab agree: within half a step of the coarser of the two. */
function agree(a: Position, b: Position): boolean {
  const digits = Math.min(a.digits ?? Infinity, b.digits ?? Infinity);
  const within = digits === Infinity ? 0 : 10 ** -digits / 2 + 1e-9;
  return Math.abs(a.lat - b.lat) <= within && Math.abs(a.lon - b.lon) <= within;
}

/** One location ID, in any case, at more than one coordinate pair, usually a camera that moved. Named as its row shows it. */
export function checkMoved(model: Model): MovedCheck[] {
  const byId = new Map<string, { pairs: Position[]; sites: number[] }>();
  model.sites.forEach((s, i) => {
    const at = s.position;
    if (!at) return;
    let entry = byId.get(s.groupKey);
    if (!entry) byId.set(s.groupKey, (entry = { pairs: [], sites: [] }));
    if (!entry.pairs.some((p) => agree(p, at))) entry.pairs.push(at);
    entry.sites.push(i);
  });
  return [...byId.values()]
    .filter((e) => e.pairs.length > 1)
    .map((e) => ({ kind: 'moved', locationId: model.sites[e.sites[0]].displayId, pairs: e.pairs.length, sites: e.sites }));
}

/**
 * Locations whose IDs are the same after dropping punctuation (SR-07, SR07),
 * named as their rows show them.
 */
export function checkNearDuplicateIds(model: Model): NearDuplicateCheck[] {
  const byNorm = new Map<string, Set<string>>();
  for (const s of model.sites) {
    if (s.noLocation) continue;
    const norm = normalizeLocationId(s.locationId);
    if (!byNorm.has(norm)) byNorm.set(norm, new Set());
    byNorm.get(norm)!.add(s.displayId);
  }
  return [...byNorm.values()]
    .filter((ids) => ids.size > 1)
    .map((ids) => ({ kind: 'near-duplicate-ids', ids: [...ids].sort() }));
}

/** Deployments with a location ID but no usable coordinates. */
export function checkNoCoordinates(model: Model): NoCoordinatesCheck[] {
  return model.sites.flatMap((s, site) =>
    !s.noLocation && !s.position ? [{ kind: 'no-coordinates' as const, site, deployments: s.deployments }] : [],
  );
}

/**
 * One location in more than one open person. Informational: it can explain
 * a location whose photos seem to stop early in one person.
 */
export function checkSharedLocations(model: Model): SharedLocationCheck[] {
  const { length, site, day } = model.photos;
  // An upload whose photos haven't arrived has a site here already.
  const withPhotos = new Uint8Array(model.sites.length);
  for (let i = 0; i < length; i++) withPhotos[site[i]] = 1;
  const byKey = new Map<string, { ids: Set<string>; spans: Map<number, { first: number; last: number }> }>();
  const spans = model.sites.map((s, i) => {
    if (s.noLocation || !withPhotos[i]) return;
    let entry = byKey.get(s.groupKey);
    if (!entry) byKey.set(s.groupKey, (entry = { ids: new Set(), spans: new Map() }));
    entry.ids.add(s.displayId);
    let span = entry.spans.get(s.person);
    if (!span) entry.spans.set(s.person, (span = { first: Infinity, last: -Infinity }));
    return span;
  });
  for (let i = 0; i < length; i++) {
    const span = spans[site[i]];
    if (!span || day[i] === NO_DAY) continue;
    if (day[i] < span.first) span.first = day[i];
    if (day[i] > span.last) span.last = day[i];
  }
  return [...byKey.values()]
    .filter((e) => e.spans.size > 1)
    .map((e) => ({
      kind: 'shared-location',
      ids: [...e.ids].sort(),
      spans: [...e.spans].map(([person, days]) => {
        const [first, last] = spanOf(days.first, days.last);
        return { person, first, last };
      }),
    }));
}

/** Photos whose timestamp has no readable date, per upload. */
export function checkBadTimestamps(model: Model): BadTimestampsCheck[] {
  const { length, upload, day } = model.photos;
  const byUpload = new Map<number, number[]>();
  for (let i = 0; i < length; i++) {
    if (day[i] !== NO_DAY) continue;
    if (!byUpload.has(upload[i])) byUpload.set(upload[i], []);
    byUpload.get(upload[i])!.push(i);
  }
  return [...byUpload].map(([upload, photos]) => ({ kind: 'bad-timestamps', upload, photos }));
}

/** Photos read from both the old SPARC'd storage and Next, kept once. */
export function checkInBoth(model: Model): InBothCheck[] {
  return model.old.inBoth ? [{ kind: 'in-both', photos: model.old.inBoth }] : [];
}

/** What the old SPARC'd data has that the lab's lists don't, and its photos with no readable time. */
export function checkOld({ old }: Model): OldCheck[] {
  const checks: OldCheck[] = [
    { kind: 'old-sites', n: old.unknownSites },
    { kind: 'old-species', n: old.unknownSpecies },
    { kind: 'old-untimed', n: old.untimed },
  ];
  return checks.filter((c) => c.n > 0);
}

/** Every check, the ones that change counts most first. */
export function dataChecks(model: Model): DataCheck[] {
  return [
    ...checkNoLocation(model),
    ...checkSharedLocations(model),
    ...checkMoved(model),
    ...checkNearDuplicateIds(model),
    ...checkNoCoordinates(model),
    ...checkBadTimestamps(model),
    ...checkInBoth(model),
    ...checkOld(model),
  ];
}
