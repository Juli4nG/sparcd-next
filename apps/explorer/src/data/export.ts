// Reports and exports as plain tables, each built from the one filter result
// every view reads, so a download holds what the page shows, in the order the
// page lists it. Positions are the ones the page shows: no export is more
// exact than the page.

import { shownPosition, type Display, type Position } from './coords';
import type { FilterResult } from './filters';
import { NO_DAY, NO_RANGE_NAME, locationKeyOf, type Model } from './model';
import { slug } from './slug';
import { spanOf } from './time';
import {
  DEFAULT_INTERVAL,
  countSpecies,
  detectionRows,
  independentDetections,
  locationRows,
  matchingFirst,
  photoRows,
  speciesRows,
  summarize,
  type LocationRow,
  type PhotoRow,
  type SpeciesRow,
} from './views';

export type ExportCell = string | number | null;

/** One sheet of a workbook, or one CSV file: a header and rows of cells. */
export type Table = { name: string; columns: string[]; rows: ExportCell[][] };

/** Rows put in the order a table on the page lists them. */
export type Reorder<R> = (rows: R[]) => R[];

/** The order of each table on the page, so a download lists rows as the page does. */
export type TableOrder = { locations: Reorder<LocationRow>; species: Reorder<SpeciesRow>; photos: Reorder<PhotoRow> };

export type ExportOptions = Display & {
  /** "Show each location ID separately". */
  separate: boolean;
  /** The detection interval in minutes; 60 when left out. */
  interval?: number;
  /** The page's order; each table's own order when left out. */
  order?: TableOrder;
};

/** What a report says about itself, in the caller's words. */
export type ReportFacts = {
  people: string;
  filters: string;
  prepared: string;
  preparedBy: string;
  coordinates: string;
};

// --- Cells ---------------------------------------------------------------------

const positionColumns = (o: ExportOptions): string[] =>
  o.coords === 'utm' ? ['UTM zone', 'Easting', 'Northing'] : ['Latitude', 'Longitude'];

/** A position as the page shows it, as numbers: degrees, or UTM as whole metres. */
function positionCells(pos: Position | null, o: ExportOptions): ExportCell[] {
  if (!pos) return o.coords === 'utm' ? [null, null, null] : [null, null];
  const s = shownPosition(pos, o);
  return o.coords === 'utm' ? [s.zone, s.easting, s.northing] : [s.lat, s.lon];
}

const multi = (model: Model) => model.people.length > 1;
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const personNames = (model: Model, people: number[]) => people.map((c) => model.people[c].name).join('; ');
/** Old SPARC'd data is in: only then do Photos and Detections name each photo's source. */
const anyOld = (model: Model) => model.people.some((p) => p.old);
/** Old SPARC'd collections sit among the people once loaded. */
const who = (model: Model) => (anyOld(model) ? 'Person or collection' : 'Person');
/** Where a photo is stored: Next, or the old SPARC'd collection it was read from. */
const sourceOf = (model: Model, person: number) => (model.people[person].old ? model.people[person].name : 'Next');

// --- Tables --------------------------------------------------------------------

/** Locations by ID, "No location set" last, then those with no photos under the filters. */
export function sortedLocations(model: Model, rows: LocationRow[]): LocationRow[] {
  return matchingFirst(
    [...rows].sort(
      (a, b) =>
        Number(a.noLocation) - Number(b.noLocation) ||
        natural(a.ids.join(), b.ids.join()) ||
        natural(personNames(model, a.people), personNames(model, b.people)),
    ),
  );
}

/** The Locations rows in the page's order, or by ID. */
export function orderedLocations(model: Model, result: FilterResult, o: ExportOptions): LocationRow[] {
  const rows = locationRows(model, result, o);
  return o.order ? o.order.locations(rows) : sortedLocations(model, rows);
}

export function locationsTable(model: Model, result: FilterResult, o: ExportOptions): Table {
  const many = multi(model);
  const rows = orderedLocations(model, result, o);
  return {
    name: 'Locations',
    columns: [
      ...(many ? [who(model)] : []),
      'Location ID',
      'Location',
      'Range',
      ...positionColumns(o),
      'Photos',
      'Tagged',
      'Detections',
      'Species',
      'Active days',
      'First photo',
      'Last photo',
      'Identifiable photos',
      'Independent detections',
    ],
    rows: rows.map((r) => [
      ...(many ? [personNames(model, r.people)] : []),
      r.ids.join(', '),
      r.noLocation ? 'No location set' : r.name || null,
      r.range || null,
      ...positionCells(r.position, o),
      r.photos,
      r.tagged,
      r.detections,
      r.species,
      r.activeDays,
      r.firstDate,
      r.lastDate,
      r.identifiable,
      r.independent,
    ]),
  };
}

