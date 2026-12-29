// The model every view reads, built once per load from the opened
// people. Rows point at each other by index. Every row carries its
// person.
//
// A site is one camera position as the files describe it: (person,
// location ID, name, coordinates). A location is what the tables show: by
// default every site sharing the trimmed location ID in any case (across
// people) is one location; with "Show each location ID separately" on,
// each site is its own location. IDs that differ in punctuation stay apart;
// the near-duplicate data check names them.

import type { Deployment, Species } from '@sparcd/bucket';
import { digitsWithin, sitePosition, type Position } from './coords';
import { isNoLocation } from './locationIds';
import type { LoadedPerson } from './people';
import { speciesNamer, type SpeciesName } from './species';
import { parseLocalTimestamp, type LocalTime } from './time';

export const NO_LOCATION_NAME = 'No location set';
export const NO_LOCATION_KEY = 'none';

/** `old`: a collection in the old SPARC'd storage rather than a person's Next package. */
export type PersonInfo = { key: string; name: string; bucket: string; old: boolean };

/** One upload: a deployment in its owner's package. */
export type Upload = { person: number; id: string; site: number };

export type Site = {
  key: string;
  person: number;
  locationId: string;
  /** Location ID 0000 or empty: kept in every count, never placed on the map. */
  noLocation: boolean;
  name: string;
  position: Position | null;
  /** The lab's area for it, from `deploymentGroups`. */
  range: string;
  /** The location this site belongs to while IDs are grouped. */
  groupKey: string;
  /** Its location's ID as a grouped row shows it: the spelling with the most photos, uppercase on a tie. */
  displayId: string;
  deployments: number;
  lastDay: number | null;
};

export type Photo = {
  person: number;
  upload: number;
  site: number;
  mediaID: string;
  /** The stored original's key in its owner's bucket. */
  original: string;
  fileName: string;
  mimeType: string;
  video: boolean;
  timestamp: string;
  /** Sort key in camera-clock order, or null when the timestamp doesn't parse. */
  timeKey: number | null;
  /** Seconds on the camera's wall clock, or null when the timestamp doesn't parse. */
  clock: number | null;
  /** Camera-local date, or null when the timestamp doesn't parse. */
  date: string | null;
  day: number | null;
  year: number | null;
  month: number | null;
  hour: number | null;
  tagged: boolean;
  detections: number[];
  /** What people wrote on the photo and its tags, each once. */
  comments: string;
};

/** One tag on one photo. `animals` is its count, people left out. `row` is its line in its person's observations. */
export type Detection = { person: number; photo: number; species: number; count: number; animals: number; row: number };

export type Model = {
  people: PersonInfo[];
  uploads: Upload[];
  sites: Site[];
  species: SpeciesName[];
  photos: Photo[];
  detections: Detection[];
  dateSpan: { first: string; last: string } | null;
  old: OldCounts;
};

/** What counting old SPARC'd data beside Next's left out or couldn't match; zeros without it. */
export type OldCounts = {
  /** Photos in both the old SPARC'd storage and Next, each kept once. */
  inBoth: number;
  /** Old site codes the lab's site list doesn't have. */
  unknownSites: number;
  /** Old species names the lab's species list doesn't have. */
  unknownSpecies: number;
  /** Old photos left out for a time that can't be read. */
  untimed: number;
};

export const NO_OLD: OldCounts = { inBoth: 0, unknownSites: 0, unknownSpecies: 0, untimed: 0 };

/** The location a site counts under. */
export function locationKeyOf(site: Site, separate: boolean): string {
  return separate ? site.key : site.groupKey;
}

/** The grouped location of an ID: IDs that differ only in case are one location. */
export function locationGroupKey(locationId: string): string {
  return `id:${locationId.trim().toUpperCase()}`;
}

/** The location ID a site shows under: its own, or its location's spelling while IDs are grouped. */
export function locationIdOf(site: Site, separate: boolean): string {
  return separate ? site.locationId : site.displayId;
}

const NO_DETECTIONS: number[] = [];

const addComment = (photo: Photo, text = '') => {
  if (text && !photo.comments.split(' · ').includes(text)) photo.comments = photo.comments ? `${photo.comments} · ${text}` : text;
};

const timeFields = (t: LocalTime | null) => ({
  date: t?.date ?? null,
  day: t?.day ?? null,
  year: t?.year ?? null,
  month: t?.month ?? null,
  hour: t?.hour ?? null,
  timeKey: t?.key ?? null,
  clock: t?.clock ?? null,
});

/** The value of `area:`, in any case, in a `key:value | key:value` list. */
export const areaOf = (groups = '') => /(?:^|\|)\s*area:\s*([^|]*)/i.exec(groups)?.[1].trim() ?? '';

/**
 * `areas` has the area of each site on the lab's list, by locationID: every upload there counts in it, whenever it was
 * made. One at any other site counts in the area it was made with (GATE.md, Area access).
 */
