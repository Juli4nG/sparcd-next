// One filter state and one pure function over it. Every view (map, summary,
// effort strip, tables, charts, export) derives from `applyFilters`' result.
//
// Location filters (people, locations, area, range)
// test the photo's site; time filters test the photo's camera-local
// timestamp; the species filter tests its detections. An active filter on a
// value a photo lacks (no position, no timestamp) leaves it out.
//
// The list pickers (people, species, locations, ranges) start
// with every item ticked. Their state is what is unticked, so an empty list
// is no filter and an item new to the open people starts ticked. "No
// location set" is an item of the ranges, with the empty key: the
// only site without a range is the no-location one.

import { dayNumber, spanOf } from './time';
import { NO_DAY, type Model, type Site } from './model';

export type PhotoTag = 'all' | 'tagged' | 'untagged';

/** A list picker's unticked items. */
export type ListFilter = { hidden: string[] };
/** Unticked species, and whether the "Untagged photos" row is unticked too. */
export type SpeciesFilter = ListFilter & { hideUntagged: boolean };

export type FilterState = {
  /** Person keys. Applies only while more than one person is open. */
  people: ListFilter;
  species: SpeciesFilter;
  /** Site keys of the sites that have photos (`photoSites`). */
  locations: ListFilter;
  /**
   * Site keys the map's hex clicks, rectangles and site clicks took in. Kept
   * as sites, not cells, so it survives a grid change when the display
   * precision changes.
   */
  area: string[];
  /** Inclusive camera-local dates, `YYYY-MM-DD`. */
  dateFrom: string | null;
  dateTo: string | null;
  years: number[];
  months: number[]; // 1-12
  /** Inclusive hours 0-23; `[22, 4]` wraps past midnight. */
  hours: [number, number] | null;
  ranges: ListFilter;
  /** Which photos the Photos view lists. A view setting: the filter count ignores it, and Reset clears it. */
  photoTag: PhotoTag;
};

const ALL: ListFilter = { hidden: [] };
const ALL_SPECIES: SpeciesFilter = { hidden: [], hideUntagged: false };

export const NO_FILTERS: FilterState = {
  people: ALL,
  species: ALL_SPECIES,
  locations: ALL,
  area: [],
  dateFrom: null,
  dateTo: null,
  years: [],
  months: [],
  hours: null,
  ranges: ALL,
  photoTag: 'all',
};

/** The groups a filter button clears with its ×. */
export type FilterDimension = 'people' | 'species' | 'locations' | 'area' | 'dates' | 'ranges';
/** The filters picked from a list of ticked items. */
export type ListDimension = 'people' | 'species' | 'locations' | 'ranges';

export function clearFilter(state: FilterState, dimension: FilterDimension): FilterState {
  switch (dimension) {
    case 'people':
      return { ...state, people: ALL };
    case 'species':
      return { ...state, species: ALL_SPECIES };
    case 'locations':
      return { ...state, locations: ALL };
    case 'area':
      return { ...state, area: [] };
    case 'dates':
      return { ...state, dateFrom: null, dateTo: null, years: [], months: [], hours: null };
    case 'ranges':
      return { ...state, ranges: ALL };
  }
}

export function activeFilters(state: FilterState): FilterDimension[] {
  const active: FilterDimension[] = [];
  if (state.people.hidden.length) active.push('people');
  if (state.species.hidden.length || state.species.hideUntagged) active.push('species');
  if (state.locations.hidden.length) active.push('locations');
  if (state.area.length) active.push('area');
  if (state.dateFrom || state.dateTo || state.years.length || state.months.length || state.hours) active.push('dates');
  if (state.ranges.hidden.length) active.push('ranges');
  return active;
}

export const isFiltered = (state: FilterState): boolean => activeFilters(state).length > 0;

/** Whether Reset has anything to clear: a filter, or the Photos view's tag switch. */
export const canReset = (state: FilterState): boolean => isFiltered(state) || state.photoTag !== 'all';

