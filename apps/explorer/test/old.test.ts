// The old SPARC'd bridge: v016 uploads made with packages/camtrap's writers,
// turned into Next rows and counted with Next's. Every ID, name, site code
// and coordinate here is made up.

import { serializeCsvRows, serializeDeployments, serializeMedia, serializeObservations, type Observation as OldObservation } from '@sparcd/camtrap';
import type { PackageRows, Species } from '@sparcd/bucket';
import { describe, expect, it } from 'vitest';
import {
  NO_FILTERS,
  applyFilters,
  buildModel,
  dataChecks,
  onlySpecies,
  parseLocalTimestamp,
  photosTable,
  speciesByLocationTable,
  speciesByRangeTable,
  summarize,
  type LoadedPerson,
} from '../src/data';
import { describeCheck } from '../src/lib/checkText';
import { pageTitle } from '../src/lib/format';
import { withOld, type OldData } from '../src/old/combine';
import { convertUpload, labSites, oldTimestamp, siteFinder, speciesMatcher, type OldContext } from '../src/old/convert';
import { loadCollections } from '../src/old/load';
import type { OldServer } from '../src/old/server';
import { deployment, media, observation, person } from './support/fixtures';

const UUID = '0c0ffee0-0000-4000-8000-00000000abcd';
const UPLOAD = `Collections/${UUID}/Uploads/2024.02.01.09.00.00_oldtagger/`;
const key = (file: string) => `${UPLOAD}${file}`;
const PHOENIX = 'America/Phoenix';

const LIST: Species[] = [
  { name: 'Mule Deer', scientificName: 'Odocoileus hemionus', speciesIconURL: '', keyBinding: null, observationType: 'animal' },
  { name: 'Person', scientificName: 'Homo sapiens', speciesIconURL: '', keyBinding: null, observationType: 'human' },
  { name: 'Ghost', scientificName: 'Casper', speciesIconURL: '', keyBinding: null, observationType: 'blank' },
  { name: 'Unknown', scientificName: 'Unknown', speciesIconURL: '', keyBinding: null, observationType: 'unknown' },
];

const SITES = [
  'locationID,locationName,latitude,longitude,coordinateUncertainty,deploymentGroups,siteCode',
  'mesa-tank,Mesa Tank,31.51,-110.23,800,area:East Range,XQZ07',
  'red-wash,Red Wash,31.6,-110.4,800,area:West Range,XQZ09',
  'red-wash-far,Red Wash Far,31.9,-110.9,800,area:West Range,XQZ09',
].join('\n');

const context = (over: Partial<OldContext> = {}): OldContext => ({
  findSite: siteFinder(labSites(SITES)),
  species: speciesMatcher(LIST),
  decimals: 2,
  timeZone: PHOENIX,
  from: '2024-01-01',
  to: '2024-12-31',
  ...over,
});

const oldDeployment = (code: string, name: string, lat: number | null, lon: number | null) =>
  serializeDeployments([{ deploymentId: `${UUID}:${code}`, locationId: code, locationName: name, latitude: lat, longitude: lon, elevation: 1200 }]);

const oldMedia = (code: string, photos: [string, string][]) =>
  serializeMedia(photos.map(([file, timestamp]) => ({ mediaId: key(file), deploymentId: `${UUID}:${code}`, mediaPath: key(file), fileName: file, timestamp, mimeType: 'image/jpeg' })));

const tag = (file: string, scientificName: string, count?: number, common = '', code = 'ABQ15', timestamp = ''): OldObservation => ({
  observationId: `${file}:0`,
  mediaId: key(file),
  deploymentId: `${UUID}:${code}`,
  timestamp,
  observationType: 'animal',
  scientificName,
  count,
  tags: common ? `[COMMONNAME:${common}]` : '',
});

function convert(files: { deployments: string; media: string; observations: string }, ctx = context()): PackageRows {
  const rows: PackageRows = { deployments: [], media: [], observations: [] };
  convertUpload(UPLOAD, files, ctx, rows);
  return rows;
}