/** The Species rows in the page's order, or most detected first. */
function orderedSpecies(model: Model, result: FilterResult, o: ExportOptions): SpeciesRow[] {
  return o.order
    ? o.order.species(speciesRows(model, result, o))
    : speciesRows(model, result, o).sort(
        (a, b) => b.detections - a.detections || model.species[a.species].name.localeCompare(model.species[b.species].name),
      );
}

export function speciesTable(model: Model, result: FilterResult, o: ExportOptions): Table {
  const rows = orderedSpecies(model, result, o);
  return {
    name: 'Species',
    columns: [
      'Common name',
      'Scientific name',
      'Detections',
      'Animals counted',
      'Photos',
      'Locations',
      'First seen',
      'Last seen',
      'Type',
      'Independent detections',
      'Share of independent detections (%)',
      'Per 100 camera-days',
    ],
    rows: rows.map((r) => [
      model.species[r.species].name,
      model.species[r.species].scientificName || null,
      r.detections,
      r.animals,
      r.photos,
      r.locations,
      r.firstDate,
      r.lastDate,
      // Only an animal is a species in the counts.
      model.species[r.species].observationType,
      r.independent,
      r.independentShare,
      r.per100,
    ]),
  };
}

/**
 * Independent detections per species (rows, in the Species sheet's order) and
 * per column: a location, or a range. Empty where there are none; then the
 * row's total and how many columns have any.
 */
function speciesBy(
  model: Model,
  result: FilterResult,
  o: ExportOptions,
  name: string,
  heads: string[],
  columnOf: Map<string, number>,
  count: string,
): Table {
  const independent = independentDetections(model, result, o);
  const species = orderedSpecies(model, result, o);
  const cells = new Map(species.map((r) => [r.species, new Array<number>(heads.length).fill(0)]));
  for (const [loc, perSpecies] of independent) {
    const col = columnOf.get(loc)!;
    for (const [s, n] of perSpecies) cells.get(s)![col] += n;
  }
  return {
    name,
    columns: ['Common name', 'Scientific name', ...heads, 'Total', count],
    rows: species.map((r) => {
      const row = cells.get(r.species)!;
      return [
        model.species[r.species].name,
        model.species[r.species].scientificName || null,
        ...row.map((n) => n || null),
        row.reduce((a, b) => a + b, 0),
        row.filter(Boolean).length,
      ];
    }),
  };
}

/** Independent detections of each species at each location in view, locations in the Locations sheet's order. */
export function speciesByLocationTable(model: Model, result: FilterResult, o: ExportOptions): Table {
  const locations = orderedLocations(model, result, o);
  return speciesBy(
    model,
    result,
    o,
    'Species by location',
    locations.map((r) => (r.noLocation ? 'No location set' : r.ids.join(', '))),
    new Map(locations.map((r, i) => [r.key, i])),
    'Locations with detections',
  );
}

/** Independent detections of each species in each range: its locations' added up. */
export function speciesByRangeTable(model: Model, result: FilterResult, o: ExportOptions): Table {
  const locations = locationRows(model, result, o);
  const ranges = [...new Set(locations.map((r) => r.range))].sort((a, b) => (!a ? 1 : !b ? -1 : natural(a, b)));
  const at = new Map(ranges.map((r, i) => [r, i]));
  return speciesBy(
    model,
    result,
    o,
    'Species by range',
    ranges.map((r) => r || NO_RANGE_NAME),
    new Map(locations.map((r) => [r.key, at.get(r.range)!])),
    'Ranges with detections',
  );
}

const byTime = (a: { time: string; fileName: string }, b: { time: string; fileName: string }) =>
  a.time.localeCompare(b.time) || natural(a.fileName, b.fileName);

/** The Photos rows in the page's order, or oldest first. */
function orderedPhotos(model: Model, result: FilterResult, o: ExportOptions): PhotoRow[] {
  const rows = photoRows(model, result.photos, result.detections, o);
  return o.order ? o.order.photos(rows) : rows.sort(byTime);
}

