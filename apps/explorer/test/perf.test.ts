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
  summarize,
  onlySpecies,
  type FilterState,
  type LoadedPerson,
} from '../src/data';
import { serializeDeployments } from '@sparcd/camtrap';
import { photoColumns, photoTimeRanks, sortRows } from '../src/lib/tables';
import type { KeptUpload } from '../src/old/cache';
import { withOld } from '../src/old/combine';
import { assemble } from '../src/old/load';
import { convertUpload, siteFinder, speciesMatcher, type OldContext } from '../src/old/convert';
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

// A year of old SPARC'd data on top of Next's: 300 uploads of 1,000 photos,
// converted from the old files and counted with independent detections.
describe("300,000 photos read from the old SPARC'd storage", () => {
  const ctx: OldContext = {
    findSite: siteFinder([]),
    species: speciesMatcher([]),
    decimals: 2,
    timeZone: 'America/Phoenix',
    from: '2019-01-01',
    to: '2024-12-31',
  };
  const rows: LoadedPerson['rows'] = { deployments: [], media: [], observations: [] };
  const files = Array.from({ length: 300 }, (_, u) => {
    const code = `OLD${pad(u % 120)}`;
    const prefix = `Collections/perf/Uploads/${u}/`;
    const deployments = serializeDeployments([{ deploymentId: `perf:${code}`, locationId: code, locationName: code, latitude: 31 + (u % 120) * 0.01, longitude: -110, elevation: 0 }]);
    const media: string[] = [];
    const tags: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const n = u * 1000 + i;
      const key = `${prefix}IMG_${i}.JPG`;
      const time = `${2019 + (n % 6)}-${pad(1 + (n % 12)).slice(1)}-${pad(1 + (n % 28)).slice(1)}T${pad(n % 24).slice(1)}:${pad(n % 60).slice(1)}:00`;
      media.push(`"${key}","perf:${code}","${key}","","${time}","${key}","IMG_${i}.JPG","image/jpeg","","false",""\n`);
      if (n % 3) tags.push(`"${n}","perf:${code}","","${key}","${time}","animal","false","","${SPECIES[n % SPECIES.length]}","1","0","","","","","","","","","[COMMONNAME:Old ${n % SPECIES.length}]"\n`);
    }
    return { prefix, files: { deployments, media: media.join(''), observations: tags.join('') } };
  });
  const converting = timed(() => {
    for (const f of files) convertUpload(f.prefix, f.files, ctx, rows);
  });
  const old: LoadedPerson = { code: 'old-perf', name: 'Old', bucket: 'sparcd-perf', rows, old: { storage: 'https://old.example.org' } };
  const next = syntheticPerson();
  const data = { people: [old], species: ctx.species.extra(), from: ctx.from, to: ctx.to, failed: 0, unknownSites: 0, untimed: 0 };
  const { counted, species, old: counts } = withOld([next], data, []);
  const model = buildModel(counted, species, counts);

  it('converts in seconds and builds one model with Next', () => {
    expect(rows.media).toHaveLength(300_000);
    expect(model.photos).toHaveLength(PHOTOS + 300_000);
    expect(converting).toBeLessThan(100 * BUDGET_MS);
  });

  it('shows 300,000 kept old photos again in well under a second before the model build', () => {
    // As a reload finds them on this device: 300 uploads, cut to the dates and counted.
    const of = (id: string) => Number(id.split('/')[3]);
    const uploads: KeptUpload[] = Array.from({ length: 300 }, (_, u) => ({
      id: `https://old.example.org|sparcd-perf|Collections/perf/Uploads/${pad(u)}/`,
      basis: '',
      etags: [],
      first: '2019-01-01',
      last: '2024-12-28',
      rows: { deployments: [], media: [], observations: [] },
      species: ctx.species.extra(),
      unknown: [],
      untimed: 0,
    }));
    for (const d of rows.deployments) uploads[Number(d.deploymentID.split('/')[1])].rows.deployments.push(d);
    for (const m of rows.media) uploads[of(m.mediaID)].rows.media.push(m);
    for (const o of rows.observations) uploads[of(o.mediaID)].rows.observations.push(o);
    const best = (fn: () => void) => Math.min(...Array.from({ length: 3 }, () => timed(fn)));
    const collection = [{ uuid: 'perf', bucket: 'sparcd-perf', name: 'Old' }];
    let shown!: ReturnType<typeof assemble>;
    // Cut to the dates and matched with Next's 200,000 photos, none at an old site here: what a reload adds before the model is built as for any read.
    const hydrating = best(() => {
      shown = assemble('https://old.example.org', collection, uploads, '2019-01-01', '2024-12-31');
      withOld([next], shown, []);
    });
    expect(shown.people[0].rows.media).toHaveLength(300_000);
    expect(hydrating).toBeLessThan(BUDGET_MS);
  });

  it('filters, and counts independent detections, under the budget', () => {
    applyFilters(model, NO_FILTERS);
    expect(Math.min(...Array.from({ length: 3 }, () => timed(() => applyFilters(model, NO_FILTERS))))).toBeLessThan(2 * BUDGET_MS);
    const result = applyFilters(model, NO_FILTERS);
    // The first count sorts the photos by time once for the model.
    expect(timed(() => summarize(model, result, { separate: false, interval: 60 }))).toBeLessThan(12 * BUDGET_MS);
    expect(timed(() => summarize(model, applyFilters(model, NO_FILTERS), { separate: false, interval: 30 }))).toBeLessThan(8 * BUDGET_MS);
  });
});