const collection = (rows: PackageRows, name = 'Canyon Cameras'): LoadedPerson => ({
  code: `old-${UUID}`,
  name,
  bucket: `sparcd-${UUID}`,
  rows,
  old: { storage: 'https://old.example.org' },
});

const oldData = (people: LoadedPerson[], species: Species[] = []): OldData => ({ people, species, from: '2024-01-01', to: '2024-12-31', failed: 0 });

/** Next and old together, as the Explorer builds its model. */
function combined(next: LoadedPerson[], old: OldData) {
  const { counted, species, inBoth } = withOld(next, old, LIST);
  return buildModel(counted, species, inBoth);
}

describe('an old upload as Next rows', () => {
  const ctx = context();
  const rows = convert(
    {
      deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.512345, -110.234567),
      media: oldMedia('ABQ15', [
        ['IMG001.JPG', '2024-01-10T08:00:00'],
        ['IMG002.JPG', '2024-01-10T08:00:30'],
        ['IMG003.JPG', '2024-01-10T22:15:00'],
        ['IMG004.JPG', '2024-01-11T06:00:00'],
        ['IMG005.JPG', '2023-06-01T06:00:00'],
        ['IMG006.JPG', '2024-01-12T07:00:00'],
      ]),
      observations: serializeObservations([
        tag('IMG001.JPG', 'odocoileus hemionus ', 2, 'Mule Deer'),
        // What the old Uploader wrote for a photo nobody had tagged.
        tag('IMG002.JPG', ''),
        tag('IMG003.JPG', 'Casper', 1, 'Ghost'),
        tag('IMG004.JPG', 'Felis catus', 1, 'House Cat'),
        tag('IMG005.JPG', 'Odocoileus hemionus', 1, 'Mule Deer'),
        tag('IMG006.JPG', 'Homo sapiens', 1, 'Human'),
      ]),
    },
    ctx,
  );
  const model = combined([], oldData([collection(rows)], ctx.species.extra()));

  it('keeps the photos in the dates, with IDs from the collection and the upload', () => {
    expect(model.photos.map((p) => p.fileName)).toEqual(['IMG001.JPG', 'IMG002.JPG', 'IMG003.JPG', 'IMG004.JPG', 'IMG006.JPG']);
    expect(model.photos[0].mediaID).toBe(key('IMG001.JPG'));
    expect(model.photos[0].original).toBe(key('IMG001.JPG'));
    expect(model.uploads.map((u) => u.id)).toEqual([`${UUID}/2024.02.01.09.00.00_oldtagger/ABQ15`]);
    expect(model.people).toEqual([{ key: `old-${UUID}`, name: 'Canyon Cameras', bucket: `sparcd-${UUID}`, old: true }]);
  });

  it("names tags by the lab's list, Casper as Ghost, and others by their old common name", () => {
    const named = (file: string) => {
      const p = model.photos.find((x) => x.fileName === file)!;
      return p.detections.map((d) => {
        const s = model.species[model.detections[d].species];
        return [s.name, s.scientificName, s.observationType, model.detections[d].count];
      });
    };
    expect(named('IMG001.JPG')).toEqual([['Mule Deer', 'Odocoileus hemionus', 'animal', 2]]);
    expect(named('IMG002.JPG')).toEqual([]);
    expect(named('IMG003.JPG')).toEqual([['Ghost', '', 'blank', 0]]);
    expect(named('IMG004.JPG')).toEqual([['House Cat', 'Felis catus', 'animal', 1]]);
    expect(named('IMG006.JPG')).toEqual([['Person', 'Homo sapiens', 'human', 1]]);
    expect(model.photos.find((p) => p.fileName === 'IMG002.JPG')!.tagged).toBe(false);
  });

  it('rounds an unknown site as the lab rounds, with its uncertainty, and takes its range from the code', () => {
    expect(rows.deployments[0]).toMatchObject({
      locationID: 'ABQ15',
      locationName: 'Arroyo 15',
      latitude: '31.51',
      longitude: '-110.23',
      coordinateUncertainty: '800',
      deploymentGroups: 'area:ABQ',
    });
    expect(model.sites[0]).toMatchObject({ range: 'ABQ', groupKey: 'id:ABQ15', position: { lat: 31.51, lon: -110.23, digits: 2 } });
  });

  it('keeps exact positions when the lab keeps them', () => {
    const exact = convert({ deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.512345, -110.234567), media: oldMedia('ABQ15', [['a.jpg', '2024-01-10T08:00:00']]), observations: '' }, context({ decimals: undefined }));
    expect(exact.deployments[0]).toMatchObject({ latitude: '31.512345', longitude: '-110.234567' });
    expect(exact.deployments[0].coordinateUncertainty).toBeUndefined();
  });

  it('takes no location from 0000', () => {
    const none = convert({ deployments: oldDeployment('0000', '', null, null), media: oldMedia('0000', [['a.jpg', '2024-01-10T08:00:00']]), observations: '' });
    expect(none.deployments[0]).toMatchObject({ locationID: '0000', latitude: '', longitude: '' });
    expect(buildModel([collection(none)], []).sites[0].noLocation).toBe(true);
  });
});