/** Clear every filter and the tag switch. `undo` is the state to put back. */
export function resetFilters(state: FilterState): { state: FilterState; undo: FilterState } {
  return { state: NO_FILTERS, undo: state };
}

// --- The list pickers ---------------------------------------------------------

const photoSiteCache = new WeakMap<Model, Site[]>();

/** Sites with at least one photo: the items the Locations filter lists. */
export function photoSites(model: Model): Site[] {
  let sites = photoSiteCache.get(model);
  if (!sites) {
    const used = new Uint8Array(model.sites.length);
    for (const site of model.photos.site) used[site] = 1;
    sites = model.sites.filter((_, i) => used[i]);
    photoSiteCache.set(model, sites);
  }
  return sites;
}

/** The keys of every item a list filter can untick. */
export function listKeys(model: Model, dim: ListDimension): string[] {
  switch (dim) {
    case 'people':
      return model.people.map((c) => c.key);
    case 'species':
      return model.species.map((s) => s.key);
    case 'locations':
      return photoSites(model).map((s) => s.key);
    case 'ranges': {
      const named = [...new Set(model.sites.map((s) => s.range).filter(Boolean))].sort();
      return photoSites(model).some((s) => !s.range) ? [...named, ''] : named;
    }
  }
}

/** Tick (`on`) or untick `keys`. */
export function tick<F extends ListFilter>(f: F, keys: string[], on: boolean): F {
  const hidden = new Set(f.hidden);
  for (const k of keys) {
    if (on) hidden.delete(k);
    else hidden.add(k);
  }
  return { ...f, hidden: [...hidden] };
}

/** `keys` ticked and every other item of `all` unticked. */
export function only(all: string[], keys: string[]): ListFilter {
  const keep = new Set(keys);
  return { hidden: all.filter((k) => !keep.has(k)) };
}

/** Tick or untick species, and the "Untagged photos" row with them when `untagged`. */
export function tickSpecies(f: SpeciesFilter, keys: string[], untagged: boolean, on: boolean): SpeciesFilter {
  return { ...tick(f, keys, on), hideUntagged: untagged ? !on : f.hideUntagged };
}

/** Only these species ticked, and "Untagged photos" only when `untagged`. */
export function onlySpecies(model: Model, keys: string[], untagged = false): SpeciesFilter {
  return { ...only(listKeys(model, 'species'), keys), hideUntagged: !untagged };
}

/** Only the sites `keys` name, by site key or by location key. */
export function onlyLocations(model: Model, keys: string[]): ListFilter {
  const keep = new Set(keys);
  return { hidden: photoSites(model).flatMap((s) => (keep.has(s.key) || keep.has(s.groupKey) ? [] : [s.key])) };
}

/** The one species ticked alone, with untagged photos unticked: what a species bar or row picks. */
export function soleSpecies(model: Model, f: SpeciesFilter): string | null {
  if (!f.hideUntagged || f.hidden.length !== model.species.length - 1) return null;
  const off = new Set(f.hidden);
  return model.species.find((s) => !off.has(s.key))?.key ?? null;
}

/** A species alone, or every species again when it already was. */
export function toggleSpecies(model: Model, f: FilterState, key: string): FilterState {
  return { ...f, species: soleSpecies(model, f.species) === key ? ALL_SPECIES : onlySpecies(model, [key]) };
}

/** The one person the People filter keeps, or null when it keeps more or none. */
export function solePerson(model: Model, f: ListFilter): string | null {
  if (f.hidden.length !== model.people.length - 1) return null;
  const off = new Set(f.hidden);
  return model.people.find((c) => !off.has(c.key))?.key ?? null;
}

/** A person alone, as a By person row picks it, or every person again when it already was. */
export function togglePerson(model: Model, f: FilterState, key: string): FilterState {
  return {
    ...f,
    people: solePerson(model, f.people) === key ? NO_FILTERS.people : only(listKeys(model, 'people'), [key]),
  };
}

