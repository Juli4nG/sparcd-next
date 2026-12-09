// What each filter says: its sidebar row's value, and the same words for a report.

import {
  NO_LOCATION_NAME,
  activeFilters,
  countSpecies,
  inViewWithout,
  listKeys,
  locationIdOf,
  locationKeyOf,
  photoSites,
  type FilterDimension,
  type FilterState,
  type InView,
  type ListDimension,
  type Model,
  type Site,
} from '@/data';
import { fmtN, monthName, plural, whoCount } from './format';
import { areaLocations } from './mapData';

/** What the sidebar calls each filter. */
export const SECTION_NAMES: Record<FilterDimension, string> = {
  people: 'People',
  species: 'Species',
  locations: 'Locations',
  dates: 'Dates',
  area: 'Map area',
  ranges: 'Range',
};

/** What "No … selected" calls each list's items. */
export const LIST_NOUNS: Record<ListDimension, string> = {
  people: 'people',
  species: 'species',
  locations: 'locations',
  ranges: 'ranges',
};

/** A picker row: ticked, unticked, or `some` for a location with only some of its sites ticked. */
type Item = { label: string; ticked: boolean | 'some' };

/**
 * A list filter in words, or null when every item is ticked: the ticked items
 * when there are one or two ("Bobcat, Coyote"), else the unticked ones when
 * there are one or two ("all but Ghost"), else a count ("7 of 13"). A
 * location partly ticked is named as such ("all but part of AA01"). `names`
 * says the words list what is ticked.
 */
function listValue(items: Item[]): { text: string; names: boolean } | null {
  const on = items.filter((i) => i.ticked === true).map((i) => i.label);
  const off = items.filter((i) => i.ticked === false).map((i) => i.label);
  const some = items.filter((i) => i.ticked === 'some').map((i) => i.label);
  const value = wholeValue(on, off);
  if (!some.length) return value;
  const partly = `part of ${some.length <= 2 ? some.join(', ') : `${some.length} locations`}`;
  if (!value) return { text: `all but ${partly}`, names: false };
  if (value.text === 'none') return { text: partly, names: true };
  return { text: `${value.text}, ${partly}`, names: value.names };
}

function wholeValue(on: string[], off: string[]): { text: string; names: boolean } | null {
  if (!off.length) return null;
  if (!on.length) return { text: 'none', names: false };
  if (on.length <= 2) return { text: on.join(', '), names: true };
  if (off.length <= 2) return { text: `all but ${off.join(', ')}`, names: false };
  return { text: `${on.length} of ${on.length + off.length}`, names: false };
}

/** Locations as the picker lists them: by location ID, or by site with IDs shown separately. */
function locationItems(model: Model, f: FilterState, separate: boolean): Item[] {
  const hidden = new Set(f.locations.hidden);
  const items = new Map<string, Item>();
  for (const s of photoSites(model)) {
    const key = locationKeyOf(s, separate);
    const ticked = !hidden.has(s.key);
    const item = items.get(key);
    if (item) item.ticked = item.ticked === ticked ? ticked : 'some';
    else items.set(key, { label: s.noLocation ? 'No location set' : locationIdOf(s, separate), ticked });
  }
  return [...items.values()];
}

function listItems(model: Model, f: FilterState, dim: ListDimension, separate: boolean): Item[] {
  if (dim === 'locations') return locationItems(model, f, separate);
  const hidden = new Set(f[dim].hidden);
  const label =
    dim === 'species'
      ? (key: string) => model.species.find((s) => s.key === key)!.name
      : dim === 'people'
        ? (key: string) => model.people.find((c) => c.key === key)!.name
        : (key: string) => key || NO_LOCATION_NAME;
  return listKeys(model, dim).map((key) => ({ label: label(key), ticked: !hidden.has(key) }));
}

/**
 * A list filter's value. "Untagged photos" counts as a species only when it
 * is all that is unticked ("no untagged"), or all that is ticked.
 */
function listFilterValue(model: Model, f: FilterState, dim: ListDimension, separate: boolean): string | null {
  const value = listValue(listItems(model, f, dim, separate));
  if (dim !== 'species') return value?.text ?? null;
  const untagged = !f.species.hideUntagged;
  if (!value) return untagged ? null : 'no untagged';
  if (value.text === 'none' && untagged) return 'untagged only';
  return value.text;
}

