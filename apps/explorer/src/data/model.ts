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
import { dateOf, parseLocalTimestamp } from './time';

export const NO_LOCATION_NAME = 'No location set';
/** What the empty range is called: that of a site with no area, and of photos with no location. */
export const NO_RANGE_NAME = 'No range';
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

/**
 * A text per photo, all in one string cut where each ends. Copying a list of half a million texts to the
 * page, or in and out of this computer's storage, takes them one by one; this goes in one piece.
 */
export type Texts = { all: string; ends: Uint32Array };

export const textAt = ({ all, ends }: Texts, i: number): string => all.slice(i && ends[i - 1], ends[i]);

/** The `day` of a photo whose timestamp doesn't parse. */
export const NO_DAY = -(2 ** 31);

/**
 * Every photo, a column per field: photo `i` is entry `i` of each. Walked and copied in a fraction of the
 * time an object per photo takes. `photoAt` gives one photo whole.
 */
export type Photos = {
  length: number;
  person: Uint32Array;
  upload: Uint32Array;
  site: Uint32Array;
  /** 1 for a video. */
  video: Uint8Array;
  /** 1 for a photo with a tag. */
  tagged: Uint8Array;
  /** Camera-local date as days since 1970-01-01 (`dateOf`), or `NO_DAY`. */
  day: Int32Array;
  /** Camera-local year, or 0 when the timestamp doesn't parse. */
  year: Uint16Array;
  /** 1-12, or 0 when the timestamp doesn't parse. */
  month: Uint8Array;
  /** 0-23, or -1 when the timestamp has no time. */
  hour: Int8Array;
  /** Sort key in camera-clock order, or NaN when the timestamp doesn't parse. */
  timeKey: Float64Array;
  /** Seconds on the camera's wall clock, or NaN when the timestamp doesn't parse. */
  clock: Float64Array;
  /** Every photo in camera-clock order, those with no readable time first. */
  inTime: Uint32Array;
  /** Photo `i`'s detections are `own[ownFrom[i]]` up to, and without, `own[ownFrom[i + 1]]`. */
  ownFrom: Uint32Array;
  own: Uint32Array;
  mediaID: Texts;
  /** The stored original's key in its owner's bucket. */
  original: Texts;
  fileName: Texts;
  mimeType: Texts;
  timestamp: Texts;
  /** What people wrote on the photo and its tags, each once. */
  comments: Texts;
};

/** Every tag on every photo, a column per field. */
export type Detections = {
  length: number;
  photo: Uint32Array;
  species: Uint32Array;
  count: Float64Array;
  /** Its count, people left out. */
  animals: Float64Array;
  /** Its line in its person's observations. */
  row: Uint32Array;
};