describe("the lab's sites", () => {
  const at = (code: string, name: string, lat: number, lon: number, ctx = context()) =>
    convert({ deployments: oldDeployment(code, name, lat, lon), media: oldMedia(code, [['a.jpg', '2024-03-01T08:00:00']]), observations: '' }, ctx).deployments[0];

  it("use the lab site's ID, name, position and range for its code, in any case", () => {
    expect(at('xqz07', 'Old name', 31.512399, -110.234599)).toMatchObject({
      locationID: 'mesa-tank',
      locationName: 'Mesa Tank',
      latitude: '31.51',
      longitude: '-110.23',
      coordinateUncertainty: '800',
      deploymentGroups: 'area:East Range',
    });
  });

  it('tell a repeated code apart by name, then by the nearest position', () => {
    expect(at('XQZ09', 'Red Wash Far', 31.6, -110.4).locationID).toBe('red-wash-far');
    expect(at('XQZ09', 'Somewhere', 31.88, -110.91).locationID).toBe('red-wash-far');
    expect(at('XQZ09', 'Somewhere', 31.61, -110.41).locationID).toBe('red-wash');
  });

  it('match the locationID of a site with no siteCode', () => {
    const ctx = context({ findSite: siteFinder(labSites('locationID,locationName,latitude,longitude,deploymentGroups\nabq15,Arroyo,31.5,-110.2,area:South\n')) });
    expect(at('ABQ15', 'Arroyo 15', 31.512345, -110.234567, ctx)).toMatchObject({ locationID: 'abq15', deploymentGroups: 'area:South' });
  });

  it('group old photos with Next photos at the same lab site', () => {
    const next = person('Ana', 'ana')
      .upload('u1', { deployments: [deployment('mesa-tank', 'Mesa Tank', 31.51, -110.23)], media: [media('u1', 'n.jpg', 'mesa-tank', '2024-03-02T08:00:00-07:00')] })
      .build();
    const old = convert({ deployments: oldDeployment('XQZ07', 'Old', 31.5, -110.2), media: oldMedia('XQZ07', [['a.jpg', '2024-03-01T08:00:00']]), observations: '' });
    const model = combined([next], oldData([collection(old)]));
    expect(new Set(model.sites.map((s) => s.groupKey))).toEqual(new Set(['id:MESA-TANK']));
  });
});