/** The species filter in full for a report: what it says of untagged photos too. */
function speciesWords(model: Model, f: FilterState): string | null {
  const value = listValue(listItems(model, f, 'species', false));
  const untagged = !f.species.hideUntagged;
  if (!value) return untagged ? null : 'no untagged photos';
  if (value.text === 'none') return untagged ? 'untagged photos only' : 'none';
  if (value.names) return untagged ? `${value.text}, untagged photos` : value.text;
  return untagged ? value.text : `${value.text}, no untagged photos`;
}

/**
 * Whether a list filter has nothing at all ticked, so nothing can match. For
 * species that includes the "Untagged photos" row, the only one a person
 * with no species observations has.
 */
export function nothingTicked(model: Model, f: FilterState, dim: ListDimension): boolean {
  const hidden = new Set(f[dim].hidden);
  const keys = listKeys(model, dim);
  const allHidden = keys.every((k) => hidden.has(k));
  return dim === 'species' ? allHidden && f.species.hideUntagged : keys.length > 0 && allHidden;
}

/** The list filter, if any, with nothing at all ticked. */
export function noneTicked(model: Model, f: FilterState): ListDimension | null {
  const lists: ListDimension[] = ['people', 'species', 'locations', 'ranges'];
  return lists.find((dim) => nothingTicked(model, f, dim)) ?? null;
}

const lastDayOf = (date: string): number =>
  new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate();

