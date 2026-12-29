// The meanings the numbers rest on (spec, Data layer §5).

import { describe, expect, it } from 'vitest';
import { NO_LOCATION_NAME, locationRows, onlyLocations, onlySpecies, summarize } from '../src/data';
import { binsOf, deployment, fileNames, filter, media, modelOf, observation, person, photosOf } from './support/fixtures';

const TS = '2024-01-01T10:00:00';
const grouped = { separate: false };

describe('location ID 0000 or empty', () => {
  const model = modelOf(
    person()
      .upload('u1', {
        deployments: [deployment('AA01', 'Alpha', 12.5, -100.25)],
        media: [media('u1', 'a.jpg', 'AA01', TS)],
      })
      .upload('u2', {
        // Coordinates on a 0000 row are not a position.
        deployments: [deployment('0000', 'Unknown', 12.9, -100.9)],
        media: [media('u2', 'b.jpg', '0000', TS)],
        observations: [observation('u2', 'b.jpg', '0000', TS, { common: 'Javelina' })],
      })
      .upload('u3', { deployments: [deployment('', '', null, null)], media: [media('u3', 'c.jpg', '', TS)] })
  );
  const result = filter(model);

  it('stays in every count', () => {
    expect(summarize(model, result, grouped)).toMatchObject({ photos: 3, tagged: 1, species: 1, locations: 2 });
  });

  it('is one flagged "No location set" row with no position', () => {
    const none = locationRows(model, result, grouped).find((r) => r.noLocation)!;
    expect(none).toMatchObject({ name: NO_LOCATION_NAME, position: null, photos: 2 });
  });

  it('never reaches the map', () => {
    expect(binsOf(model, result).map((b) => b.locationNames)).toEqual([['Alpha']]);
  });
});

describe('years and dates', () => {
  const model = modelOf(
    person().upload('u1', {
      deployments: [deployment('AA01', 'Alpha', 12.5, -100.25)],
      media: [
        media('u1', 'tagged.jpg', 'AA01', '2023-12-31T23:30:00-07:00'),
        media('u1', 'untagged.jpg', 'AA01', '2025-01-01T00:10:00+05:00'),
      ],
      observations: [observation('u1', 'tagged.jpg', 'AA01', '2023-12-31T23:30:00-07:00', { common: 'Owl' })],
    }),
  );

  it('come from media timestamps, so untagged photos count', () => {
    expect(fileNames(model, filter(model, { years: [2025] }).photos)).toEqual(['untagged.jpg']);
    expect(model.dateSpan).toEqual({ first: '2023-12-31', last: '2025-01-01' });
  });

  it('use the camera-local date with no UTC conversion', () => {
    expect(photosOf(model).map((p, i) => [p.date, model.photos.year[i], model.photos.hour[i]])).toEqual([
      ['2023-12-31', 2023, 23],
      ['2025-01-01', 2025, 0],
    ]);
  });
});

describe('active days', () => {
  const model = modelOf(
    person()
      .upload('u1', {
        deployments: [deployment('AA01', 'Alpha', 12.5, -100.25)],
        media: [
          media('u1', 'a1.jpg', 'AA01', '2024-01-01T08:00:00'),
          media('u1', 'a2.jpg', 'AA01', '2024-01-01T20:00:00'),
          media('u1', 'a3.jpg', 'AA01', '2024-01-03T08:00:00'),
          media('u1', 'undated.jpg', 'AA01', ''),
        ],
        observations: [observation('u1', 'a3.jpg', 'AA01', '2024-01-03T08:00:00', { common: 'Owl' })],
      })
      .upload('u2', {
        deployments: [deployment('BB01', 'Bravo', 12.9, -100.9)],
        media: [media('u2', 'b1.jpg', 'BB01', '2024-01-01T09:00:00')],
      }),
  );

  it('count distinct (location, local date) pairs with a photo', () => {
    expect(summarize(model, filter(model), grouped).activeDays).toBe(3);
  });

  it('follow location and date filters but not the species filter: they measure camera effort', () => {
    expect(summarize(model, filter(model, { locations: onlyLocations(model, ['id:AA01']) }), grouped).activeDays).toBe(2);
    expect(summarize(model, filter(model, { dateFrom: '2024-01-02' }), grouped).activeDays).toBe(1);
    const owls = summarize(model, filter(model, { species: onlySpecies(model, ['Owl']) }), grouped);
    expect(owls).toMatchObject({ photos: 1, activeDays: 3 });
  });
});

describe('mountain range', () => {
  it('is the first three characters of the location ID', () => {
    const model = modelOf(
      person().upload('u1', {
        deployments: [deployment('SRX07', 'Alpha', 12.5, -100.25)],
        media: [media('u1', 'a.jpg', 'SRX07', TS)],
      }),
    );
    expect(model.sites[0].range).toBe('SRX');
    expect(locationRows(model, filter(model), grouped)[0].range).toBe('SRX');
  });
});