describe('old camera times', () => {
  it('keep the wall clock the old apps showed, with the offset Next writes', () => {
    expect(oldTimestamp('2024-01-10T08:00:00', PHOENIX)).toBe('2024-01-10T08:00:00-07:00');
    expect(oldTimestamp('2024-07-01 23:30:00', 'America/Denver')).toBe('2024-07-01T23:30:00-06:00');
    expect(oldTimestamp('2024-01-01T08:00:00', 'America/Denver')).toBe('2024-01-01T08:00:00-07:00');
    // The web Uploader's own offset is kept as written.
    expect(oldTimestamp('2024-07-01T23:30:00.000-06:00', PHOENIX)).toBe('2024-07-01T23:30:00-06:00');
    // The oldest files wrote an instant: its wall clock in the upload's zone.
    expect(oldTimestamp('2024-01-10T15:00:00.000Z', PHOENIX)).toBe('2024-01-10T08:00:00-07:00');
    expect(oldTimestamp('2024-01-11T05:30:00Z', PHOENIX)).toBe('2024-01-10T22:30:00-07:00');
    expect(['', 'unknown', '2024-01-10'].map((t) => oldTimestamp(t, PHOENIX))).toEqual([null, null, null]);
  });

  it('give the same camera-local date and hour as the text', () => {
    const t = parseLocalTimestamp(oldTimestamp('2024-01-10T23:59:59', PHOENIX)!)!;
    expect([t.date, t.hour]).toEqual(['2024-01-10', 23]);
    const z = parseLocalTimestamp(oldTimestamp('2024-01-11T05:30:00Z', PHOENIX)!)!;
    expect([z.date, z.hour]).toEqual(['2024-01-10', 22]);
  });

  it("take a photo's time from its tags when its own is empty", () => {
    const rows = convert({
      deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.5, -110.2),
      media: oldMedia('ABQ15', [['a.jpg', '']]),
      observations: serializeObservations([tag('a.jpg', 'Odocoileus hemionus', 1, 'Mule Deer', 'ABQ15', '2024-05-05T05:05:05')]),
    });
    expect(rows.media.map((m) => m.timestamp)).toEqual(['2024-05-05T05:05:05-07:00']);
  });

  it("drop a photo whose time can't be one, with its tags, and keep the rest of its upload", () => {
    expect(['2024-01-10T25:00:00', '2024-02-30T08:00:00', '2024-01-10T08:60:00', '2024-01-10T25:30:00Z'].map((t) => oldTimestamp(t, PHOENIX))).toEqual([
      null,
      null,
      null,
      null,
    ]);
    const rows = convert({
      deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.5, -110.2),
      media: oldMedia('ABQ15', [
        ['a.jpg', '2024-01-10T08:00:00'],
        ['b.jpg', '2024-01-10T25:00:00'],
        ['c.jpg', '2024-01-10T09:00:00'],
      ]),
      observations: serializeObservations([tag('b.jpg', 'Odocoileus hemionus', 1, 'Mule Deer')]),
    });
    expect(rows.media.map((m) => m.fileName)).toEqual(['a.jpg', 'c.jpg']);
    expect(rows.observations).toEqual([]);
    expect(rows.deployments.map((d) => d.deploymentID)).toEqual([rows.media[0].deploymentID]);
  });

  it('leave out all of an upload that fails partway', () => {
    const into: PackageRows = { deployments: [], media: [], observations: [] };
    const failing = context({
      species: {
        match: () => {
          throw new Error('unreadable tag');
        },
        extra: () => [],
      },
    });
    const files = {
      deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.5, -110.2),
      media: oldMedia('ABQ15', [
        ['a.jpg', '2024-01-10T08:00:00'],
        ['b.jpg', '2024-01-10T09:00:00'],
      ]),
      observations: serializeObservations([tag('b.jpg', 'Odocoileus hemionus', 1, 'Mule Deer')]),
    };
    expect(() => convertUpload(UPLOAD, files, failing, into)).toThrow('unreadable tag');
    expect(into).toEqual({ deployments: [], media: [], observations: [] });
  });
});