function dateRange(from: string | null, to: string | null): string | null {
  if (!from && !to) return null;
  const months = (!from || from.endsWith('-01')) && (!to || Number(to.slice(8)) === lastDayOf(to));
  const show = (d: string) => (months ? monthName(d) : d);
  if (from && to) return show(from) === show(to) ? show(from) : `${show(from)} – ${show(to)}`;
  return from ? `from ${show(from)}` : `until ${show(to!)}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

function value(model: Model, f: FilterState, dim: FilterDimension, separate: boolean, inView: InView): string | null {
  switch (dim) {
    case 'people':
    case 'species':
    case 'locations':
    case 'ranges':
      return listFilterValue(model, f, dim, separate);
    case 'area':
      return plural(areaLocations(model, f.area, separate, inView.sites.area), 'location');
    case 'dates': {
      const parts: string[] = [];
      const range = dateRange(f.dateFrom, f.dateTo);
      if (range) parts.push(range);
      const years = [...f.years].sort();
      if (years.length) parts.push(years.length <= 2 ? years.join(', ') : `${years.length} years`);
      if (f.months.length) parts.push(`${f.months.length} month${f.months.length === 1 ? '' : 's'}`);
      if (f.hours) parts.push(`hours ${pad(f.hours[0])}:00–${pad(f.hours[1])}:59`);
      return parts.length > 1 ? `${parts[0]} +${parts.length - 1}` : parts[0];
    }
  }
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

const sitesIn = (model: Model, inView: ArrayLike<number>): Site[] => model.sites.filter((_, i) => inView[i]);

/**
 * A sidebar section's value in plain words: what the filter keeps when it is
 * on ("Bobcat, Coyote"); else what there is ("All 14 species"), or what the
 * other filters leave of it ("6 of 14 species", "Jan 2024 to Jun 2024").
 */
export function sectionValue(model: Model, f: FilterState, dim: FilterDimension, separate: boolean, inView: InView): string {
  const active = activeFilters(f);
  const on = active.includes(dim);
  const narrowed = active.some((d) => d !== dim);
  const left = (shown: number, all: number, one: string, many: string, whole: string) =>
    narrowed && shown < all ? `${fmtN(shown)} of ${plural(all, one, many)}` : whole;
  switch (dim) {
    case 'people': {
      if (on) return cap(listFilterValue(model, f, dim, separate)!);
      const n = model.people.length;
      const shown = new Set(sitesIn(model, inView.sites.people).map((s) => s.person)).size;
      if (model.people.some((p) => p.old)) return left(shown, n, 'person', 'people and collections', cap(whoCount(model.people)));
      return left(shown, n, 'person', 'people', n === 2 ? 'Both people' : `All ${n} people`);
    }
    case 'species': {
      if (on) return cap(speciesWords(model, f)!);
      const n = countSpecies(model, model.species.keys());
      return left(countSpecies(model, [...inView.species].flatMap((v, s) => (v ? [s] : []))), n, 'species', 'species', `All ${plural(n, 'species', 'species')}`);
    }
    case 'locations': {
      if (on) return cap(listFilterValue(model, f, dim, separate)!);
      const n = locationItems(model, f, separate).length;
      const shown = new Set(sitesIn(model, inView.sites.locations).map((s) => locationKeyOf(s, separate))).size;
      return left(shown, n, 'location', 'locations', `All ${plural(n, 'location')}`);
    }
    case 'ranges': {
      if (on) return cap(listFilterValue(model, f, dim, separate)!);
      const n = listKeys(model, 'ranges').filter(Boolean).length;
      if (!n) return 'None named';
      const shown = new Set(sitesIn(model, inView.sites.ranges).flatMap((s) => s.range || [])).size;
      return left(shown, n, 'range', 'ranges', `All ${plural(n, 'range')}`);
    }
    case 'dates': {
      if (on) return cap(value(model, f, dim, separate, inView)!);
      const { first, last } = inView.dates;
      if (!first || !last) return 'No dates';
      return monthName(first) === monthName(last) ? monthName(first) : `${monthName(first)} to ${monthName(last)}`;
    }
    case 'area':
      return on ? value(model, f, dim, separate, inView)! : 'Whole map';
  }
}

/** The Filters button's accessible name: "Filters", or "Filters, 2 on: Species, Dates". */
export function filtersName(f: FilterState): string {
  const on = activeFilters(f);
  return on.length ? `Filters, ${on.length} on: ${on.map((d) => SECTION_NAMES[d]).join(', ')}` : 'Filters';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Every filter in force, in full and in plain words, for a report:
 * "Species: Bobcat, Mountain lion · Dates: Sep 2023 – Sep 2025", or
 * "No filters: all photos". The Photos view's tag switch counts while that
 * view shows (`tagShown`).
 */
export function filterWords(model: Model, f: FilterState, separate = false, tagShown = false): string {
  const parts: string[] = [];
  const list = (dim: ListDimension) => (model.people.length > 1 || dim !== 'people') && listFilterValue(model, f, dim, separate);
  const people = list('people');
  if (people) parts.push(`People: ${people}`);
  const species = speciesWords(model, f);
  if (species) parts.push(`Species: ${species}`);
  const locations = list('locations');
  if (locations) parts.push(`Locations: ${locations}`);
  if (f.area.length) parts.push(`Map area: ${plural(areaLocations(model, f.area, separate, inViewWithout(model, f).sites.area), 'location')}`);
  const range = dateRange(f.dateFrom, f.dateTo);
  if (range) parts.push(`Dates: ${range}`);
  if (f.years.length) parts.push(`Years: ${[...f.years].sort().join(', ')}`);
  if (f.months.length) parts.push(`Months: ${[...f.months].sort((a, b) => a - b).map((m) => MONTHS[m - 1]).join(', ')}`);
  if (f.hours) parts.push(`Hours: ${pad(f.hours[0])}:00–${pad(f.hours[1])}:59`);
  const ranges = list('ranges');
  if (ranges) parts.push(`Range: ${ranges}`);
  if (tagShown && f.photoTag !== 'all') parts.push(f.photoTag === 'tagged' ? 'Tagged photos only' : 'Untagged photos only');
  return parts.length ? parts.join(' · ') : 'No filters: all photos';
}

/**
 * What the effort strip and the Activity column draw inside their bars: the
 * photos a species filter keeps, or the Photos view's tag switch while it
 * shows. "Bobcat, Coyote", "All but Ghost", "Tagged"; null when neither is on.
 */
export function matchLegend(model: Model, f: FilterState, tagShown: boolean): string | null {
  const parts: string[] = [];
  const species = listFilterValue(model, f, 'species', false);
  if (species) parts.push(species[0].toUpperCase() + species.slice(1));
  if (tagShown && f.photoTag !== 'all') parts.push(f.photoTag === 'tagged' ? 'Tagged' : 'Untagged');
  return parts.length ? parts.join(', ') : null;
}

/** "7,235 photos" or "2,104 of 7,235 photos". */
export function photoCountLabel(inView: number, total: number, filtered: boolean): string {
  const noun = total === 1 ? 'photo' : 'photos';
  return filtered ? `${fmtN(inView)} of ${fmtN(total)} ${noun}` : `${fmtN(total)} ${noun}`;
}
