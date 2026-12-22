// What the views show, each derived from one `FilterResult`, so every count
// on the page agrees for the same filters.

import type { FilterResult } from './filters';
import { hexCenter, type SiteHexes } from './hex';
import { locationIdOf, locationKeyOf, type Model } from './model';
import type { Position } from './coords';
import { isSpecies } from './species';
import { formatTimestamp24 } from './time';

/** `interval`: the detection interval in minutes, 60 when not given. */
type Grouping = { separate: boolean; interval?: number };

export const DEFAULT_INTERVAL = 60;

/** The distinct named animals among species indexes: a person, an unknown animal or nothing at all is a tag, not a species. */
export function countSpecies(model: Model, species: Iterable<number>): number {
  let n = 0;
  for (const s of new Set(species)) if (isSpecies(model.species[s])) n++;
  return n;
}

/**
 * Camera-local dates with at least one photo, per location, over the camera
 * effort population: every photo the filters keep before species.
 */
function effortDays(model: Model, result: FilterResult, { separate }: Grouping): Map<string, Set<number>> {
  const days = new Map<string, Set<number>>();
  for (const i of result.effort) {
    const p = model.photos[i];
    if (p.day === null) continue;
    const key = locationKeyOf(model.sites[p.site], separate);
    let set = days.get(key);
    if (!set) days.set(key, (set = new Set()));
    set.add(p.day);
  }
  return days;
}

/** Animals and people: a tag that names something in the photo. Nothing, Ghost and Unknown don't. */
const identifies = (model: Model, species: number) => {
  const type = model.species[species].observationType;
  return type === 'animal' || type === 'human';
};

/** Per photo, whether a detection in view names an animal or a person. */
function identifiable(model: Model, result: FilterResult): Uint8Array {
  const marks = new Uint8Array(model.photos.length);
  for (const d of result.detections) {
    const det = model.detections[d];
    if (identifies(model, det.species)) marks[det.photo] = 1;
  }
  return marks;
}

const timeOrders = new WeakMap<Model, Uint32Array>();

/** Every photo index in camera-clock order, those with no readable time first. Sorted once per model. */
function photosInTime(model: Model): Uint32Array {
  let order = timeOrders.get(model);
  if (!order) {
    const clocks = Float64Array.from(model.photos, (p) => p.clock ?? -Infinity);
    order = Uint32Array.from(model.photos.keys()).sort((a, b) => clocks[a] - clocks[b]);
    timeOrders.set(model, order);
  }
  return order;
}

/** The last answer for each filter result, which the figures, the tables and the report all ask for. */
function oncePer<T>(make: (model: Model, result: FilterResult, grouping: Grouping) => T) {
  const last = new WeakMap<FilterResult, { separate: boolean; interval: number; made: T }>();
  return (model: Model, result: FilterResult, grouping: Grouping): T => {
    const { separate, interval = DEFAULT_INTERVAL } = grouping;
    const had = last.get(result);
    if (had?.separate === separate && had.interval === interval) return had.made;
    const made = make(model, result, grouping);
    last.set(result, { separate, interval, made });
    return made;
  };
}

/**
 * Independent detections per location and species. A location's photos of a
 * species, in camera-time order, are one detection while each follows the
 * one before by no more than `interval` minutes; a longer gap starts the next.
 * With 0, every photo counts. A photo whose time can't be read counts alone.
 */