/**
 * The list filter that still applies once the items change (other people,
 * or a refresh). It keeps the side its button named: the ticked items when
 * it listed them ("Species: Bobcat"), so items new here start unticked; else
 * the unticked ones ("all but Ghost"), so new items start ticked. A count
 * ("7 of 13") keeps the smaller side. `dropped` says whether a kept item is gone.
 * When every ticked item it named is gone, the filter goes too, unless
 * `strict`: then nothing is ticked, as Undo puts back what no longer applies.
 */
export function carryList(
  before: string[],
  after: string[],
  hidden: string[],
  strict = false,
): { hidden: string[]; dropped: boolean } {
  if (!hidden.length) return { hidden, dropped: false };
  const now = new Set(after);
  const off = new Set(hidden);
  const ticked = before.filter((k) => !off.has(k));
  const unticked = before.filter((k) => off.has(k));
  if (!ticked.length) return { hidden: after, dropped: false };
  if (ticked.length <= 2 || (unticked.length > 2 && ticked.length <= unticked.length)) {
    const kept = new Set(ticked.filter((k) => now.has(k)));
    return { hidden: kept.size || strict ? after.filter((k) => !kept.has(k)) : [], dropped: kept.size < ticked.length };
  }
  const kept = unticked.filter((k) => now.has(k));
  return { hidden: kept, dropped: kept.length < unticked.length };
}

/**
 * The Locations filter once the model changes, carried by what its picker
 * lists: each site with IDs shown separately, else each location ID, whose
 * choice then reaches all its sites here. A location with only some sites
 * ticked counts as ticked and keeps those sites as they were.
 */
function carryLocations(before: Model, after: Model, hidden: string[], separate: boolean, strict: boolean) {
  if (separate || !hidden.length) return carryList(listKeys(before, 'locations'), listKeys(after, 'locations'), hidden, strict);
  const byLocation = (model: Model) => {
    const sites = new Map<string, string[]>();
    for (const s of photoSites(model)) {
      const list = sites.get(s.groupKey);
      if (list) list.push(s.key);
      else sites.set(s.groupKey, [s.key]);
    }
    return sites;
  };
  const off = new Set(hidden);
  const was = byLocation(before);
  const unticked: string[] = [];
  const partly = new Set<string>();
  for (const [id, sites] of was) {
    const n = sites.filter((k) => off.has(k)).length;
    if (n === sites.length) unticked.push(id);
    else if (n) partly.add(id);
  }
  const now = byLocation(after);
  const carried = carryList([...was.keys()], [...now.keys()], unticked, strict);
  const out = new Set(carried.hidden);
  return {
    hidden: [...now].flatMap(([id, sites]) => (out.has(id) ? sites : partly.has(id) ? sites.filter((k) => off.has(k)) : [])),
    dropped: carried.dropped,
  };
}

/**
 * The filters that still apply once the model changes: another set of
 * people, or a refresh. List filters carry by `carryList`, locations by
 * what their picker lists while IDs are grouped (`separate` off); map-area
 * sites no longer open drop; dates and the tagged switch carry as
 * they are. `dropped` says whether anything was let go. `strict` keeps what
 * no longer applies, matching nothing, for Undo.
 */
export function carryFilters(
  before: Model,
  after: Model,
  state: FilterState,
  { separate = false, strict = false }: { separate?: boolean; strict?: boolean } = {},
): { state: FilterState; dropped: boolean } {
  let dropped = false;
  const carry = (dim: ListDimension): string[] => {
    const next =
      dim === 'locations'
        ? carryLocations(before, after, state.locations.hidden, separate, strict)
        : carryList(listKeys(before, dim), listKeys(after, dim), state[dim].hidden, strict);
    dropped ||= next.dropped;
    return next.hidden;
  };
  const sites = new Set(after.sites.map((s) => s.key));
  const area = strict ? state.area : state.area.filter((k) => sites.has(k));
  dropped ||= area.length < state.area.length;
  const species = { hidden: carry('species'), hideUntagged: state.species.hideUntagged };
  const locations = { hidden: carry('locations') };
  const ranges = { hidden: carry('ranges') };
  const people = { hidden: carry('people') };
  return {
    // A single open person has no People filter.
    state: { ...state, people: after.people.length > 1 ? people : ALL, species, locations, ranges, area },
    dropped,
  };
}