describe('reading a collection', () => {
  it('reads every upload, and keeps the photos taken in the dates where the camera was', async () => {
    // Deployment bounds an old writer left in UTC: Jan 31 in the evening in Phoenix is Feb 1 in UTC.
    const deployments = serializeCsvRows([
      [`${UUID}:ABQ15`, 'ABQ15', 'Arroyo 15', '-110.2', '31.5', '0', '2024-02-01T02:00:00Z', '2024-02-01T16:00:00Z', ...Array(15).fill('')],
    ]);
    const files: Record<string, string> = {
      [key('UploadMeta.json')]: '{}',
      [key('deployments.csv')]: deployments,
      [key('media.csv')]: oldMedia('ABQ15', [
        ['evening.jpg', '2024-01-31T19:30:00'],
        ['morning.jpg', '2024-02-01T08:00:00'],
      ]),
      [key('observations.csv')]: '',
    };
    const server = {
      endpoint: 'https://old.example.org',
      listFolders: async () => [UPLOAD],
      getText: async (_bucket: string, k: string) => files[k] ?? null,
    } as unknown as OldServer;
    const lab = { title: 'Example Wildlife Lab', timeZone: PHOENIX, shareLicenses: [] };
    const settings = { lab, species: LIST, sitesCsv: null, from: '2024-01-31', to: '2024-01-31' };
    const data = await loadCollections(server, [{ uuid: UUID, bucket: `sparcd-${UUID}`, name: 'Canyon Cameras' }], settings, () => {});
    expect(data.failed).toBe(0);
    expect(data.people[0].rows.media.map((m) => m.fileName)).toEqual(['evening.jpg']);
  });
});

describe('a photo in both old SPARC\'d and Next', () => {
  const nextPerson = (tagged: boolean) =>
    person('Ana', 'ana')
      .upload('u1', {
        deployments: [deployment('abq15', 'Arroyo', 31.5, -110.2)],
        media: [media('u1', 'img001.jpg', 'abq15', '2024-01-10T08:00:00-07:00'), media('u1', 'other.jpg', 'abq15', '2024-01-10T09:00:00-07:00')],
        observations: tagged ? [observation('u1', 'img001.jpg', 'abq15', '', { common: 'Mule Deer', scientific: 'Odocoileus hemionus' })] : [],
      })
      .build();
  const oldCollection = (tagged: boolean) =>
    collection(
      convert({
        deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.5, -110.2),
        media: oldMedia('ABQ15', [['IMG001.JPG', '2024-01-10T08:00:00'], ['IMG009.JPG', '2024-01-10T08:00:00']]),
        observations: tagged ? serializeObservations([tag('IMG001.JPG', 'Odocoileus hemionus', 3, 'Mule Deer')]) : '',
      }),
    );
  const nextCopy = (name: string, tagged: boolean) =>
    person(name, name.toLowerCase())
      .upload('u1', {
        deployments: [deployment('abq15', 'Arroyo', 31.5, -110.2)],
        media: [media('u1', 'img001.jpg', 'abq15', '2024-01-10T08:00:00-07:00')],
        observations: tagged ? [observation('u1', 'img001.jpg', 'abq15', '', { common: 'Mule Deer', scientific: 'Odocoileus hemionus' })] : [],
      })
      .build();
  const sources = (next: boolean, old: boolean) => {
    const model = combined([nextPerson(next)], oldData([oldCollection(old)]));
    const one = model.photos.filter((p) => p.fileName.toLowerCase() === 'img001.jpg');
    return { model, kept: one.map((p) => (model.people[p.person].old ? 'old' : 'next')) };
  };

  it('counts once: the tagged copy, or Next when both or neither are tagged', () => {
    expect(sources(false, false).kept).toEqual(['next']);
    expect(sources(true, false).kept).toEqual(['next']);
    expect(sources(false, true).kept).toEqual(['old']);
    expect(sources(true, true).kept).toEqual(['next']);
    expect(sources(false, false).model.photos).toHaveLength(3);
  });

  it('counts once when two people in Next have it too: the tagged copy, Next first, else the first Next copy', () => {
    const kept = (next: LoadedPerson[], oldTagged: boolean) => {
      const model = combined(next, oldData([oldCollection(oldTagged)]));
      const one = model.photos.filter((p) => p.fileName.toLowerCase() === 'img001.jpg');
      return { model, by: one.map((p) => model.people[p.person].name) };
    };
    expect(kept([nextCopy('Ana', false), nextCopy('Ben', false)], true).by).toEqual(['Canyon Cameras']);
    expect(kept([nextCopy('Ana', false), nextCopy('Ben', true)], true).by).toEqual(['Ben']);
    expect(kept([nextCopy('Ana', false), nextCopy('Ben', false)], false).by).toEqual(['Ana']);
    const { model } = kept([nextCopy('Ana', false), nextCopy('Ben', false)], false);
    expect(model.inBoth).toBe(2);
    expect(dataChecks(model).map((c) => describeCheck(model, c).text)).toContain("2 photos were in both old SPARC'd and Next; each counted once.");
  });

  it('leaves a photo two people in Next have, and the old storage not, as it is', () => {
    const other = collection(
      convert({ deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.5, -110.2), media: oldMedia('ABQ15', [['IMG009.JPG', '2024-01-10T08:00:00']]), observations: '' }),
    );
    const model = combined([nextCopy('Ana', false), nextCopy('Ben', false)], oldData([other]));
    expect(model.photos.map((p) => p.fileName).sort()).toEqual(['IMG009.JPG', 'img001.jpg', 'img001.jpg']);
    expect(model.inBoth).toBe(0);
  });

  it('says so in the data checks', () => {
    const { model } = sources(false, true);
    expect(model.inBoth).toBe(1);
    expect(dataChecks(model).map((c) => describeCheck(model, c).text)).toContain("1 photo was in both old SPARC'd and Next; each counted once.");
  });

  it('names the source of each photo in the Photos sheet', () => {
    const { model } = sources(false, true);
    const t = photosTable(model, applyFilters(model, NO_FILTERS), { coords: 'latlon', precision: { method: 'round', digits: 2 }, separate: false });
    const source = t.columns.indexOf('Source');
    expect(t.rows.map((r) => [r[1], r[source]])).toEqual([
      ['IMG001.JPG', 'Canyon Cameras'],
      ['IMG009.JPG', 'Canyon Cameras'],
      ['other.jpg', 'Next'],
    ]);
  });
});