export const independentDetections = oncePer((model, result, { separate, interval = DEFAULT_INTERVAL }): Map<string, Map<number, number>> => {
  const shown = new Uint8Array(model.detections.length);
  const inView = new Uint8Array(model.photos.length);
  for (const d of result.detections) {
    shown[d] = 1;
    inView[model.detections[d].photo] = 1;
  }
  const gap = interval * 60;
  const counts = new Map<string, Map<number, number>>();
  // Per location and species: the time of its last photo, and that photo.
  const lastTime = new Map<string, Map<number, number | null>>();
  const lastPhoto = new Map<string, Map<number, number>>();
  for (const i of photosInTime(model)) {
    if (!inView[i]) continue;
    const p = model.photos[i];
    const loc = locationKeyOf(model.sites[p.site], separate);
    let tally = counts.get(loc);
    if (!tally) {
      counts.set(loc, (tally = new Map()));
      lastTime.set(loc, new Map());
      lastPhoto.set(loc, new Map());
    }
    const times = lastTime.get(loc)!;
    const photos = lastPhoto.get(loc)!;
    for (const d of p.detections) {
      if (!shown[d]) continue;
      const species = model.detections[d].species;
      // The same species tagged twice on one photo is one photo of it.
      if (photos.get(species) === i) continue;
      const before = times.get(species);
      const starts = interval === 0 || p.clock === null || before == null || p.clock - before > gap;
      if (starts) tally.set(species, (tally.get(species) ?? 0) + 1);
      times.set(species, p.clock);
      photos.set(species, i);
    }
  }
  return counts;
});

/** Camera-local dates with a photo, added up over the locations, over the camera effort population. */
export function activeDays(model: Model, result: FilterResult, grouping: Grouping): number {
  let n = 0;
  for (const days of effortDays(model, result, grouping).values()) n += days.size;
  return n;
}

export type Totals = {
  /** Locations with matching photos. The Locations table also lists the cameras that ran and saw none. */
  locations: number;
  species: number;
  firstDate: string | null;
  lastDate: string | null;
};

/** The locations of the marked sites, and the named animals among the marked species. */
function countMarked(model: Model, sites: Uint8Array, species: Uint8Array, separate: boolean): Pick<Totals, 'locations' | 'species'> {
  const locations = new Set<string>();
  sites.forEach((on, i) => on && locations.add(locationKeyOf(model.sites[i], separate)));
  return { locations: locations.size, species: model.species.filter((s, i) => species[i] && isSpecies(s)).length };
}

/** The counts that need no detection interval or camera effort, in one light pass. */
export function totalsOf(model: Model, result: FilterResult, separate: boolean): Totals & { photos: number; tagged: number } {
  const sites = new Uint8Array(model.sites.length);
  const species = new Uint8Array(model.species.length);
  let tagged = 0;
  let firstDate: string | null = null;
  let lastDate: string | null = null;
  for (const i of result.photos) {
    const p = model.photos[i];
    sites[p.site] = 1;
    if (p.tagged) tagged++;
    if (p.date !== null) {
      if (firstDate === null || p.date < firstDate) firstDate = p.date;
      if (lastDate === null || p.date > lastDate) lastDate = p.date;
    }
  }
  for (const d of result.detections) species[model.detections[d].species] = 1;
  return { ...countMarked(model, sites, species, separate), photos: result.photos.length, tagged, firstDate, lastDate };
}

/** The same with nothing filtered, straight from the model. */
export function unfilteredTotals(model: Model, separate: boolean): Totals {
  const sites = new Uint8Array(model.sites.length);
  const species = new Uint8Array(model.species.length);
  for (const p of model.photos) sites[p.site] = 1;
  for (const d of model.detections) species[d.species] = 1;
  return { ...countMarked(model, sites, species, separate), firstDate: model.dateSpan?.first ?? null, lastDate: model.dateSpan?.last ?? null };
}

export type Summary = Totals & {
  photos: number;
  tagged: number;
  detections: number;
  /** Photos with a tag in view that names an animal or a person. */
  identifiable: number;
  independent: number;
  animals: number;
  /** Camera effort: counts every photo the filters keep before species. */
  activeDays: number;
  topSpecies: { species: number; detections: number }[];
  byPerson: { person: number; photos: number; tagged: number; detections: number }[];
};