export type FilterResult = {
  /** Photos passing every filter. */
  photos: number[];
  /** Every photo, with nothing filtered. */
  total: number;
  /** Their detections, less any the species filter hides. */
  detections: number[];
  /** Photos passing every filter but species: camera effort, for active days. */
  effort: number[];
  /** Per site, whether it passes the location filters. */
  sitePass: boolean[];
};

/** One bit per filter a photo can fail. */
const FAILS = { people: 1, locations: 2, area: 4, ranges: 8, dates: 16, species: 32 } as const;

/** Which of the filters that test a photo's site this site fails. */
function siteFailures(model: Model, state: FilterState): (site: Site) => number {
  const hiddenSet = (f: ListFilter) => (f.hidden.length ? new Set(f.hidden) : null);
  const people = model.people.length > 1 ? hiddenSet(state.people) : null;
  const locations = hiddenSet(state.locations);
  const ranges = hiddenSet(state.ranges);
  const area = state.area.length ? new Set(state.area) : null;
  return (site) => {
    let fails = 0;
    if (people?.has(model.people[site.person].key)) fails |= FAILS.people;
    if (locations?.has(site.key)) fails |= FAILS.locations;
    if (area && !area.has(site.key)) fails |= FAILS.area;
    if (ranges?.has(site.range)) fails |= FAILS.ranges;
    return fails;
  };
}

function timePasses({ photos }: Model, state: FilterState): ((photo: number) => boolean) | null {
  const from = state.dateFrom ? dayNumber(state.dateFrom) : null;
  const to = state.dateTo ? dayNumber(state.dateTo) : null;
  const years = state.years.length ? new Set(state.years) : null;
  const months = state.months.length ? new Set(state.months) : null;
  const { hours } = state;
  if (from === null && to === null && !years && !months && !hours) return null;
  return (i) => {
    const day = photos.day[i];
    if (day === NO_DAY) return false;
    if (from !== null && day < from) return false;
    if (to !== null && day > to) return false;
    if (years && !years.has(photos.year[i])) return false;
    if (months && !months.has(photos.month[i])) return false;
    if (hours) {
      const hour = photos.hour[i];
      if (hour < 0) return false;
      const [h0, h1] = hours;
      if (h0 <= h1 ? hour < h0 || hour > h1 : hour < h0 && hour > h1) return false;
    }
    return true;
  };
}

/**
 * A photo passes the species filter when it is untagged and "Untagged photos"
 * is ticked, or when at least one of its species is ticked. Its detections
 * keep only the ticked species.
 */
export function applyFilters(model: Model, state: FilterState): FilterResult {
  const fails = siteFailures(model, state);
  const sitePass = model.sites.map((site) => fails(site) === 0);
  const timeOk = timePasses(model, state);
  const { hidden, hideUntagged } = state.species;
  const off = new Set(hidden);
  const ticked = hidden.length ? model.species.map((s) => !off.has(s.key)) : null;

  const photos: number[] = [];
  const detections: number[] = [];
  const effort: number[] = [];
  const { length, site, own, ownFrom } = model.photos;
  const { species } = model.detections;
  for (let i = 0; i < length; i++) {
    if (!sitePass[site[i]] || (timeOk && !timeOk(i))) continue;
    effort.push(i);
    const from = ownFrom[i];
    const to = ownFrom[i + 1];
    if (from === to) {
      if (!hideUntagged) photos.push(i);
    } else if (!ticked) {
      photos.push(i);
      for (let k = from; k < to; k++) detections.push(own[k]);
    } else {
      const before = detections.length;
      for (let k = from; k < to; k++) if (ticked[species[own[k]]]) detections.push(own[k]);
      if (detections.length > before) photos.push(i);
    }
  }
  return { photos, total: length, detections, effort, sitePass };
}

/** The filters that test a photo's site. */
export type SiteDimension = 'people' | 'locations' | 'area' | 'ranges';

