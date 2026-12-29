// Synthetic packages for model, filter and check tests. Every ID, name and
// coordinate here is made up.

import type { Deployment, Media, Observation, Species } from '@sparcd/bucket';
import {
  NO_FILTERS,
  applyFilters,
  buildModel,
  hexBins,
  photoAt,
  siteHexes,
  type FilterResult,
  type FilterState,
  type LoadedPerson,
  type Model,
  type Precision,
} from '../../src/data';
import { sitesInHexes } from '../../src/lib/mapData';

export const mediaID = (upload: string, file: string) => `${upload}/${file}`;

export function deployment(site: string, name: string, lat: number | null, lon: number | null, area = site.slice(0, 3).toUpperCase()): Deployment {
  return {
    deploymentID: site,
    locationID: site,
    locationName: name,
    latitude: lat === null ? '' : String(lat),
    longitude: lon === null ? '' : String(lon),
    deploymentStart: '',
    deploymentEnd: '',
    deploymentGroups: `area:${area}`,
  };
}

export function media(upload: string, file: string, site: string, timestamp = '', fileMediatype = 'image/jpeg'): Media {
  const id = mediaID(upload, file);
  return { mediaID: id, deploymentID: site, timestamp, filePath: `Media/${id}/${file}`, filePublic: 'true', fileName: file, fileMediatype };
}

const named = new Map<string, Species>();

export function species(name: string, scientificName: string): Species {
  return { name, scientificName, speciesIconURL: '', keyBinding: null, observationType: 'animal' };
}

/** An animal, whose common name joins the species list. */
export function observation(
  upload: string,
  file: string,
  site: string,
  timestamp = '',
  opts: { common?: string; scientific?: string; count?: number; comments?: string } = {},
): Observation {
  const scientificName = opts.scientific ?? opts.common ?? '';
  if (opts.common) named.set(scientificName, species(opts.common, scientificName));
  return {
    observationID: `${upload}/${file}:${scientificName}`,
    mediaID: mediaID(upload, file),
    deploymentID: site,
    eventStart: timestamp,
    eventEnd: timestamp,
    observationLevel: 'media',
    observationType: 'animal',
    scientificName,
    count: String(opts.count ?? 1),
    observationComments: opts.comments ?? '',
  };
}

type Rows = { deployments?: Deployment[]; media?: Media[]; observations?: Observation[] };

/** Builds a `LoadedPerson` the way the reader returns one. */
export class PersonBuilder {
  readonly rows: LoadedPerson['rows'] = { deployments: [], media: [], observations: [] };

  constructor(
    readonly name: string,
    readonly code: string,
  ) {}

  /** Rows of one camera visit. Each site in it is a deployment of its own. An observation of nothing is no row. */
  upload(upload: string, rows: Rows = {}): this {
    const own = <T extends { deploymentID: string }>(row: T): T => ({ ...row, deploymentID: `${upload}/${row.deploymentID}` });
    this.rows.deployments.push(...(rows.deployments ?? []).map(own));
    this.rows.media.push(...(rows.media ?? []).map(own));
    this.rows.observations.push(...(rows.observations ?? []).filter((o) => o.scientificName).map(own));
    return this;
  }

  build(): LoadedPerson {
    return { code: this.code, name: this.name, bucket: `sparcd-next-${this.code}`, rows: this.rows };
  }
}

export const person = (name = 'Test', code = 'test') => new PersonBuilder(name, code);

/** The model of packages already read, named by every species a fixture has tagged. */
export const built = (people: LoadedPerson[], species = [...named.values()]): Model => buildModel(people, species);

export function modelOf(people: PersonBuilder | PersonBuilder[], opts: { species?: Species[] } = {}): Model {
  const list = Array.isArray(people) ? people : [people];
  return built(list.map((p) => p.build()), opts.species);
}

export function filter(model: Model, state: Partial<FilterState> = {}) {
  return applyFilters(model, { ...NO_FILTERS, ...state });
}

/** Every photo of a model, each whole. */
export const photosOf = (model: Model) => Array.from({ length: model.photos.length }, (_, i) => photoAt(model, i));

export const fileNames = (model: Model, photos: number[]) => photos.map((i) => photoAt(model, i).fileName).sort();

export const siteNamed = (model: Model, name: string) => model.sites.findIndex((s) => s.name === name);

export const EXACT: Precision = { method: 'round', digits: null };
/** Every site's cell, at full precision unless another is given. */
export const cellsOf = (model: Model, precision: Precision = EXACT) => siteHexes(model.sites, { coords: 'latlon', precision });
export const hexOfSite = (model: Model, site: number) => cellsOf(model).cells[site]!;
/** The Area filter a click on one cell sets. */
export const areaOfHex = (model: Model, hex: string) => sitesInHexes(model, cellsOf(model), [hex]);
export const binsOf = (model: Model, result: FilterResult) => hexBins(model, result, cellsOf(model));