export const summarize = oncePer((model, result, grouping): Summary => {
  const byPerson = model.people.map((_, person) => ({ person, photos: 0, tagged: 0, detections: 0 }));
  for (const i of result.photos) {
    const p = model.photos[i];
    byPerson[p.person].photos++;
    if (p.tagged) byPerson[p.person].tagged++;
  }
  const perSpecies = new Map<number, number>();
  let animals = 0;
  for (const d of result.detections) {
    const det = model.detections[d];
    perSpecies.set(det.species, (perSpecies.get(det.species) ?? 0) + 1);
    animals += det.animals;
    byPerson[det.person].detections++;
  }
  let independent = 0;
  for (const perSpecies of independentDetections(model, result, grouping).values()) for (const n of perSpecies.values()) independent += n;
  return {
    ...totalsOf(model, result, grouping.separate),
    detections: result.detections.length,
    identifiable: identifiable(model, result).reduce((n, x) => n + x, 0),
    independent,
    animals,
    activeDays: activeDays(model, result, grouping),
    topSpecies: [...perSpecies]
      .map(([species, detections]) => ({ species, detections }))
      .sort(
        (a, b) =>
          b.detections - a.detections || model.species[a.species].name.localeCompare(model.species[b.species].name),
      ),
    byPerson,
  };
});

export type LocationRow = {
  key: string;
  ids: string[];
  name: string;
  noLocation: boolean;
  people: number[];
  sites: number[];
  /** The position of the site photographed most recently; null for no location. */
  position: Position | null;
  range: string;
  photos: number;
  tagged: number;
  detections: number;
  /** Photos with a tag in view that names an animal or a person. */
  identifiable: number;
  independent: number;
  species: number;
  firstDate: string | null;
  lastDate: string | null;
  activeDays: number;
};

/**
 * One row per location with at least one photo in the camera-effort
 * population (every filter but species), so a camera that ran and saw none of
 * the species picked is still there, with its active days. Its
 * species-dependent columns then read 0.
 */
export function locationRows(model: Model, result: FilterResult, grouping: Grouping): LocationRow[] {
  type Tally = {
    sites: Set<number>;
    photos: number;
    tagged: number;
    detections: number;
    identifiable: number;
    species: Set<number>;
    first: string | null;
    last: string | null;
  };
  const tallies = new Map<string, Tally>();
  const tallyOf = (site: number) => {
    const key = locationKeyOf(model.sites[site], grouping.separate);
    let t = tallies.get(key);
    if (!t) {
      t = {
        sites: new Set(),
        photos: 0,
        tagged: 0,
        detections: 0,
        identifiable: 0,
        species: new Set(),
        first: null,
        last: null,
      };
      tallies.set(key, t);
    }
    t.sites.add(site);
    return t;
  };
  for (const i of result.effort) tallyOf(model.photos[i].site);
  const named = identifiable(model, result);
  for (const i of result.photos) {
    const p = model.photos[i];
    const t = tallyOf(p.site);
    t.photos++;
    if (p.tagged) t.tagged++;
    if (named[i]) t.identifiable++;
    if (p.date !== null) {
      if (t.first === null || p.date < t.first) t.first = p.date;
      if (t.last === null || p.date > t.last) t.last = p.date;
    }
  }
  for (const d of result.detections) {
    const det = model.detections[d];
    const t = tallyOf(model.photos[det.photo].site);
    t.detections++;
    t.species.add(det.species);
  }
  const days = effortDays(model, result, grouping);
  const independent = independentDetections(model, result, grouping);
  const lastDay = (site: number) => model.sites[site].lastDay ?? -Infinity;
  return [...tallies].map(([key, t]) => {
    const sites = [...t.sites];
    // A moved camera shows at the position it was photographed from last.
    const shown = model.sites[sites.reduce((best, s) => (lastDay(s) > lastDay(best) ? s : best))];
    return {
      key,
      ids: [...new Set(sites.map((s) => locationIdOf(model.sites[s], grouping.separate)))].sort(),
      name: shown.name,
      noLocation: shown.noLocation,
      people: [...new Set(sites.map((s) => model.sites[s].person))],
      sites,
      position: shown.position,
      range: shown.range,
      photos: t.photos,
      tagged: t.tagged,
      detections: t.detections,
      identifiable: t.identifiable,
      independent: [...(independent.get(key)?.values() ?? [])].reduce((n, x) => n + x, 0),
      species: countSpecies(model, t.species),
      firstDate: t.first,
      lastDate: t.last,
      activeDays: days.get(key)?.size ?? 0,
    };
  });
}