export function photosTable(model: Model, result: FilterResult, o: ExportOptions): Table {
  const many = multi(model);
  const source = anyOld(model);
  const rows = orderedPhotos(model, result, o);
  return {
    name: 'Photos',
    columns: [
      'Date and time',
      'File name',
      'Species',
      'Scientific name',
      'Count',
      'Tagged',
      'Location ID',
      'Location',
      ...(many ? [who(model)] : []),
      ...positionColumns(o),
      'Range',
      'Upload',
      ...(source ? ['Source'] : []),
    ],
    rows: rows.map((r) => {
      const site = model.sites[model.photos.site[r.photo]];
      return [
        r.time || null,
        r.fileName,
        r.species || null,
        r.scientificNames || null,
        r.tagged ? r.count : null,
        r.tagged ? 'Yes' : 'No',
        r.locationId || null,
        site.noLocation ? 'No location set' : r.locationName || null,
        ...(many ? [r.person] : []),
        ...positionCells(site.position, o),
        site.range || null,
        model.uploads[model.photos.upload[r.photo]].id,
        ...(source ? [sourceOf(model, model.photos.person[r.photo])] : []),
      ];
    }),
  };
}

export function detectionsTable(model: Model, result: FilterResult, o: ExportOptions): Table {
  const many = multi(model);
  const source = anyOld(model);
  // Each photo's species together, in the Photos table's order.
  const rank = new Map(orderedPhotos(model, result, o).map((r, i) => [r.photo, i]));
  const rows = detectionRows(model, result.detections, o).sort((a, b) => rank.get(a.photo)! - rank.get(b.photo)! || a.detection - b.detection);
  return {
    name: 'Detections',
    columns: [
      'Date and time',
      'File name',
      'Common name',
      'Scientific name',
      'Count',
      'Location ID',
      'Location',
      ...(many ? [who(model)] : []),
      ...positionColumns(o),
      ...(source ? ['Source'] : []),
    ],
    rows: rows.map((r) => {
      const site = model.sites[model.photos.site[r.photo]];
      return [
        r.time || null,
        r.fileName,
        r.species,
        r.scientificName || null,
        r.count,
        r.locationId || null,
        site.noLocation ? 'No location set' : r.locationName || null,
        ...(many ? [r.person] : []),
        ...positionCells(site.position, o),
        ...(source ? [sourceOf(model, model.photos.person[r.photo])] : []),
      ];
    }),
  };
}

/**
 * Totals per open person, less those the People filter unticks
 * (`hidden`): locations with matching photos, photos, tagged photos,
 * detections, species, and the first and last photo.
 */
export function peopleTable(model: Model, result: FilterResult, o: ExportOptions, hidden: string[] = []): Table {
  const totals = model.people.map(() => ({
    locations: new Set<string>(),
    photos: 0,
    tagged: 0,
    detections: 0,
    species: new Set<number>(),
    first: Infinity,
    last: -Infinity,
  }));
  const { photos, detections } = model;
  for (const i of result.photos) {
    const t = totals[photos.person[i]];
    t.locations.add(locationKeyOf(model.sites[photos.site[i]], o.separate));
    t.photos++;
    t.tagged += photos.tagged[i];
    const day = photos.day[i];
    if (day === NO_DAY) continue;
    if (day < t.first) t.first = day;
    if (day > t.last) t.last = day;
  }
  for (const d of result.detections) {
    const t = totals[photos.person[detections.photo[d]]];
    t.detections++;
    t.species.add(detections.species[d]);
  }
  return {
    name: `By ${who(model).toLowerCase()}`,
    columns: [who(model), 'Locations', 'Photos', 'Tagged', 'Detections', 'Species', 'First photo', 'Last photo'],
    rows: model.people.flatMap((c, i) => {
      if (hidden.includes(c.key)) return [];
      const t = totals[i];
      return [[c.name, t.locations.size, t.photos, t.tagged, t.detections, countSpecies(model, t.species), ...spanOf(t.first, t.last)]];
    }),
  };
}

export const intervalWords = (minutes: number): string => (minutes === 0 ? 'None: every tagged photo counts' : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);

