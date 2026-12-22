// What the views show, each derived from one `FilterResult`, so every count
// on the page agrees for the same filters.

import type { FilterResult } from './filters';
import { hexCenter, type SiteHexes } from './hex';
import { NO_DAY, locationIdOf, locationKeyOf, textAt, type Model } from './model';
import type { Position } from './coords';
import { isSpecies } from './species';
import { dateOf, formatTimestamp24, spanOf } from './time';

/** `interval`: the detection interval in minutes, 60 when not given. */
type Grouping = { separate: boolean; interval?: number };

export const DEFAULT_INTERVAL = 60;

/** The distinct named animals among species indexes: a person, an unknown animal or nothing at all is a tag, not a species. */
export function countSpecies(model: Model, species: Iterable<number>): number {
  let n = 0;
  for (const s of new Set(species)) if (isSpecies(model.species[s])) n++;
  return n;
}

/** What `make` gives, made once per model for locations grouped and once for them separate. */
function oncePerGrouping<T>(make: (model: Model, separate: boolean) => T) {
  const made = new WeakMap<Model, { grouped?: T; separate?: T }>();
  return (model: Model, separate: boolean): T => {
    let both = made.get(model);
    if (!both) made.set(model, (both = {}));
    return (both[separate ? 'separate' : 'grouped'] ??= make(model, separate));
  };
}

/** The locations, numbered: each one's key, and each site's location. */
const locationsOf = oncePerGrouping((model, separate) => {
  const numbers = new Map<string, number>();
  const of = Uint32Array.from(model.sites, (site) => {
    const key = locationKeyOf(site, separate);
    if (!numbers.has(key)) numbers.set(key, numbers.size);
    return numbers.get(key)!;
  });
  return { keys: [...numbers.keys()], of };
});

/**
 * The camera days, numbered: a location's camera-local dates with at least one photo. Each photo's, or -1
 * for a photo with no readable date, and each one's location.
 */
const cameraDays = oncePerGrouping((model, separate) => {
  const { length, site, day } = model.photos;
  const locations = locationsOf(model, separate);
  const numbers = locations.keys.map(() => new Map<number, number>());
  const of = new Int32Array(length).fill(-1);
  const location: number[] = [];
  for (let i = 0; i < length; i++) {
    if (day[i] === NO_DAY) continue;
    const l = locations.of[site[i]];
    let n = numbers[l].get(day[i]);
    if (n === undefined) numbers[l].set(day[i], (n = location.push(l) - 1));
    of[i] = n;
  }
  return { of, location };
});

/** Animals and people: a tag that names something in the photo. Nothing, Ghost and Unknown don't. */
const identifies = (model: Model, species: number) => {
  const type = model.species[species].observationType;
  return type === 'animal' || type === 'human';
};

/** Per photo, whether a detection in view names an animal or a person. */
function identifiable(model: Model, result: FilterResult): Uint8Array {
  const marks = new Uint8Array(model.photos.length);
  const { photo, species } = model.detections;
  const names = model.species.map((_, s) => identifies(model, s));
  for (const d of result.detections) if (names[species[d]]) marks[photo[d]] = 1;
  return marks;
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

/** Camera days per location (`locationsOf`), over the camera effort population: every photo the filters keep before species. */
const effortDays = oncePer((model, result, { separate }): Uint32Array => {
  const { of, location } = cameraDays(model, separate);
  const days = new Uint32Array(locationsOf(model, separate).keys.length);
  const seen = new Uint8Array(location.length);
  for (const i of result.effort) {
    const n = of[i];
    if (n < 0 || seen[n]) continue;
    seen[n] = 1;
    days[location[n]]++;
  }
  return days;
});

/**
 * Independent detections per location and species. A location's photos of a
 * species, in camera-time order, are one detection while each follows the
 * one before by no more than `interval` minutes; a longer gap starts the next.
 * With 0, every photo counts. A photo whose time can't be read counts alone.
 * Those of species `s` at location `l` (`locationsOf`) are at `l * species + s`.
 */
const independentCounts = oncePer((model, result, { separate, interval = DEFAULT_INTERVAL }): Uint32Array => {
  const { site, clock, inTime, own, ownFrom } = model.photos;
  const { photo, species } = model.detections;
  const shown = new Uint8Array(model.detections.length);
  const inView = new Uint8Array(model.photos.length);
  for (const d of result.detections) {
    shown[d] = 1;
    inView[photo[d]] = 1;
  }
  const gap = interval * 60;
  const locations = locationsOf(model, separate);
  const counts = new Uint32Array(locations.keys.length * model.species.length);
  // Per location and species: the time of its last photo, and that photo.
  const lastTime = new Float64Array(counts.length).fill(NaN);
  const lastPhoto = new Int32Array(counts.length).fill(-1);
  for (const i of inTime) {
    if (!inView[i]) continue;
    const at = locations.of[site[i]] * model.species.length;
    for (let k = ownFrom[i]; k < ownFrom[i + 1]; k++) {
      if (!shown[own[k]]) continue;
      const n = at + species[own[k]];
      // The same species tagged twice on one photo is one photo of it.
      if (lastPhoto[n] === i) continue;
      // Not `> gap`: with no time here or before, it is NaN, which starts a new one too.
      if (interval === 0 || !(clock[i] - lastTime[n] <= gap)) counts[n]++;
      lastTime[n] = clock[i];
      lastPhoto[n] = i;
    }
  }
  return counts;
});

/** The independent detections by location key, then species. */
export function independentDetections(model: Model, result: FilterResult, grouping: Grouping): Map<string, Map<number, number>> {
  const counts = independentCounts(model, result, grouping);
  const perLocation = new Map<string, Map<number, number>>();
  locationsOf(model, grouping.separate).keys.forEach((key, l) => {
    const perSpecies = new Map<number, number>();
    model.species.forEach((_, s) => {
      const n = counts[l * model.species.length + s];
      if (n) perSpecies.set(s, n);
    });
    if (perSpecies.size) perLocation.set(key, perSpecies);
  });
  return perLocation;
}

/** Camera-local dates with a photo, added up over the locations, over the camera effort population. */
export const activeDays = (model: Model, result: FilterResult, grouping: Grouping): number => effortDays(model, result, grouping).reduce((n, days) => n + days, 0);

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
  const { site, day, tagged: isTagged } = model.photos;
  const sites = new Uint8Array(model.sites.length);
  const species = new Uint8Array(model.species.length);
  let tagged = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const i of result.photos) {
    sites[site[i]] = 1;
    tagged += isTagged[i];
    if (day[i] === NO_DAY) continue;
    if (day[i] < first) first = day[i];
    if (day[i] > last) last = day[i];
  }
  for (const d of result.detections) species[model.detections.species[d]] = 1;
  const [firstDate, lastDate] = spanOf(first, last);
  return { ...countMarked(model, sites, species, separate), photos: result.photos.length, tagged, firstDate, lastDate };
}