/** Locations with no photos under the filters go last, whatever the sort; each side keeps its order. */
export function matchingFirst(rows: LocationRow[]): LocationRow[] {
  const none = rows.filter((r) => r.photos === 0);
  return none.length ? [...rows.filter((r) => r.photos > 0), ...none] : rows;
}

export type SpeciesRow = {
  species: number;
  detections: number;
  independent: number;
  /** Percent of all independent detections in view. */
  independentShare: number;
  /** Independent detections per 100 active days in view; null with none. */
  per100: number | null;
  photos: number;
  animals: number;
  locations: number;
  firstDate: string | null;
  lastDate: string | null;
};

export function speciesRows(model: Model, result: FilterResult, grouping: Grouping): SpeciesRow[] {
  const rows = new Map<number, SpeciesRow & { photoSet: Set<number>; locationSet: Set<string> }>();
  for (const d of result.detections) {
    const det = model.detections[d];
    let row = rows.get(det.species);
    if (!row) {
      row = {
        species: det.species,
        detections: 0,
        independent: 0,
        independentShare: 0,
        per100: null,
        photos: 0,
        animals: 0,
        locations: 0,
        firstDate: null,
        lastDate: null,
        photoSet: new Set(),
        locationSet: new Set(),
      };
      rows.set(det.species, row);
    }
    const photo = model.photos[det.photo];
    row.detections++;
    row.animals += det.animals;
    row.photoSet.add(det.photo);
    row.locationSet.add(locationKeyOf(model.sites[photo.site], grouping.separate));
    if (photo.date !== null) {
      if (row.firstDate === null || photo.date < row.firstDate) row.firstDate = photo.date;
      if (row.lastDate === null || photo.date > row.lastDate) row.lastDate = photo.date;
    }
  }
  for (const perSpecies of independentDetections(model, result, grouping).values()) {
    for (const [species, n] of perSpecies) rows.get(species)!.independent += n;
  }
  const total = [...rows.values()].reduce((n, r) => n + r.independent, 0);
  const days = activeDays(model, result, grouping);
  const tenth = (x: number) => Math.round(x * 10) / 10;
  return [...rows.values()]
    .map(({ photoSet, locationSet, ...row }) => ({
      ...row,
      independentShare: total ? tenth((row.independent / total) * 100) : 0,
      per100: days ? tenth((row.independent / days) * 100) : null,
      photos: photoSet.size,
      locations: locationSet.size,
    }))
    .sort((a, b) => b.detections - a.detections);
}

export type PhotoRow = {
  photo: number;
  fileName: string;
  /** 24-hour camera-local time as stored. */
  time: string;
  date: string | null;
  /** Common names of the species shown on this photo, without removed or corrected-away ones. */
  species: string;
  scientificNames: string;
  /** Counted across the species shown. */
  count: number;
  locationId: string;
  locationName: string;
  person: string;
  tagged: boolean;
  video: boolean;
};