/** What the counts mean, a line each, under the Summary's numbers. */
export const DEFINITIONS: [string, string][] = [
  ['Photos with identifiable animals', 'Photos with at least one tag in view naming an animal or a person. Nothing, Ghost and Unknown tags don\'t count.'],
  ['Independent detections', 'Per location and species, photos in camera-time order: a photo more than the detection interval after the one before it starts a new detection.'],
  ['Detection interval', 'The longest gap, in minutes, between photos of one species at one location that still counts as the same detection. 0 counts every tagged photo.'],
  ['Per 100 camera-days', 'Independent detections per 100 active days: days with at least one photo, summed over locations.'],
];

/** The report's key facts and numbers as two columns, with the per-person totals under them when several are open. */
export function summaryTable(model: Model, result: FilterResult, o: ExportOptions, facts: ReportFacts, hidden: string[] = []): Table {
  const s = summarize(model, result, o);
  const rows: ExportCell[][] = [
    [anyOld(model) ? 'People and collections' : 'People', facts.people],
    ['Filters', facts.filters],
    ['Prepared', facts.prepared],
    ['Prepared by', facts.preparedBy],
    ['Coordinates', facts.coordinates],
    ['Locations', s.locations],
    ['Photos', s.photos],
    ['Tagged photos', s.tagged],
    ['Untagged photos', s.photos - s.tagged],
    ['Photos with identifiable animals', s.identifiable],
    ['Detections', s.detections],
    ['Independent detections', s.independent],
    ['Detection interval', intervalWords(o.interval ?? DEFAULT_INTERVAL)],
    ['Species', s.species],
    ['Animals counted', s.animals],
    ['Active days', s.activeDays],
    ['First photo', s.firstDate],
    ['Last photo', s.lastDate],
    [],
    ['Definitions'],
    ...DEFINITIONS,
  ];
  if (multi(model)) {
    const by = peopleTable(model, result, o, hidden);
    rows.push([], [by.name], by.columns, ...by.rows);
  }
  return { name: 'Summary', columns: ['Item', 'Value'], rows };
}

/** The workbook: Summary, Locations, Species, Species by location and by range, Photos and Detections. */
export function spreadsheetTables(
  model: Model,
  result: FilterResult,
  o: ExportOptions,
  facts: ReportFacts,
  hidden: string[] = [],
): Table[] {
  return [
    summaryTable(model, result, o, facts, hidden),
    locationsTable(model, result, o),
    speciesTable(model, result, o),
    speciesByLocationTable(model, result, o),
    speciesByRangeTable(model, result, o),
    photosTable(model, result, o),
    detectionsTable(model, result, o),
  ];
}

// --- CSV -------------------------------------------------------------------------

/**
 * Text a spreadsheet would run as a formula (`=`, `+`, `-`, `@`, a tab or a
 * carriage return first) gets a leading `'`, so it opens as the text it is.
 * Numbers are never text here, and text that is a plain number (`-12.5`)
 * opens as that number, so neither changes.
 */
export function formulaSafe(text: string): string {
  return /^[=+\-@\t\r]/.test(text) && !/^[+-]?\d+(\.\d+)?$/.test(text) ? `'${text}` : text;
}

const quote = (v: ExportCell): string => {
  const s = v === null ? '' : typeof v === 'string' ? formulaSafe(v) : String(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function tableCsv(t: Table): string {
  return [t.columns, ...t.rows].map((r) => r.map(quote).join(',')).join('\r\n') + '\r\n';
}

/** The CSV files of the zip: the spreadsheet's sheets, a file each. */
export function csvFiles(model: Model, result: FilterResult, o: ExportOptions, facts: ReportFacts, hidden: string[] = []): Record<string, string> {
  return Object.fromEntries(spreadsheetTables(model, result, o, facts, hidden).map((t) => [`${slug(t.name)}.csv`, tableCsv(t)]));
}

// --- File names ----------------------------------------------------------------------

/** A local calendar date, `2026-10-19`. */
export const isoDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export type ExportKind = 'report.xlsx' | 'csv.zip' | 'camtrap-dp.zip';

/** `alpha-basin-2026-10-19-report.xlsx` from one's own uploads (`own`), or `combined-…` from the lab's. */
export function exportFileName(own: string | null, kind: ExportKind, today: Date): string {
  const base = own === null ? 'combined' : slug(own) || 'person';
  return `${base}-${isoDate(today)}-${kind}`;
}