/** The same with nothing filtered, straight from the model. */
export function unfilteredTotals(model: Model, separate: boolean): Totals {
  const sites = new Uint8Array(model.sites.length);
  const species = new Uint8Array(model.species.length);
  for (const site of model.photos.site) sites[site] = 1;
  for (const s of model.detections.species) species[s] = 1;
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
  const { photos, detections } = model;
  for (const i of result.photos) {
    const of = byPerson[photos.person[i]];
    of.photos++;
    of.tagged += photos.tagged[i];
  }
  const perSpecies = new Map<number, number>();
  let animals = 0;
  for (const d of result.detections) {
    const species = detections.species[d];
    perSpecies.set(species, (perSpecies.get(species) ?? 0) + 1);
    animals += detections.animals[d];
    byPerson[photos.person[detections.photo[d]]].detections++;
  }
  return {
    ...totalsOf(model, result, grouping.separate),
    detections: result.detections.length,
    identifiable: identifiable(model, result).reduce((n, x) => n + x, 0),
    independent: independentCounts(model, result, grouping).reduce((n, x) => n + x, 0),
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
  const { photos, detections } = model;
  const locations = locationsOf(model, grouping.separate);
  const tallies = locations.keys.map(() => ({ sites: [] as number[], photos: 0, tagged: 0, detections: 0, identifiable: 0, first: Infinity, last: -Infinity }));
  const species = new Uint8Array(locations.keys.length * model.species.length);
  // The locations and their sites, in the order their first photo comes.
  const order: number[] = [];
  const seen = new Uint8Array(model.sites.length);
  for (const i of result.effort) {
    const site = photos.site[i];
    if (seen[site]) continue;
    seen[site] = 1;
    const l = locations.of[site];
    if (!tallies[l].sites.length) order.push(l);
    tallies[l].sites.push(site);
  }
  const named = identifiable(model, result);
  for (const i of result.photos) {
    const t = tallies[locations.of[photos.site[i]]];
    t.photos++;
    t.tagged += photos.tagged[i];
    t.identifiable += named[i];
    const day = photos.day[i];
    if (day === NO_DAY) continue;
    if (day < t.first) t.first = day;
    if (day > t.last) t.last = day;
  }
  for (const d of result.detections) {
    const l = locations.of[photos.site[detections.photo[d]]];
    tallies[l].detections++;
    species[l * model.species.length + detections.species[d]] = 1;
  }
  const days = effortDays(model, result, grouping);
  const independent = independentCounts(model, result, grouping);
  const lastDay = (site: number) => model.sites[site].lastDay ?? -Infinity;
  return order.map((l) => {
    const t = tallies[l];
    // A moved camera shows at the position it was photographed from last.
    const shown = model.sites[t.sites.reduce((best, s) => (lastDay(s) > lastDay(best) ? s : best))];
    const at = l * model.species.length;
    const [firstDate, lastDate] = spanOf(t.first, t.last);
    return {
      key: locations.keys[l],
      ids: [...new Set(t.sites.map((s) => locationIdOf(model.sites[s], grouping.separate)))].sort(),
      name: shown.name,
      noLocation: shown.noLocation,
      people: [...new Set(t.sites.map((s) => model.sites[s].person))],
      sites: t.sites,
      position: shown.position,
      range: shown.range,
      photos: t.photos,
      tagged: t.tagged,
      detections: t.detections,
      identifiable: t.identifiable,
      independent: independent.subarray(at, at + model.species.length).reduce((n, x) => n + x, 0),
      species: model.species.filter((s, i) => species[at + i] && isSpecies(s)).length,
      firstDate,
      lastDate,
      activeDays: days[l],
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
  const { photos, detections } = model;
  const locations = locationsOf(model, grouping.separate);
  const kinds = model.species.length;
  const tallies = model.species.map(() => ({ detections: 0, animals: 0, photos: 0, lastPhoto: -1, locations: 0, first: Infinity, last: -Infinity }));
  const at = new Uint8Array(locations.keys.length * kinds);
  // The species, in the order their first detection comes.
  const order: number[] = [];
  for (const d of result.detections) {
    const s = detections.species[d];
    const photo = detections.photo[d];
    const t = tallies[s];
    if (!t.detections) order.push(s);
    t.detections++;
    t.animals += detections.animals[d];
    // A photo's detections come one after the other.
    if (t.lastPhoto === photo) continue;
    t.lastPhoto = photo;
    t.photos++;
    const place = locations.of[photos.site[photo]] * kinds + s;
    if (!at[place]) t.locations++;
    at[place] = 1;
    const day = photos.day[photo];
    if (day === NO_DAY) continue;
    if (day < t.first) t.first = day;
    if (day > t.last) t.last = day;
  }
  const independent = new Array<number>(kinds).fill(0);
  independentCounts(model, result, grouping).forEach((n, i) => (independent[i % kinds] += n));
  const total = independent.reduce((n, x) => n + x, 0);
  const days = activeDays(model, result, grouping);
  const tenth = (x: number) => Math.round(x * 10) / 10;
  return order
    .map((s) => {
      const t = tallies[s];
      const [firstDate, lastDate] = spanOf(t.first, t.last);
      return {
        species: s,
        detections: t.detections,
        independent: independent[s],
        independentShare: total ? tenth((independent[s] / total) * 100) : 0,
        per100: days ? tenth((independent[s] / days) * 100) : null,
        photos: t.photos,
        animals: t.animals,
        locations: t.locations,
        firstDate,
        lastDate,
      };
    })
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
  const { photos: all, detections: tags } = model;
  return photos.map((i) => {
    const site = model.sites[all.site[i]];
    let species = '';
    let scientificNames = '';
    let count = 0;
    // Lists of the names, made only for a photo with a second detection in view.
    let names: string[] | null = null;
    let scientific: string[] = [];
    let first = true;
    for (let k = all.ownFrom[i]; k < all.ownFrom[i + 1]; k++) {
      const d = all.own[k];
      if (shown && !shown[d]) continue;
      const sp = model.species[tags.species[d]];
      count += tags.count[d];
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
      fileName: textAt(all.fileName, i),
      time: formatTimestamp24(textAt(all.timestamp, i)),
      date: all.day[i] === NO_DAY ? null : dateOf(all.day[i]),
      species,
      scientificNames,
      count,
      locationId: locationIdOf(site, grouping.separate),
      locationName: site.name,
      person: people[all.person[i]],
      tagged: all.tagged[i] === 1,
      video: all.video[i] === 1,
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
  const { photos, detections: tags } = model;
  return detections.map((d) => {
    const i = tags.photo[d];
    const site = model.sites[photos.site[i]];
    const species = model.species[tags.species[d]];
    return {
      detection: d,
      photo: i,
      fileName: textAt(photos.fileName, i),
      time: formatTimestamp24(textAt(photos.timestamp, i)),
      date: photos.day[i] === NO_DAY ? null : dateOf(photos.day[i]),
      species: species.name,
      scientificName: species.scientificName,
      count: tags.count[d],
      locationId: locationIdOf(site, grouping.separate),
      locationName: site.name,
      person: model.people[photos.person[i]].name,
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
  const { photos, detections } = model;
  for (const i of result.photos) {
    const bin = binOf(photos.site[i]);
    if (!bin) continue;
    bin.photos++;
    bin.tagged += photos.tagged[i];
  }
  for (const d of result.detections) binOf(photos.site[detections.photo[d]])?.speciesSet.add(detections.species[d]);
  return [...bins.values()].map(({ speciesSet, ...bin }) => ({ ...bin, richness: countSpecies(model, speciesSet) }));
}
