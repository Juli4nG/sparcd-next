// applyFilters must stay under 100 ms for 200k images, and the Photos view's
// rows and sorts stay quick at 500k. On a slow CI runner, raise the budgets
// with PERF_FACTOR (e.g. PERF_FACTOR=3).

import { describe, expect, it } from 'vitest';
import type { Deployment, Media, Observation } from '@sparcd/bucket';
import {
  NO_FILTERS,
  applyFilters,
  buildModel,
  inViewWithout,
  listKeys,
  only,
  photoRows,
  onlyLocations,
  onlySpecies,
  type FilterState,
  type LoadedPerson,
} from '../src/data';
import { photoColumns, photoTimeRanks, sortRows } from '../src/lib/tables';
import { asPerson, bigModel } from './support/bigModel';

const PHOTOS = 200_000;
const UPLOADS = 400;
const BUDGET_MS = 100 * Number(process.env.PERF_FACTOR ?? 3);
const pad = (n: number) => String(n).padStart(3, '0');
const SPECIES = ['Genus alpha', 'Genus beta', 'Genus gamma', 'Genus delta', 'Genus epsilon', 'Genus zeta'];

function syntheticPerson(): LoadedPerson {
  const perUpload = PHOTOS / UPLOADS;
  const uploads = Array.from({ length: UPLOADS }, (_, u) => {
    const site = `S${String(u % 120).padStart(3, '0')}`;
    const folder = `perf/${u}/`;
    const deployments: Deployment[] = [
      {
        deploymentID: folder,
        locationID: site,
        locationName: `Site ${site}`,
        latitude: String(10 + (u % 120) * 0.05),
        longitude: String(-100 - (u % 120) * 0.05),
          deploymentStart: '',
          deploymentEnd: '',
          deploymentGroups: `area:${site.slice(0, 3)}`,
      },
    ];
    const media: Media[] = [];
    const observations: Observation[] = [];
    for (let i = 0; i < perUpload; i++) {
      const n = u * perUpload + i;
      const day = String(1 + (n % 28)).padStart(2, '0');
      const month = String(1 + (n % 12)).padStart(2, '0');
      const timestamp = `${2019 + (n % 6)}-${month}-${day}T${String(n % 24).padStart(2, '0')}:00:00`;
      const mediaID = `${folder}IMG_${i}.JPG`;
      media.push({ mediaID, deploymentID: folder, filePath: `Media/${mediaID}/a.jpg`, filePublic: 'true', fileName: `IMG_${i}.JPG`, timestamp, fileMediatype: 'image/jpeg' });
      const scientificName = n % 3 === 0 ? '' : SPECIES[n % SPECIES.length];
      observations.push({
        observationID: `${n}`,
        mediaID,
        deploymentID: folder,
        eventStart: timestamp,
        eventEnd: timestamp,
        observationLevel: 'media',
        observationType: scientificName ? 'animal' : 'blank',
        scientificName,
        count: scientificName ? String(1) : '',
      });
    }
    return { deployments, media, observations };
  });
  return asPerson('perf', 'Perf', uploads);
}

function timed(fn: () => void): number {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
}

describe('performance', () => {
  const model = buildModel([syntheticPerson()], []);

  const states: [string, Partial<FilterState>][] = [
    ['no filter', {}],
    ['two species ticked', { species: onlySpecies(model, ['Genus alpha', 'Genus beta']) }],
    ['one species unticked', { species: { hidden: ['Genus alpha'], hideUntagged: false } }],
    ['untagged photos unticked', { species: { hidden: [], hideUntagged: true } }],
    [
      'everything at once',
      {
        species: onlySpecies(model, ['Genus gamma']),
        years: [2020, 2021, 2022],
        months: [3, 4, 5, 6],
        dateFrom: '2020-02-01',
        dateTo: '2023-11-30',
        hours: [20, 6],
        ranges: only(listKeys(model, 'ranges'), ['S00', 'S01', 'S02', 'S05']),
        locations: onlyLocations(model, Array.from({ length: 60 }, (_, i) => `id:S${String(i).padStart(3, '0')}`)),
      },
    ],
  ];

  it('builds a 200k-image model', () => {
    expect(model.photos).toHaveLength(PHOTOS);
    expect(model.detections.length).toBeGreaterThan(PHOTOS / 2);
  });

  it.each(states)(`applyFilters runs under the budget for 200k images: %s`, (_, partial) => {
    const state = { ...NO_FILTERS, ...partial };
    applyFilters(model, state); // warm up
    const best = Math.min(...Array.from({ length: 5 }, () => timed(() => applyFilters(model, state))));
    expect(best).toBeLessThan(BUDGET_MS);
  });
});

// Opening Photos with 50 people froze the browser: sorting 500,000 rows
// by date took 24 s, as each comparison built a collator. Rows are now built
// once per filter result, and sorted by ranks, dealt in one pass.
describe('the Photos view with 500,000 photos in 50 people', () => {
  const model = bigModel(50, 10_000);
  const result = applyFilters(model, NO_FILTERS);
  const cols = photoColumns({
    model,
    display: { coords: 'latlon', precision: { method: 'round', digits: 3 } },
    totalDetections: result.detections.length,
  });
  const rows = photoRows(model, result.photos, result.detections);
  const best = (fn: () => void) => Math.min(...Array.from({ length: 3 }, () => timed(fn)));

  it('builds one row per photo with its species', () => {
    expect(rows).toHaveLength(500_000);
    expect(best(() => photoRows(model, result.photos, result.detections))).toBeLessThan(4 * BUDGET_MS);
  });

  it('says what is in view per filter in one pass, for the sidebar on every filter change', () => {
    const busy: FilterState = {
      ...NO_FILTERS,
      species: onlySpecies(model, ['Genus alpha', 'Genus beta']),
      years: [2015, 2016, 2017, 2018, 2019, 2020],
      hours: [20, 6],
      locations: onlyLocations(model, Array.from({ length: 200 }, (_, i) => `id:P${pad(i % 50)}-${i % 5}`)),
    };
    expect(best(() => inViewWithout(model, NO_FILTERS))).toBeLessThan(BUDGET_MS);
    expect(best(() => inViewWithout(model, busy))).toBeLessThan(BUDGET_MS);
  });

  it('ranks the photos by time once per model', () => {
    const t = timed(() => photoTimeRanks(model));
    expect(t).toBeLessThan(6 * BUDGET_MS);
  });

  it.each([
    ['Date and time', 'time', 1],
    ['Species', 'species', 2],
    ['Person', 'coll', 2],
    ['Location', 'location', 2],
  ])('sorts by %s under the budget', (_, id, budget) => {
    photoTimeRanks(model);
    // A fresh copy each time: a sort is kept per set of rows.
    for (const desc of [true, false]) expect(best(() => sortRows([...rows], cols, [{ id, desc }]))).toBeLessThan(budget * BUDGET_MS);
  });
});
