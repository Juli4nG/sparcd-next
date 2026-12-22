import { describe, expect, it } from 'vitest';
import type { HelperTags, PackageRows } from '@sparcd/bucket';
import { NO_FILTERS, buildModel, countedRows, inViewWithout, locationRows, onlySpecies, peopleTable, speciesRows, speciesTable, summarize } from '../src/data';
import { sectionValue } from '../src/lib/filterLabels';
import { speciesCount } from '../src/lib/tables';
import { binsOf, deployment, filter, media, observation, person, photosOf, species } from './support/fixtures';

const hex = (n: number) => String(n).padStart(64, '0');
const photo = (n: number, upload = 'AA01', filePublic = 'true') => ({
  ...media('u', `${n}.jpg`, upload, '2024-01-01T10:00:00-07:00'),
  mediaID: hex(n),
  filePath: `Media/${hex(n)}/${n}.jpg`,
  filePublic,
});
const tag = (n: number, observationType: string, scientificName = '') => ({ ...observation('u', `${n}.jpg`, 'AA01'), mediaID: hex(n), observationType, scientificName });
const helper = (code: string, ...observations: PackageRows['observations']): HelperTags => ({ code, observations });

describe('the rows that count', () => {
  const rows: PackageRows = {
    deployments: [deployment('AA01', 'Alpha', 31.8, -110.6), { ...deployment('k3-1', '', 31, -110), deploymentGroups: 'area:East | share:k3' }],
    media: [photo(1), photo(2, 'AA01', 'false'), photo(3), photo(4), photo(5, 'k3-1'), { ...photo(6), filePath: `Media/${hex(1)}/1.jpg` }],
    observations: [tag(1, 'animal', 'Lynx rufus'), tag(3, 'human', 'Homo sapiens'), tag(5, 'animal', 'Canis latrans')],
  };
  const ids = (r: PackageRows) => r.media.map((m) => Number(m.mediaID));

  it('leave out uploads copied from a share, with their photos and tags, for everyone', () => {
    const all = countedRows(rows, [], true);
    expect(all.deployments.map((d) => d.deploymentID)).toEqual(['AA01']);
    expect(ids(all)).toEqual([1, 2, 3, 4, 6]);
    expect(all.observations.map((o) => o.scientificName)).toEqual(['Lynx rufus', 'Homo sapiens']);
  });

  it('leave out what the gate keeps from the others: not public, tagged Human by anyone, or another photo’s file', () => {
    const others = countedRows(rows, [helper('ben', tag(4, 'human', 'Homo sapiens'))], false);
    expect(ids(others)).toEqual([1]);
    expect(others.observations.map((o) => o.mediaID)).toEqual([hex(1)]);
  });
});

const grouped = { separate: false };

describe('the names of what was tagged', () => {
  const list = [species('Bobcat', 'Lynx rufus'), { ...species('Unknown', ''), observationType: 'unknown' as const }, { ...species('Ghost', ''), observationType: 'blank' as const }];
  const p = person('Ana', 'ana').build();
  p.rows = {
    deployments: [deployment('AA01', 'Alpha', 31.8, -110.6)],
    media: [1, 2, 3, 4].map((i) => photo(i)),
    observations: [tag(1, 'animal', 'Lynx rufus'), tag(2, 'animal', 'Puma concolor'), tag(3, 'unknown'), { ...tag(4, 'blank'), count: '' }],
  };

  it('come from the lab’s list, else the scientific name; nothing in it counts no animal', () => {
    const model = buildModel([p], list);
    expect(model.species.map((s) => s.name)).toEqual(['Bobcat', 'Puma concolor', 'Unknown', 'Ghost']);
    expect([...model.detections.count]).toEqual([1, 1, 1, 0]);
    expect(photosOf(model).every((x) => x.tagged)).toBe(true);
  });

  it('count as species only when an animal is named, in every figure', () => {
    const q = person('Ana', 'ana').build();
    q.rows = { ...p.rows, media: [1, 2, 3, 4, 5].map((i) => photo(i)), observations: [...p.rows.observations, { ...tag(5, 'human', 'Homo sapiens'), count: '3' }] };
    const model = buildModel([q], list);
    const result = filter(model);
    expect(model.species.map((s) => s.observationType)).toEqual(['animal', 'animal', 'unknown', 'blank', 'human']);
    const o = { coords: 'latlon', precision: { method: 'round', digits: 2 }, separate: false } as const;
    expect(summarize(model, result, grouped)).toMatchObject({ species: 2, detections: 5, animals: 3, tagged: 5 });
    expect(locationRows(model, result, grouped)[0]).toMatchObject({ species: 2, detections: 5 });
    expect(binsOf(model, result)[0].richness).toBe(2);
    expect(peopleTable(model, result, o).rows[0][5]).toBe(2);
    const rows = speciesRows(model, result, grouped);
    expect(speciesCount(model, rows)).toBe('2 species · 3 other tags');
    expect(rows.reduce((n, r) => n + r.animals, 0)).toBe(3);
    expect(speciesTable(model, result, o).rows.map((r) => r[8]).sort()).toEqual(['animal', 'animal', 'blank', 'human', 'unknown']);
    expect(sectionValue(model, NO_FILTERS, 'species', false, inViewWithout(model, NO_FILTERS))).toBe('All 2 species');
    // Each can still be picked.
    expect(filter(model, { species: onlySpecies(model, ['human:']) }).photos).toHaveLength(1);
  });
});
