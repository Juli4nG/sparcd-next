import { describe, expect, it } from 'vitest';
import {
  checkBadTimestamps,
  checkMoved,
  checkNearDuplicateIds,
  checkNoCoordinates,
  checkNoLocation,
  checkSharedLocations,
  dataChecks,
} from '../src/data';
import { person, deployment, media, modelOf, observation } from './support/fixtures';

const TS = '2024-01-01T10:00:00';

const clean = () =>
  person().upload('u1', {
    deployments: [deployment('AA01', 'Alpha', 12.5, -100.25)],
    media: [media('u1', 'a.jpg', 'AA01', TS)],
  });

describe('data checks', () => {
  it('find nothing in clean data', () => {
    expect(dataChecks(modelOf(clean()))).toEqual([]);
  });

  it('count photos with no location, how many are untagged, and their years', () => {
    const model = modelOf(
      clean()
        .upload('u2', {
          deployments: [deployment('0000', 'Unknown', null, null)],
          media: [media('u2', 'b.jpg', '0000', '2025-03-01T10:00:00'), media('u2', 'c.jpg', '0000', '2026-01-01T10:00:00')],
          observations: [observation('u2', 'b.jpg', '0000', '', { common: 'Owl' })],
        }),
    );
    expect(checkNoLocation(model)).toEqual([{ kind: 'no-location', photos: 2, untagged: 1, years: [2025, 2026] }]);
  });

  it('find one location ID at more than one coordinate pair and count the pairs', () => {
    const model = modelOf(
      clean()
        .upload('u2', { deployments: [deployment('AA01', 'Alpha', 12.75, -100.25)], media: [media('u2', 'b.jpg', 'AA01', TS)] })
        .upload('u3', { deployments: [deployment('AA01', 'Alpha moved', 12.75, -100.5)], media: [media('u3', 'c.jpg', 'AA01', TS)] })
        // Same position under another name is not a move.
        .upload('u4', { deployments: [deployment('BB01', 'Bravo', 12.9, -100.9)], media: [media('u4', 'd.jpg', 'BB01', TS)] })
        .upload('u5', { deployments: [deployment('BB01', 'Bravo renamed', 12.9, -100.9)], media: [media('u5', 'e.jpg', 'BB01', TS)] }),
    );
    expect(checkMoved(model)).toEqual([{ kind: 'moved', locationId: 'AA01', pairs: 3, sites: [0, 1, 2] }]);
  });

  it('take an exact position and the same one rounded by the lab as one place', () => {
    const at = (lat: number, lon: number, coordinateUncertainty: string) => ({ ...deployment('AA01', 'Alpha', lat, lon), coordinateUncertainty });
    const model = (second: ReturnType<typeof at>) =>
      modelOf(
        person()
          .upload('u1', { deployments: [at(31.75, -110.62, '')], media: [media('u1', 'a.jpg', 'AA01', TS)] })
          .upload('u2', { deployments: [second], media: [media('u2', 'b.jpg', 'AA01', TS)] }),
      );
    expect(checkMoved(model(at(31.8, -110.6, '8000')))).toEqual([]);
    expect(checkMoved(model(at(31.9, -110.6, '8000')))).toHaveLength(1);
  });

  it('find near-duplicate IDs: the same after uppercasing and dropping punctuation', () => {
    const model = modelOf(
      clean()
        .upload('u2', { deployments: [deployment('aa-01', 'Alpha', 12.5, -100.25)], media: [media('u2', 'b.jpg', 'aa-01', TS)] })
        .upload('u3', { deployments: [deployment('AB01', 'Other', 12.6, -100.3)], media: [media('u3', 'c.jpg', 'AB01', TS)] }),
    );
    expect(checkNearDuplicateIds(model)).toEqual([{ kind: 'near-duplicate-ids', ids: ['AA01', 'aa-01'] }]);
  });

  // aa01 is AA01 written in lowercase: one location.
  const lowercase = () => clean().upload('u2', { deployments: [deployment('aa01', 'Alpha', 12.5, -100.25)], media: [media('u2', 'b.jpg', 'aa01', TS)] });

  it('leave IDs that differ only in case out of near-duplicates, and name each near-duplicate location once', () => {
    expect(checkNearDuplicateIds(modelOf(lowercase()))).toEqual([]);
    const dashed = modelOf(
      lowercase().upload('u3', { deployments: [deployment('AA-01', 'Alpha', 12.5, -100.25)], media: [media('u3', 'c.jpg', 'AA-01', TS)] }),
    );
    expect(checkNearDuplicateIds(dashed)).toEqual([{ kind: 'near-duplicate-ids', ids: ['AA-01', 'AA01'] }]);
  });

  it('find a camera moved under an ID written in another case', () => {
    const model = modelOf(
      clean().upload('u2', { deployments: [deployment('aa01', 'Alpha', 12.75, -100.25)], media: [media('u2', 'b.jpg', 'aa01', TS)] }),
    );
    expect(checkMoved(model)).toEqual([{ kind: 'moved', locationId: 'AA01', pairs: 2, sites: [0, 1] }]);
  });

  it('find deployments with a location ID but no usable coordinates', () => {
    const model = modelOf(
      clean()
        .upload('u2', { deployments: [deployment('CC01', 'Charlie', null, null)], media: [media('u2', 'b.jpg', 'CC01', TS)] })
        .upload('u3', { deployments: [deployment('DD01', 'Delta', 120, 200)], media: [media('u3', 'c.jpg', 'DD01', TS)] }),
    );
    expect(checkNoCoordinates(model).map((c) => [model.sites[c.site].locationId, c.deployments])).toEqual([
      ['CC01', 1],
      ['DD01', 1],
    ]);
  });

  it('find the same location ID in more than one open person, with each person’s dates', () => {
    const a = person('A', 'aaa').upload('u1', {
      deployments: [deployment('SR07', 'Spring', 12.5, -100.25)],
      media: [media('u1', 'a.jpg', 'SR07', '2023-01-05T10:00:00'), media('u1', 'b.jpg', 'SR07', '2023-06-05T10:00:00')],
    });
    const b = person('B', 'bbb').upload('u1', {
      deployments: [deployment('SR07', 'Spring', 12.5, -100.25)],
      media: [media('u1', 'c.jpg', 'SR07', '2024-02-01T10:00:00')],
    });
    expect(checkSharedLocations(modelOf([a, b]))).toEqual([
      {
        kind: 'shared-location',
        ids: ['SR07'],
        spans: [
          { person: 0, first: '2023-01-05', last: '2023-06-05' },
          { person: 1, first: '2024-02-01', last: '2024-02-01' },
        ],
      },
    ]);
    expect(checkSharedLocations(modelOf(a))).toEqual([]);
  });

  it('leave a person with no photos at a location out of its check, and keep one with no dated photos', () => {
    const at = (name: string, code: string, ...taken: string[]) =>
      person(name, code).upload('u1', {
        deployments: [deployment('SR07', 'Spring', 12.5, -100.25)],
        media: taken.map((t, i) => media('u1', `${i}.jpg`, 'SR07', t)),
      });
    const a = at('A', 'aaa', '2023-01-05T10:00:00');
    expect(checkSharedLocations(modelOf([a, at('B', 'bbb')]))).toEqual([]);
    expect(checkSharedLocations(modelOf([a, at('B', 'bbb'), at('C', 'ccc', '')]))).toMatchObject([
      { spans: [{ person: 0, first: '2023-01-05' }, { person: 2, first: null, last: null }] },
    ]);
  });

  it('find timestamps that do not parse, per upload', () => {
    const model = modelOf(
      clean().upload('u2', {
        deployments: [deployment('AA01', 'Alpha', 12.5, -100.25)],
        media: [media('u2', 'b.jpg', 'AA01', '0000-00-00T00:00:00'), media('u2', 'c.jpg', 'AA01', ''), media('u2', 'd.jpg', 'AA01', TS)],
      }),
    );
    expect(checkBadTimestamps(model)).toEqual([{ kind: 'bad-timestamps', upload: 1, photos: [1, 2] }]);
  });

  it('list every check, photos with no location first', () => {
    const model = modelOf(
      clean()
        .upload('u2', { deployments: [deployment('0000', '', null, null)], media: [media('u2', 'b.jpg', '0000', TS)] })
        .upload('u3', { deployments: [deployment('AA01', 'Alpha', 12.75, -100.25)], media: [media('u3', 'c.jpg', 'AA01', 'bad')] }),
    );
    expect(dataChecks(model).map((c) => c.kind)).toEqual(['no-location', 'moved', 'bad-timestamps']);
  });
});