/** One row per photo, its species joined. `detections` limits the species to those in view. */
export function photoRows(model: Model, photos: number[], detections?: number[], grouping: Grouping = { separate: false }): PhotoRow[] {
  // Built for hundreds of thousands of photos: a mark per detection rather
  // than a set, and no set per row for the one or two species most photos have.
  let shown: Uint8Array | null = null;
  if (detections) {
    shown = new Uint8Array(model.detections.length);
    for (const d of detections) shown[d] = 1;
  }
  const people = model.people.map((c) => c.name);
  return photos.map((i) => {
    const p = model.photos[i];
    const site = model.sites[p.site];
    let species = '';
    let scientificNames = '';
    let count = 0;
    // Lists of the names, made only for a photo with a second detection in view.
    let names: string[] | null = null;
    let scientific: string[] = [];
    let first = true;
    for (const d of p.detections) {
      if (shown && !shown[d]) continue;
      const det = model.detections[d];
      const sp = model.species[det.species];
      count += det.count;
      if (first) {
        first = false;
        species = sp.name;
        scientificNames = sp.scientificName;
        continue;
      }
      if (!names) {
        names = [species];
        scientific = scientificNames ? [scientificNames] : [];
      }
      if (!names.includes(sp.name)) names.push(sp.name);
      if (sp.scientificName && !scientific.includes(sp.scientificName)) scientific.push(sp.scientificName);
    }
    if (names) {
      species = names.join(', ');
      scientificNames = scientific.join(', ');
    }
    return {
      photo: i,
      fileName: p.fileName,
      time: formatTimestamp24(p.timestamp),
      date: p.date,
      species,
      scientificNames,
      count,
      locationId: locationIdOf(site, grouping.separate),
      locationName: site.name,
      person: people[p.person],
      tagged: p.tagged,
      video: p.video,
    };
  });
}

export type DetectionRow = {
  detection: number;
  photo: number;
  fileName: string;
  /** The photo's 24-hour camera-local time as stored. */
  time: string;
  date: string | null;
  species: string;
  scientificName: string;
  count: number;
  locationId: string;
  locationName: string;
  person: string;
};

/** One row per species tag. */
export function detectionRows(model: Model, detections: number[], grouping: Grouping = { separate: false }): DetectionRow[] {
  return detections.map((d) => {
    const det = model.detections[d];
    const p = model.photos[det.photo];
    const site = model.sites[p.site];
    const species = model.species[det.species];
    return {
      detection: d,
      photo: det.photo,
      fileName: p.fileName,
      time: formatTimestamp24(p.timestamp),
      date: p.date,
      species: species.name,
      scientificName: species.scientificName,
      count: det.count,
      locationId: locationIdOf(site, grouping.separate),
      locationName: site.name,
      person: model.people[p.person].name,
    };
  });
}

export type HexBin = {
  hex: string;
  center: Position;
  sites: number[];
  locationIds: string[];
  locationNames: string[];
  photos: number;
  tagged: number;
  /** Distinct named animals among the detections in view. */
  richness: number;
};

/** Photos in view per hex cell. Sites without a position (and no-location photos) have no cell. */
export function hexBins(model: Model, result: FilterResult, hexes: SiteHexes): HexBin[] {
  const bins = new Map<string, HexBin & { speciesSet: Set<number> }>();
  const binOf = (site: number) => {
    const s = model.sites[site];
    const hex = hexes.cells[site];
    if (!hex) return null;
    let bin = bins.get(hex);
    if (!bin) {
      bin = {
        hex,
        center: hexCenter(hexes.grid, hex),
        sites: [],
        locationIds: [],
        locationNames: [],
        photos: 0,
        tagged: 0,
        richness: 0,
        speciesSet: new Set(),
      };
      bins.set(hex, bin);
    }
    if (!bin.sites.includes(site)) {
      bin.sites.push(site);
      bin.locationIds.push(s.locationId);
      bin.locationNames.push(s.name);
    }
    return bin;
  };
  for (const i of result.photos) {
    const p = model.photos[i];
    const bin = binOf(p.site);
    if (!bin) continue;
    bin.photos++;
    if (p.tagged) bin.tagged++;
  }
  for (const d of result.detections) {
    const det = model.detections[d];
    binOf(model.photos[det.photo].site)?.speciesSet.add(det.species);
  }
  return [...bins.values()].map(({ speciesSet, ...bin }) => ({ ...bin, richness: countSpecies(model, speciesSet) }));
}