describe('independent detections', () => {
  const at = (file: string, site: string, time: string, scientific?: string) => ({
    m: media('u1', file, site, `2024-04-01T${time}:00-07:00`),
    o: scientific
      ? [{ ...observation('u1', file, site, '', { scientific }), ...(scientific === 'Homo sapiens' && { observationType: 'human' }) }]
      : [],
  });
  const shots = [
    at('a', 'S1', '08:00', 'Lynx rufus'),
    at('b', 'S1', '08:30', 'Lynx rufus'),
    // Exactly the interval after the one before: the same detection.
    at('c', 'S1', '09:30', 'Lynx rufus'),
    // A minute more: a new one.
    at('d', 'S1', '10:31', 'Lynx rufus'),
    // Chained 50 minutes apart: one detection over hours.
    at('e', 'S2', '08:00', 'Lynx rufus'),
    at('f', 'S2', '08:50', 'Lynx rufus'),
    at('g', 'S2', '09:40', 'Lynx rufus'),
    at('h', 'S2', '10:30', 'Lynx rufus'),
    at('i', 'S2', '10:40', 'Homo sapiens'),
    at('j', 'S2', '10:45'),
  ];
  const ana = person('Ana', 'ana')
    .upload('u1', {
      deployments: [deployment('S1', 'One', 31.5, -110.2, 'North'), deployment('S2', 'Two', 31.6, -110.3, 'South')],
      media: shots.map((s) => s.m),
      observations: shots.flatMap((s) => s.o),
    })
    .build();
  const list: Species[] = [...LIST, { name: 'Bobcat', scientificName: 'Lynx rufus', speciesIconURL: '', keyBinding: null, observationType: 'animal' }];
  const model = buildModel([ana], list);
  const all = applyFilters(model, NO_FILTERS);
  const independent = (interval: number, result = all) => summarize(model, result, { separate: false, interval }).independent;

  it('start after a gap longer than the interval, compared with the photo before', () => {
    expect(independent(60)).toBe(4);
    expect(independent(5)).toBe(9);
  });

  it('count every tagged photo with an interval of 0', () => {
    expect(independent(0)).toBe(9);
  });

  it('follow the species filter', () => {
    expect(independent(60, applyFilters(model, { ...NO_FILTERS, species: onlySpecies(model, ['Lynx rufus']) }))).toBe(3);
  });

  it('count photos with an animal or a person, not Ghost or Unknown', () => {
    const blank = person('Ben', 'ben')
      .upload('u2', {
        deployments: [deployment('S3', 'Three', 31.7, -110.4)],
        media: [media('u2', 'k', 'S3', '2024-04-01T08:00:00-07:00'), media('u2', 'l', 'S3', '2024-04-01T09:00:00-07:00')],
      })
      .build();
    blank.rows.observations.push(
      { ...observation('u2', 'k', 'u2/S3'), observationType: 'blank', scientificName: '', count: '' },
      { ...observation('u2', 'l', 'u2/S3'), observationType: 'unknown', scientificName: '' },
    );
    const both = buildModel([ana, blank], list);
    expect(summarize(both, applyFilters(both, NO_FILTERS), { separate: false }).identifiable).toBe(9);
    const noPeople = applyFilters(both, { ...NO_FILTERS, species: { hidden: ['human:'], hideUntagged: false } });
    expect(summarize(both, noPeople, { separate: false }).identifiable).toBe(8);
  });

  it('make the Species by location and by range sheets', () => {
    const o = { coords: 'latlon' as const, precision: { method: 'round' as const, digits: 2 }, separate: false, interval: 60 };
    const byLocation = speciesByLocationTable(model, all, o);
    expect(byLocation.columns).toEqual(['Common name', 'Scientific name', 'S1', 'S2', 'Total', 'Locations with detections']);
    expect(byLocation.rows).toEqual([
      ['Bobcat', 'Lynx rufus', 2, 1, 3, 2],
      ['Person', 'Homo sapiens', null, 1, 1, 1],
    ]);
    const byRange = speciesByRangeTable(model, all, o);
    expect(byRange.columns).toEqual(['Common name', 'Scientific name', 'North', 'South', 'Total', 'Ranges with detections']);
    expect(byRange.rows).toEqual([
      ['Bobcat', 'Lynx rufus', 2, 1, 3, 2],
      ['Person', 'Homo sapiens', null, 1, 1, 1],
    ]);
  });
});

describe('the page title', () => {
  const photo = (name: string, file: string) =>
    person(name, name.toLowerCase())
      .upload('u1', { deployments: [deployment('abq15', 'Arroyo', 31.5, -110.2)], media: [media('u1', file, 'abq15', '2024-01-10T08:00:00-07:00')] })
      .build();
  const old = oldData([collection(convert({ deployments: oldDeployment('ABQ15', 'Arroyo 15', 31.5, -110.2), media: oldMedia('ABQ15', [['IMG009.JPG', '2024-01-10T08:00:00']]), observations: '' }))]);
  const title = (next: LoadedPerson[], data: OldData) => pageTitle(combined(next, data).people, 'Example Wildlife Lab');

  it("counts the people in Next, not the old collections", () => {
    expect(title([photo('Ana', 'a.jpg')], old)).toEqual({ title: 'Example Wildlife Lab', more: null });
    expect(title([photo('Ana', 'a.jpg'), photo('Ben', 'b.jpg')], old)).toEqual({ title: 'Example Wildlife Lab', more: '2 people' });
    expect(title([photo('Ana', 'a.jpg')], oldData([]))).toEqual({ title: 'Ana', more: null });
  });
});