/** What each filter's own list or span has left, were that filter off. */
export type InView = {
  /** Per site: a photo there passes every filter but this one. */
  sites: Record<SiteDimension, Uint8Array>;
  /** Per species: a photo passing every filter but species has a tag of it. */
  species: Uint8Array;
  /** An untagged photo passes every filter but species. */
  untagged: boolean;
  /** The dated photos passing every filter but Dates: their first and last date, and their years. */
  dates: { first: string | null; last: string | null; years: Set<number> };
};

/**
 * What `applyFilters(model, clearFilter(state, dim))` would leave for every
 * dimension, in one pass over the photos: the sidebar wants them all on every
 * filter change. A photo failing no filter counts for every dimension, one
 * failing exactly one counts only for that one, one failing more for none.
 */
export function inViewWithout(model: Model, state: FilterState): InView {
  const n = model.sites.length;
  const sites = { people: new Uint8Array(n), locations: new Uint8Array(n), area: new Uint8Array(n), ranges: new Uint8Array(n) };
  const species = new Uint8Array(model.species.length);
  const years = new Set<number>();
  let untagged = false;
  let first = Infinity;
  let last = -Infinity;

  const fails = siteFailures(model, state);
  const siteFails = model.sites.map((site) => fails(site));
  const timeOk = timePasses(model, state);
  const { hidden, hideUntagged } = state.species;
  const off = new Set(hidden);
  const ticked = hidden.length ? model.species.map((s) => !off.has(s.key)) : null;
  const { length, site: siteOf, tagged, day, year, own, ownFrom } = model.photos;
  const { species: speciesOf } = model.detections;
  const speciesOk = (from: number, to: number) => {
    if (from === to) return !hideUntagged;
    if (!ticked) return true;
    for (let k = from; k < to; k++) if (ticked[speciesOf[own[k]]]) return true;
    return false;
  };

  for (let i = 0; i < length; i++) {
    const site = siteOf[i];
    // Two bits or more means two filters or more: `x & (x - 1)` clears the lowest.
    let fail = siteFails[site];
    if (fail & (fail - 1)) continue;
    if (timeOk && !timeOk(i)) fail |= FAILS.dates;
    if (fail & (fail - 1)) continue;
    const from = ownFrom[i];
    const to = ownFrom[i + 1];
    if (!speciesOk(from, to)) fail |= FAILS.species;
    if (fail & (fail - 1)) continue;

    if (!fail || fail === FAILS.people) sites.people[site] = 1;
    if (!fail || fail === FAILS.locations) sites.locations[site] = 1;
    if (!fail || fail === FAILS.area) sites.area[site] = 1;
    if (!fail || fail === FAILS.ranges) sites.ranges[site] = 1;
    if (!fail || fail === FAILS.species) {
      if (!tagged[i]) untagged = true;
      for (let k = from; k < to; k++) species[speciesOf[own[k]]] = 1;
    }
    if ((!fail || fail === FAILS.dates) && day[i] !== NO_DAY) {
      if (day[i] < first) first = day[i];
      if (day[i] > last) last = day[i];
      years.add(year[i]);
    }
  }
  const [firstDate, lastDate] = spanOf(first, last);
  return { sites, species, untagged, dates: { first: firstDate, last: lastDate, years } };
}

/** The photos the Photos view lists for its Tagged / Untagged / All switch. */
export function photosForTag(model: Model, photos: number[], tag: PhotoTag): number[] {
  if (tag === 'all') return photos;
  const tagged = Number(tag === 'tagged');
  return photos.filter((i) => model.photos.tagged[i] === tagged);
}

/**
 * A result with the Photos view's tag switch applied: its photos and their
 * detections. Camera effort stays as it is, as it does for a species filter.
 */
export function resultForTag(model: Model, result: FilterResult, tag: PhotoTag): FilterResult {
  if (tag === 'all') return result;
  const photos = photosForTag(model, result.photos, tag);
  const kept = new Uint8Array(model.photos.length);
  for (const i of photos) kept[i] = 1;
  return { ...result, photos, detections: result.detections.filter((d) => kept[model.detections.photo[d]]) };
}
