import { describe, expect, it } from 'vitest';
import { listKeys, locationRows, only, summarize } from '../src/data';
import { built, cellsOf, deployment, filter, media, modelOf, observation, person, photosOf } from './support/fixtures';

const A = person('Alpha set', 'aaa').upload('u1', {
  deployments: [deployment('SR07', 'Spring', 12.5, -100.25)],
  media: [media('u1', 'a1.jpg', 'SR07', '2023-01-01T10:00:00'), media('u1', 'a2.jpg', 'SR07', '2023-02-01T10:00:00')],
  observations: [observation('u1', 'a1.jpg', 'SR07', '', { common: 'Bobcat', scientific: 'Lynx rufus' })],
});
const B = person('Bravo set', 'bbb')
  .upload('u1', {
    deployments: [deployment('SR07', 'Spring', 12.5, -100.25)],
    media: [media('u1', 'b1.jpg', 'SR07', '2024-01-01T10:00:00')],
  })
  .upload('u2', {
    deployments: [deployment('XY01', 'Elsewhere', 12.9, -100.9)],
    media: [media('u2', 'b2.jpg', 'XY01', '2024-03-01T10:00:00')],
  });

describe('several people open together', () => {
  const model = modelOf([A, B]);
  const result = filter(model);

  it('keep each row’s person', () => {
    expect(model.people.map((c) => c.name)).toEqual(['Alpha set', 'Bravo set']);
    expect(photosOf(model).map((p) => [p.fileName, p.person])).toEqual([
      ['a1.jpg', 0],
      ['a2.jpg', 0],
      ['b1.jpg', 1],
      ['b2.jpg', 1],
    ]);
    expect(new Set(model.sites.map((s) => s.person))).toEqual(new Set([0, 1]));
  });

  it('group one location ID across people', () => {
    const rows = locationRows(model, result, { separate: false });
    const spring = rows.find((r) => r.key === 'id:SR07')!;
    expect(spring).toMatchObject({ ids: ['SR07'], people: [0, 1], photos: 3 });
  });

  it('split by person too when each location ID shows separately', () => {
    const rows = locationRows(model, result, { separate: true });
    expect(rows.filter((r) => r.name === 'Spring').map((r) => [r.people, r.photos])).toEqual([
      [[0], 2],
      [[1], 1],
    ]);
  });

  it('filter by person and total per person', () => {
    const onlyB = filter(model, { people: only(listKeys(model, 'people'), ['bbb']) });
    expect(onlyB.photos.map((i) => photosOf(model)[i].fileName)).toEqual(['b1.jpg', 'b2.jpg']);
    expect(summarize(model, result, { separate: false }).byPerson).toEqual([
      { person: 0, photos: 2, tagged: 1, detections: 1 },
      { person: 1, photos: 2, tagged: 0, detections: 0 },
    ]);
  });

  it('share one hex grid', () => {
    const { cells } = cellsOf(model);
    expect(model.sites.flatMap((s, i) => (s.name === 'Spring' ? [cells[i]] : []))).toEqual([cells[0], cells[0]]);
  });

  it('give the same model for the same people in any open', () => {
    expect(built([A.build(), B.build()])).toEqual(model);
  });
});