export function buildModel(people: LoadedPerson[], species: Species[], old: OldCounts = NO_OLD, areas = new Map<string, string>()): Model {
  const nameSpecies = speciesNamer(species);
  const sites: Site[] = [];
  const siteIndex = new Map<string, number>();
  const speciesIndex = new Map<string, number>();
  const m: Omit<Model, 'dateSpan' | 'old'> = { people: [], uploads: [], sites, species: [], photos: [], detections: [] };

  const addSite = (site: Omit<Site, 'displayId' | 'deployments' | 'lastDay'>): number => {
    let i = siteIndex.get(site.key);
    if (i === undefined) {
      i = sites.push({ ...site, displayId: site.locationId, deployments: 0, lastDay: null }) - 1;
      siteIndex.set(site.key, i);
    }
    // Deployments at one position can round it differently: the coarsest holds.
    const at = sites[i].position;
    const digits = site.position?.digits;
    if (at && digits !== undefined && digits < (at.digits ?? Infinity)) at.digits = digits;
    return i;
  };
  const deploymentSite = (pi: number, d: Deployment): number => {
    const id = (d.locationID ?? '').trim();
    const owner = m.people[pi].key;
    if (isNoLocation(id)) {
      return addSite({
        key: `${owner}|0000`,
        person: pi,
        locationId: '0000',
        noLocation: true,
        name: NO_LOCATION_NAME,
        position: null,
        range: '',
        groupKey: NO_LOCATION_KEY,
      });
    }
    const at = sitePosition(d.latitude, d.longitude);
    const digits = digitsWithin(d.coordinateUncertainty);
    const position = at && (digits === null ? at : { ...at, digits });
    const name = (d.locationName ?? '').trim();
    const range = areas.get(id) ?? areaOf(d.deploymentGroups);
    return addSite({
      key: `${owner}|${id}|${name}|${position ? `${position.lat},${position.lon}` : ''}|${range}`,
      person: pi,
      locationId: id,
      noLocation: false,
      name,
      position,
      range,
      groupKey: locationGroupKey(id),
    });
  };

  people.forEach(({ code, name, bucket, rows, old }, pi) => {
    m.people.push({ key: code, name, bucket, old: old !== undefined });
    const uploadOf = new Map<string, { upload: number; site: number }>();
    for (const d of rows.deployments) {
      const site = deploymentSite(pi, d);
      sites[site].deployments++;
      uploadOf.set(d.deploymentID, { upload: m.uploads.push({ person: pi, id: d.deploymentID, site }) - 1, site });
    }
    const photoOf = new Map<string, number>();
    for (const media of rows.media) {
      const at = uploadOf.get(media.deploymentID)!;
      photoOf.set(
        media.mediaID,
        m.photos.push({
          person: pi,
          ...at,
          mediaID: media.mediaID,
          original: media.filePath,
          fileName: media.fileName ?? '',
          mimeType: media.fileMediatype,
          video: media.fileMediatype.startsWith('video/'),
          timestamp: media.timestamp,
          ...timeFields(parseLocalTimestamp(media.timestamp)),
          tagged: false,
          detections: NO_DETECTIONS,
          comments: media.mediaComments ?? '',
        }) - 1,
      );
    }
    rows.observations.forEach((o, row) => {
      const photo = photoOf.get(o.mediaID);
      if (photo === undefined) return;
      const p = m.photos[photo];
      p.tagged = true;
      addComment(p, o.observationComments);
      const named = nameSpecies(o);
      let si = speciesIndex.get(named.key);
      if (si === undefined) {
        si = m.species.push(named) - 1;
        speciesIndex.set(named.key, si);
      }
      const count = Number(o.count);
      const animals = named.observationType === 'human' ? 0 : count;
      const di = m.detections.push({ person: pi, photo, species: si, count, animals, row }) - 1;
      if (p.detections === NO_DETECTIONS) p.detections = [];
      p.detections.push(di);
    });
  });

  let first: string | null = null;
  let last: string | null = null;
  const sitePhotos = new Uint32Array(sites.length);
  for (const p of m.photos) {
    sitePhotos[p.site]++;
    if (p.date === null) continue;
    if (first === null || p.date < first) first = p.date;
    if (last === null || p.date > last) last = p.date;
    const site = sites[p.site];
    if (site.lastDay === null || p.day! > site.lastDay) site.lastDay = p.day;
  }
  showSpellings(sites, sitePhotos);
  return { ...m, dateSpan: first && last ? { first, last } : null, old };
}

/** Each location's ID as the spelling with the most photos; the uppercase one wins a tie. */
function showSpellings(sites: Site[], photos: Uint32Array): void {
  const counts = new Map<string, Map<string, number>>();
  sites.forEach((s, i) => {
    const ids = counts.get(s.groupKey) ?? new Map<string, number>();
    counts.set(s.groupKey, ids.set(s.locationId, (ids.get(s.locationId) ?? 0) + photos[i]));
  });
  const shown = new Map(
    [...counts].map(([key, ids]) => [key, [...ids].reduce((a, b) => (b[1] > a[1] || (b[1] === a[1] && b[0] === b[0].toUpperCase()) ? b : a))[0]]),
  );
  for (const s of sites) s.displayId = shown.get(s.groupKey)!;
}