export type Model = {
  people: PersonInfo[];
  uploads: Upload[];
  sites: Site[];
  species: SpeciesName[];
  photos: Photos;
  detections: Detections;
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

/** One photo, for what shows or saves a few of them. */
export function photoAt({ photos }: Model, i: number) {
  return {
    person: photos.person[i],
    upload: photos.upload[i],
    site: photos.site[i],
    mediaID: textAt(photos.mediaID, i),
    original: textAt(photos.original, i),
    fileName: textAt(photos.fileName, i),
    mimeType: textAt(photos.mimeType, i),
    video: photos.video[i] === 1,
    timestamp: textAt(photos.timestamp, i),
    /** Camera-local date, or null when the timestamp doesn't parse. */
    date: photos.day[i] === NO_DAY ? null : dateOf(photos.day[i]),
    tagged: photos.tagged[i] === 1,
    detections: [...photos.own.subarray(photos.ownFrom[i], photos.ownFrom[i + 1])],
    comments: textAt(photos.comments, i),
  };
}
export type Photo = ReturnType<typeof photoAt>;

function textsOf(texts: string[]): Texts {
  const ends = new Uint32Array(texts.length);
  let at = 0;
  for (let i = 0; i < texts.length; i++) ends[i] = at += texts[i].length;
  return { all: texts.join(''), ends };
}

const withComment = (comments: string, text = '') => (!text || comments.split(' · ').includes(text) ? comments : comments ? `${comments} · ${text}` : text);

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
  const m: Pick<Model, 'people' | 'uploads' | 'species'> = { people: [], uploads: [], species: [] };
  const length = people.reduce((n, { rows }) => n + rows.media.length, 0);
  const photos = {
    length,
    person: new Uint32Array(length),
    upload: new Uint32Array(length),
    site: new Uint32Array(length),
    video: new Uint8Array(length),
    tagged: new Uint8Array(length),
    day: new Int32Array(length).fill(NO_DAY),
    year: new Uint16Array(length),
    month: new Uint8Array(length),
    hour: new Int8Array(length).fill(-1),
    timeKey: new Float64Array(length).fill(NaN),
    clock: new Float64Array(length).fill(NaN),
    ownFrom: new Uint32Array(length + 1),
  };
  const texts = { mediaID: [] as string[], original: [] as string[], fileName: [] as string[], mimeType: [] as string[], timestamp: [] as string[], comments: [] as string[] };
  // As many as there can be: a tag of a photo that isn't there is left out.
  const tags = people.reduce((n, { rows }) => n + rows.observations.length, 0);
  const detections = { photo: new Uint32Array(tags), species: new Uint32Array(tags), count: new Float64Array(tags), animals: new Float64Array(tags), row: new Uint32Array(tags) };
  let i = 0;
  let d = 0;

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
    for (const deployment of rows.deployments) {
      const site = deploymentSite(pi, deployment);
      sites[site].deployments++;
      uploadOf.set(deployment.deploymentID, { upload: m.uploads.push({ person: pi, id: deployment.deploymentID, site }) - 1, site });
    }
    const photoOf = new Map<string, number>();
    for (const media of rows.media) {
      const { upload, site } = uploadOf.get(media.deploymentID)!;
      photoOf.set(media.mediaID, i);
      photos.person[i] = pi;
      photos.upload[i] = upload;
      photos.site[i] = site;
      photos.video[i] = Number(media.fileMediatype.startsWith('video/'));
      const time = parseLocalTimestamp(media.timestamp);
      if (time) {
        photos.day[i] = time.day;
        photos.year[i] = time.year;
        photos.month[i] = time.month;
        photos.hour[i] = time.hour ?? -1;
        photos.timeKey[i] = time.key;
        photos.clock[i] = time.clock;
      }
      texts.mediaID.push(media.mediaID);
      texts.original.push(media.filePath);
      texts.fileName.push(media.fileName ?? '');
      texts.mimeType.push(media.fileMediatype);
      texts.timestamp.push(media.timestamp);
      texts.comments.push(media.mediaComments ?? '');
      i++;
    }
    rows.observations.forEach((o, row) => {
      const photo = photoOf.get(o.mediaID);
      if (photo === undefined) return;
      photos.tagged[photo] = 1;
      photos.ownFrom[photo + 1]++;
      texts.comments[photo] = withComment(texts.comments[photo], o.observationComments);
      const named = nameSpecies(o);
      let si = speciesIndex.get(named.key);
      if (si === undefined) {
        si = m.species.push(named) - 1;
        speciesIndex.set(named.key, si);
      }
      detections.photo[d] = photo;
      detections.species[d] = si;
      detections.count[d] = Number(o.count);
      detections.animals[d] = named.observationType === 'human' ? 0 : detections.count[d];
      detections.row[d] = row;
      d++;
    });
  });

  // Each photo's detections side by side, in their own order.
  for (let p = 0; p < length; p++) photos.ownFrom[p + 1] += photos.ownFrom[p];
  const own = new Uint32Array(d);
  const next = photos.ownFrom.slice();
  for (let k = 0; k < d; k++) own[next[detections.photo[k]]++] = k;

  let first = Infinity;
  let last = -Infinity;
  const sitePhotos = new Uint32Array(sites.length);
  for (let p = 0; p < length; p++) {
    const site = sites[photos.site[p]];
    sitePhotos[photos.site[p]]++;
    const day = photos.day[p];
    if (day === NO_DAY) continue;
    if (day < first) first = day;
    if (day > last) last = day;
    if (site.lastDay === null || day > site.lastDay) site.lastDay = day;
  }
  showSpellings(sites, sitePhotos);
  const clocks = photos.clock.map((clock) => (Number.isNaN(clock) ? -Infinity : clock));
  return {
    ...m,
    sites,
    photos: {
      ...photos,
      own,
      inTime: new Uint32Array(length).map((_, p) => p).sort((a, b) => clocks[a] - clocks[b]),
      mediaID: textsOf(texts.mediaID),
      original: textsOf(texts.original),
      fileName: textsOf(texts.fileName),
      mimeType: textsOf(texts.mimeType),
      timestamp: textsOf(texts.timestamp),
      comments: textsOf(texts.comments),
    },
    detections: {
      length: d,
      photo: detections.photo.slice(0, d),
      species: detections.species.slice(0, d),
      count: detections.count.slice(0, d),
      animals: detections.animals.slice(0, d),
      row: detections.row.slice(0, d),
    },
    dateSpan: first <= last ? { first: dateOf(first), last: dateOf(last) } : null,
    old,
  };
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
