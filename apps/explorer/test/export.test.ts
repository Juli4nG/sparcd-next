import { strFromU8, unzipSync } from 'fflate';
import { parseTable } from '@sparcd/bucket';
import { describe, expect, it } from 'vitest';
import { camtrapPackage, peopleTable, csvFiles, detectionsTable, exportFileName, formulaSafe, locationsTable, onlyLocations, onlySpecies, photosTable, precisionWords, toUtm, resultForTag, speciesTable, spreadsheetTables, summaryTable, tableCsv, xlsxBlob, zipBlob, type Display, type ExportOptions, type FilterResult, type LoadedPerson, type Model, type ReportFacts } from '../src/data';
import { ownName } from '../src/lib/format';
import { tableOrder } from '../src/lib/tables';
import { built, person, deployment, filter, media, observation } from './support/fixtures';

const alpha = person('Alpha Basin', 'aaa')
  .upload('u1', {
    deployments: [deployment('AA01', 'Spring, "upper"', 12.56789, -100.23456)],
    media: [media('u1', 'a.jpg', 'AA01', '2023-01-01T22:10:00'), media('u1', 'b.jpg', 'AA01', '2023-01-02T10:00:00')],
    observations: [
      observation('u1', 'a.jpg', 'AA01', '', { common: 'Bobcat', scientific: 'Lynx rufus', count: 2 }),
      observation('u1', 'a.jpg', 'AA01', '', { common: 'Coyote', scientific: 'Canis latrans' }),
    ],
  })
  .upload('u2', {
    deployments: [deployment('0000', '', null, null)],
    media: [media('u2', 'c.jpg', '0000', '2024-01-01T10:00:00')],
  })
  .upload('u3', {
    deployments: [deployment('AA10', 'Wash', 12.4, -100.5)],
    media: [media('u3', 'd.jpg', 'AA10', '2024-02-01T06:00:00')],
    observations: [observation('u3', 'd.jpg', 'AA10', '', { common: 'Bobcat', scientific: 'Lynx rufus' })],
  });
const bravo = person('Bravo Flats', 'bbb').upload('v1', {
  deployments: [deployment('BB01', 'Mesa', 12.7, -100.1)],
  media: [media('v1', 'e.jpg', 'BB01', '2024-03-01T12:00:00')],
  observations: [observation('v1', 'e.jpg', 'BB01', '', { common: 'Coyote', scientific: 'Canis latrans' })],
});

const one = [alpha.build()];
const model = built(one);
const both = [alpha.build(), bravo.build()];
const multiModel = built(both);

const opts = (o: Partial<ExportOptions> = {}): ExportOptions => ({
  coords: 'latlon',
  precision: { method: 'round', digits: 2 },
  separate: false,
  ...o,
});
const lab = { title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] };
const facts: ReportFacts = {
  people: 'Alpha Basin',
  filters: 'No filters: all photos',
  prepared: '2026-10-19',
  preparedBy: 'fieldlead',
  coordinates: 'Coordinates rounded to 2 decimal places',
};
const column = (t: { columns: string[]; rows: unknown[][] }, name: string) => t.rows.map((r) => r[t.columns.indexOf(name)]);
const unzip = async (blob: Blob) => unzipSync(new Uint8Array(await blob.arrayBuffer()));

describe('the Locations sheet', () => {
  it('lists every location in view by ID, no location last, at the display precision', () => {
    const t = locationsTable(model, filter(model), opts());
    expect(t.columns).toEqual([
      'Location ID',
      'Location',
      'Range',
      'Latitude',
      'Longitude',
      'Photos',
      'Tagged',
      'Detections',
      'Species',
      'Active days',
      'First photo',
      'Last photo',
      'Identifiable photos',
      'Independent detections',
    ]);
    expect(t.rows).toEqual([
      ['AA01', 'Spring, "upper"', 'AA0', 12.57, -100.23, 2, 1, 2, 2, 2, '2023-01-01', '2023-01-02', 1, 2],
      ['AA10', 'Wash', 'AA1', 12.4, -100.5, 1, 1, 1, 1, 1, '2024-02-01', '2024-02-01', 1, 1],
      ['0000', 'No location set', null, null, null, 1, 0, 0, 0, 1, '2024-01-01', '2024-01-01', 0, 0],
    ]);
  });

  it('truncates when the display truncates, and never shows more digits than chosen', () => {
    const t = locationsTable(model, filter(model), opts({ precision: { method: 'truncate', digits: 1 } }));
    expect(column(t, 'Latitude').slice(0, 2)).toEqual([12.5, 12.4]);
    expect(column(t, 'Longitude').slice(0, 2)).toEqual([-100.2, -100.5]);
  });

  it('writes UTM as whole metres at the same precision', () => {
    const t = locationsTable(model, filter(model), opts({ coords: 'utm' }));
    expect(t.columns.slice(3, 6)).toEqual(['UTM zone', 'Easting', 'Northing']);
    const [zone, easting, northing] = t.rows[0].slice(3, 6);
    expect(zone).toBe('14N');
    expect(Number.isInteger(easting) && Number.isInteger(northing)).toBe(true);
  });

  it('names the people when several are open', () => {
    const t = locationsTable(multiModel, filter(multiModel), opts());
    expect(t.columns[0]).toBe('Person');
    expect(column(t, 'Person')).toEqual(['Alpha Basin', 'Alpha Basin', 'Bravo Flats', 'Alpha Basin']);
  });
});

describe('the Species, Photos and Detections sheets', () => {
  it('Species: most detected first, common and scientific names', () => {
    const t = speciesTable(model, filter(model), opts());
    expect(t.rows).toEqual([
      ['Bobcat', 'Lynx rufus', 2, 3, 2, 2, '2023-01-01', '2024-02-01', 'animal', 2, 66.7, 50],
      ['Coyote', 'Canis latrans', 1, 1, 1, 1, '2023-01-01', '2023-01-01', 'animal', 1, 33.3, 25],
    ]);
  });

  it('Photos: one row per photo in time order, species joined, coordinates at the display precision', () => {
    const t = photosTable(model, filter(model), opts());
    expect(column(t, 'File name')).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']);
    expect(t.rows[0].slice(0, 8)).toEqual(['2023-01-01 22:10:00', 'a.jpg', 'Bobcat, Coyote', 'Lynx rufus, Canis latrans', 3, 'Yes', 'AA01', 'Spring, "upper"']);
    expect(t.rows[1].slice(2, 6)).toEqual([null, null, null, 'No']);
    expect(t.rows[2].slice(6, 10)).toEqual(['0000', 'No location set', null, null]);
    expect(column(t, 'Latitude')[0]).toBe(12.57);
  });

  it("Photos and Detections: no Source column without old SPARC'd data", () => {
    expect(photosTable(model, filter(model), opts()).columns).toEqual([
      'Date and time',
      'File name',
      'Species',
      'Scientific name',
      'Count',
      'Tagged',
      'Location ID',
      'Location',
      'Latitude',
      'Longitude',
      'Range',
      'Upload',
    ]);
    expect(detectionsTable(multiModel, filter(multiModel), opts({ coords: 'utm' })).columns).toEqual([
      'Date and time',
      'File name',
      'Common name',
      'Scientific name',
      'Count',
      'Location ID',
      'Location',
      'Person',
      'UTM zone',
      'Easting',
      'Northing',
    ]);
  });

  it('follow the filters: a species filter keeps its photos, and their other species out', () => {
    const result = filter(model, { species: onlySpecies(model, ['Lynx rufus']) });
    expect(column(photosTable(model, result, opts()), 'Species')).toEqual(['Bobcat', 'Bobcat']);
    const d = detectionsTable(model, result, opts());
    expect(column(d, 'Common name')).toEqual(['Bobcat', 'Bobcat']);
    expect(column(d, 'Count')).toEqual([2, 1]);
  });
});

describe('the Summary sheet', () => {
  it('says what the report covers, then the numbers in view', () => {
    const t = summaryTable(model, filter(model), opts(), facts);
    expect(t.rows.slice(0, 5)).toEqual([
      ['People', 'Alpha Basin'],
      ['Filters', 'No filters: all photos'],
      ['Prepared', '2026-10-19'],
      ['Prepared by', 'fieldlead'],
      ['Coordinates', 'Coordinates rounded to 2 decimal places'],
    ]);
    const end = t.rows.findIndex((r) => !r.length);
    expect(Object.fromEntries(t.rows.slice(5, end))).toEqual({
      Locations: 3,
      Photos: 4,
      'Tagged photos': 2,
      'Untagged photos': 2,
      'Photos with identifiable animals': 2,
      Detections: 3,
      'Independent detections': 3,
      'Detection interval': '60 minutes',
      Species: 2,
      'Animals counted': 4,
      'Active days': 4,
      'First photo': '2023-01-01',
      'Last photo': '2024-02-01',
    });
    expect(t.rows[end + 1]).toEqual(['Definitions']);
    expect(t.rows.slice(end + 2).map((r) => r[0])).toEqual([
      'Photos with identifiable animals',
      'Independent detections',
      'Detection interval',
      'Per 100 camera-days',
    ]);
  });

  it('says when every tagged photo counts', () => {
    const t = summaryTable(model, filter(model), opts({ interval: 0 }), facts);
    expect(t.rows.find((r) => r[0] === 'Detection interval')![1]).toBe('None: every tagged photo counts');
  });

  it('adds the totals by person when several are open, less those the People filter unticks', () => {
    const others = multiModel.people.filter((c) => c.name !== 'Bravo Flats').map((c) => c.key);
    const t = summaryTable(multiModel, filter(multiModel), opts(), facts, others);
    const at = t.rows.findIndex((r) => r[0] === 'By person');
    expect(t.rows.slice(at + 1)).toEqual([
      ['Person', 'Locations', 'Photos', 'Tagged', 'Detections', 'Species', 'First photo', 'Last photo'],
      ['Bravo Flats', 1, 1, 1, 1, 1, '2024-03-01', '2024-03-01'],
    ]);
  });
});

describe('CSV files', () => {
  it('quote what needs quoting and end every line with CRLF', () => {
    const lines = tableCsv(locationsTable(model, filter(model), opts())).split('\r\n');
    expect(lines[1]).toBe('AA01,"Spring, ""upper""",AA0,12.57,-100.23,2,1,2,2,2,2023-01-01,2023-01-02,1,2');
    expect(lines.at(-1)).toBe('');
  });

  it('zip as the spreadsheet does, a file per sheet', async () => {
    const files = await unzip(await zipBlob(csvFiles(model, filter(model), opts(), facts)));
    expect(Object.keys(files)).toEqual([
      'summary.csv',
      'locations.csv',
      'species.csv',
      'species-by-location.csv',
      'species-by-range.csv',
      'photos.csv',
      'detections.csv',
    ]);
    expect(strFromU8(files['species.csv']).split('\r\n')[1]).toBe('Bobcat,Lynx rufus,2,3,2,2,2023-01-01,2024-02-01,animal,2,66.7,50');
    expect(strFromU8(files['locations.csv'])).not.toContain('12.56789');
  });
});

describe('the spreadsheet', () => {
  it('has the sheets Summary, Locations, Species, Photos and Detections, with coordinates at the display precision', async () => {
    const files = await unzip(await xlsxBlob(spreadsheetTables(model, filter(model), opts(), facts)));
    const workbook = strFromU8(files['xl/workbook.xml']);
    expect([...workbook.matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => m[1])).toEqual([
      'Summary',
      'Locations',
      'Species',
      'Species by location',
      'Species by range',
      'Photos',
      'Detections',
    ]);
    const sheets = Object.keys(files).filter((f) => f.startsWith('xl/worksheets/sheet')).map((f) => strFromU8(files[f]));
    const all = sheets.join('') + strFromU8(files['xl/sharedStrings.xml'] ?? new Uint8Array());
    expect(all).toContain('>12.57<');
    expect(all).toContain('>-100.23<');
    expect(all).not.toMatch(/12\.5678|100\.2345/);
  });
});

describe('the Camtrap DP package', () => {
  const pack = (result = filter(model), digits: number | null = 2) =>
    camtrapPackage(model, one, result, { coords: 'latlon', precision: { method: 'round', digits } }, {
      name: 'alpha-basin-2026-10-19',
      title: 'Alpha Basin',
      created: new Date('2026-10-19T12:00:00Z'), storage: 'https://server.example.org', lab,
      contributor: 'fieldlead',
      filters: 'No filters: all photos',
    });

  it('holds deployments, media, observations and datapackage.json', async () => {
    const files = await unzip(await zipBlob(pack()));
    expect(Object.keys(files)).toEqual(['deployments.csv', 'media.csv', 'observations.csv', 'datapackage.json']);
  });

  it('writes deployments with coordinates at the display precision, a blank where there are none', () => {
    const deployments = parseTable('deployments', pack()['deployments.csv']);
    expect(deployments.map((d) => [d.locationID, d.latitude, d.longitude])).toEqual([
      ['AA01', '12.57', '-100.23'],
      ['0000', '', ''],
      ['AA10', '12.4', '-100.5'],
    ]);
    expect(pack()['deployments.csv']).not.toContain('12.567890');
  });

  it('keeps only the photos in view, leaves out a species the filters hide, and keeps the cameras that saw none', () => {
    const files = pack(filter(model, { species: onlySpecies(model, ['Lynx rufus']) }));
    expect(parseTable('media', files['media.csv']).map((m) => m.fileName)).toEqual(['a.jpg', 'd.jpg']);
    expect(parseTable('observations', files['observations.csv']).map((o) => o.scientificName)).toEqual(['Lynx rufus', 'Lynx rufus']);
    expect(parseTable('deployments', files['deployments.csv']).map((d) => d.locationID)).toEqual(['AA01', '0000', 'AA10']);
  });

  it('goes by the last place of a photo the old storage lists at two', () => {
    const twice = [
      person('Canyon', 'old')
        .upload('u1', {
          deployments: [deployment('AA01', 'Spring', 12.5, -100.2), deployment('AA02', 'Wash', 12.6, -100.3)],
          media: [media('u1', 'a.jpg', 'AA01', '2023-01-01T10:00:00'), media('u1', 'a.jpg', 'AA02', '2023-01-01T10:00:00'), media('u1', 'b.jpg', 'AA01', '2023-01-01T11:00:00')],
        })
        .build(),
    ];
    const m = built(twice);
    const files = packageOf(m, twice, latlon2, filter(m, { locations: onlyLocations(m, ['id:AA01']) }));
    const ran = parseTable('deployments', files['deployments.csv']).map((d) => d.deploymentID);
    expect(ran).toEqual(['u1/AA01']);
    expect(parseTable('media', files['media.csv']).map((x) => [x.fileName, x.deploymentID])).toEqual([['b.jpg', 'u1/AA01']]);
  });

  it('describes itself with the Camtrap DP profile, its three resources and the coordinate precision', () => {
    const dp = JSON.parse(pack()['datapackage.json']);
    expect(dp.profile).toBe('https://raw.githubusercontent.com/tdwg/camtrap-dp/1.0/camtrap-dp-profile.json');
    for (const key of ['name', 'created', 'contributors', 'project', 'spatial', 'temporal', 'taxonomic', 'resources']) expect(dp).toHaveProperty(key);
    expect(dp.resources.map((r: { name: string; path: string }) => [r.name, r.path])).toEqual([
      ['deployments', 'deployments.csv'],
      ['media', 'media.csv'],
      ['observations', 'observations.csv'],
    ]);
    for (const r of dp.resources) {
      expect(r).toMatchObject({ profile: 'tabular-data-resource', format: 'csv' });
      expect(r.schema).toMatch(/^https:\/\/raw\.githubusercontent\.com\/tdwg\/camtrap-dp\/1\.0\/\w+-table-schema\.json$/);
    }
    expect(dp.project).toMatchObject({ title: 'Example Wildlife Lab', samplingDesign: 'opportunistic' });
    expect(dp.taxonomic.map((t: { scientificName: string }) => t.scientificName)).toEqual(['Canis latrans', 'Lynx rufus']);
    expect(dp.description).toContain('Coordinates rounded to 2 decimal places');
  });

  it('says so when the coordinates are exact', () => {
    expect(JSON.parse(pack(filter(model), null)['datapackage.json']).description).toContain('Coordinates as recorded.');
  });
});

describe('export file names', () => {
  const day = new Date(2026, 9, 9);
  it('use the viewer’s name over their own uploads, else "combined"', () => {
    expect(exportFileName('Alpha Basin', 'report.xlsx', day)).toBe('alpha-basin-2026-10-09-report.xlsx');
    expect(exportFileName('Ciénega del Río', 'csv.zip', day)).toBe('cienega-del-rio-2026-10-09-csv.zip');
    expect(exportFileName(null, 'camtrap-dp.zip', day)).toBe('combined-2026-10-09-camtrap-dp.zip');
    expect(exportFileName('***', 'csv.zip', day)).toBe('person-2026-10-09-csv.zip');
  });

  it('never name the one person a helper or partner sees', () => {
    const maya = [{ key: 'maya', name: 'Maya', bucket: 'sparcd-next-maya', old: false }];
    expect(exportFileName(ownName(maya, 'pat'), 'report.xlsx', day)).toBe('combined-2026-10-09-report.xlsx');
    expect(exportFileName(ownName(maya, 'maya'), 'report.xlsx', day)).toBe('maya-2026-10-09-report.xlsx');
  });
});

describe('the coordinate precision in words', () => {
  it('reads as people say it', () => {
    expect(precisionWords('latlon', { method: 'round', digits: 2 })).toBe('Coordinates rounded to 2 decimal places');
    expect(precisionWords('latlon', { method: 'truncate', digits: 1 })).toBe('Coordinates truncated to 1 decimal place');
    expect(precisionWords('latlon', { method: 'round', digits: 0 })).toBe('Coordinates rounded to whole degrees');
    expect(precisionWords('latlon', { method: 'round', digits: null })).toBe('Coordinates as recorded');
    expect(precisionWords('utm', { method: 'round', digits: 2 })).toBe('UTM from coordinates rounded to 2 decimal places');
    expect(precisionWords('utm', { method: 'truncate', digits: 5 })).toBe('UTM from coordinates truncated to 5 decimal places');
    expect(precisionWords('utm', { method: 'round', digits: null })).toBe('UTM from coordinates as recorded');
  });
});

// --- Positions, elevations, text, the tag switch, order and moved cameras --------

const latlon2: Display = { coords: 'latlon', precision: { method: 'round', digits: 2 } };
const utm2: Display = { ...latlon2, coords: 'utm' };
const packageOf = (m: Model, loaded: LoadedPerson[], display: Display, result: FilterResult = filter(m)) =>
  camtrapPackage(m, loaded, result, display, { name: 'test', title: 'Test', created: new Date('2026-10-19T12:00:00Z'), storage: 'https://server.example.org', lab, contributor: 'fieldlead', filters: '' });

describe('with UTM shown, the position is the one lat/long shows', () => {
  const loaded = [
    person('Twins', 'ttt')
      .upload('u1', {
        deployments: [deployment('TW01', 'North', 12.5651, -100.23456)],
        media: [media('u1', 'a.jpg', 'TW01', '2023-01-01T10:00:00')],
      })
      .upload('u2', {
        deployments: [deployment('TW02', 'South', 12.5672, -100.23456)],
        media: [media('u2', 'b.jpg', 'TW02', '2023-01-02T10:00:00')],
      })
      .build(),
  ];
  const m = built(loaded);
  const o = opts({ coords: 'utm' });

  it('in the Locations and Photos sheets, so two cameras that reduce alike read alike', () => {
    const utm = toUtm(12.57, -100.23);
    const at = ['14N', Math.round(utm.easting), Math.round(utm.northing)];
    expect(locationsTable(m, filter(m), o).rows.map((r) => r.slice(3, 6))).toEqual([at, at]);
    const p = photosTable(m, filter(m), o);
    const cols = ['UTM zone', 'Easting', 'Northing'].map((c) => p.columns.indexOf(c));
    expect(p.rows.map((r) => cols.map((i) => r[i]))).toEqual([at, at]);
  });

  it('in deployments.csv and the package coverage', () => {
    const files = packageOf(m, loaded, utm2);
    expect(parseTable('deployments', files['deployments.csv']).map((d) => [d.latitude, d.longitude])).toEqual([['12.57', '-100.23'], ['12.57', '-100.23']]);
    const dp = JSON.parse(files['datapackage.json']);
    expect(dp.spatial).toEqual({ type: 'Point', coordinates: [-100.23, 12.57] });
    expect(dp.description).toContain('UTM from coordinates rounded to 2 decimal places');
    expect(files['deployments.csv']).toBe(packageOf(m, loaded, latlon2)['deployments.csv']);
  });
});

describe('text a spreadsheet would run as a formula exports as text', () => {
  const loaded = [
    person('Risky', 'rrr')
      .upload('u1', {
        deployments: [deployment('-12', '=1+1', 12.5, -100.25)],
        media: [{ ...media('u1', '@a.jpg', '-12', '2023-01-01T10:00:00'), mediaComments: '+cmd' }],
        observations: [observation('u1', '@a.jpg', '-12', '', { common: '-Bobcat', scientific: 'Lynx rufus' })],
      })
      .build(),
  ];
  const m = built(loaded);

  it('prefixes =, +, -, @, tab and carriage return, and leaves plain numbers and other text alone', () => {
    expect(['=1+1', '+cmd', '-Bobcat', '@SUM(A1)', '\tx', '\rx'].map(formulaSafe)).toEqual([
      "'=1+1",
      "'+cmd",
      "'-Bobcat",
      "'@SUM(A1)",
      "'\tx",
      "'\rx",
    ]);
    expect(['-12', '-100.25', '+3', 'Willow', '', '2023-01-01'].map(formulaSafe)).toEqual(['-12', '-100.25', '+3', 'Willow', '', '2023-01-01']);
  });

  it('in the CSV files, with negative coordinates still plain numbers', () => {
    const lines = tableCsv(locationsTable(m, filter(m), opts())).split('\r\n');
    const cells = lines[1].split(',');
    expect(cells.slice(0, 2)).toEqual(['-12', "'=1+1"]);
    expect(cells.slice(3, 5)).toEqual(['12.5', '-100.25']);
    const species = tableCsv(speciesTable(m, filter(m), opts())).split('\r\n')[1];
    expect(species.startsWith("'-Bobcat,")).toBe(true);
    expect(tableCsv(photosTable(m, filter(m), opts()))).toContain(",'@a.jpg,");
  });

  it('in the spreadsheet, as string cells, never formulas, keeping the text as written', async () => {
    const files = await unzip(await xlsxBlob(spreadsheetTables(m, filter(m), opts(), facts)));
    const sheets = Object.keys(files).filter((f) => f.startsWith('xl/worksheets/sheet')).map((f) => strFromU8(files[f]));
    expect(sheets.join('')).not.toContain('<f>');
    const shared = [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((x) => x[1]);
    expect(shared).toContain('=1+1');
    expect(shared).toContain('-Bobcat');
    const locations = sheets[1];
    const nameCell = /<c r="B2"([^>]*)>/.exec(locations)![1];
    expect(nameCell).toContain('t="s"');
    expect(locations).toMatch(/<c r="E2"[^>]*><v>-100.25<\/v><\/c>/);
  });

  it('in the Camtrap DP files too, keeping every reference between them', () => {
    const files = packageOf(m, loaded, latlon2);
    const [dep] = parseTable('deployments', files['deployments.csv']);
    expect([dep.locationID, dep.locationName, dep.longitude]).toEqual(['-12', "'=1+1", '-100.25']);
    const [photo] = parseTable('media', files['media.csv']);
    expect([photo.fileName, photo.mediaComments, photo.deploymentID]).toEqual(["'@a.jpg", "'+cmd", dep.deploymentID]);
    const [obs] = parseTable('observations', files['observations.csv']);
    expect([obs.mediaID, obs.deploymentID]).toEqual([photo.mediaID, dep.deploymentID]);
  });
});

describe('a package of several people', () => {
  const files = packageOf(multiModel, both, latlon2);

  it('starts every ID with its person’s code, as two people can share one', () => {
    expect(parseTable('deployments', files['deployments.csv']).map((d) => d.deploymentID)).toEqual(['aaa-u1/AA01', 'aaa-u2/0000', 'aaa-u3/AA10', 'bbb-v1/BB01']);
    const [photo] = parseTable('media', files['media.csv']);
    expect([photo.mediaID, photo.deploymentID]).toEqual(['aaa-u1/a.jpg', 'aaa-u1/AA01']);
  });

  it('prefixes the events there are', () => {
    const withEvents = both.map((p) => ({ ...p, rows: { ...p.rows, observations: p.rows.observations.map((x, i) => ({ ...x, eventID: i ? '' : 'e1' })) } }));
    const events = parseTable('observations', packageOf(multiModel, withEvents, latlon2)['observations.csv']).map((x) => x.eventID);
    expect(events.sort()).toEqual(['', '', 'aaa-e1', 'bbb-e1']);
  });

  it('holds no photos: each filePath is a URL of a file that isn’t public, as Camtrap DP 1.0 allows', () => {
    const rows = parseTable('media', files['media.csv']);
    expect(rows[0].filePath).toBe('https://server.example.org/sparcd-next-aaa/Media/u1/a.jpg/a.jpg');
    for (const m of rows) {
      expect(m.filePath).toMatch(/^(?=^[^./~])(^((?!\.{2}).)*$).*$/);
      expect(m.filePublic).toBe('false');
    }
    expect(JSON.parse(files['datapackage.json']).description).toContain('Camtrap DP tables, without the photos');
  });

  it('gives the uncertainty of the rounding shown, or the lab’s own when that is larger', () => {
    const uncertainty = (own: string) => {
      const loaded = [person('Lab', 'lab').upload('u1', { deployments: [{ ...deployment('LL01', 'Lab', 12.5, -100.2), coordinateUncertainty: own }], media: [media('u1', 'a.jpg', 'LL01', '2024-01-01T10:00:00')] }).build()];
      return parseTable('deployments', packageOf(built(loaded), loaded, latlon2)['deployments.csv'])[0].coordinateUncertainty;
    };
    expect(['', '8', '8000'].map(uncertainty)).toEqual(['800', '800', '8000']);
  });
});

describe("the Photos view's tag switch", () => {
  it('keeps its photos and their detections, and leaves camera effort as it is', () => {
    const all = filter(model);
    const tagged = resultForTag(model, all, 'tagged');
    expect(column(photosTable(model, tagged, opts()), 'File name')).toEqual(['a.jpg', 'd.jpg']);
    expect(detectionsTable(model, tagged, opts()).rows).toHaveLength(3);
    expect(tagged.effort).toBe(all.effort);
    const untagged = resultForTag(model, all, 'untagged');
    expect(column(photosTable(model, untagged, opts()), 'File name')).toEqual(['b.jpg', 'c.jpg']);
    expect(detectionsTable(model, untagged, opts()).rows).toEqual([]);
    expect(resultForTag(model, all, 'all')).toBe(all);
  });

  it('counts only those photos in the summary', () => {
    const t = Object.fromEntries(summaryTable(model, resultForTag(model, filter(model), 'tagged'), opts(), facts).rows);
    expect([t.Photos, t['Tagged photos'], t['Untagged photos'], t.Detections]).toEqual([2, 2, 0, 3]);
  });

  it('limits the Camtrap DP package to their media and observations, and keeps every camera that ran', () => {
    const tagged = packageOf(model, one, latlon2, resultForTag(model, filter(model), 'tagged'));
    expect(parseTable('media', tagged['media.csv']).map((x) => x.fileName)).toEqual(['a.jpg', 'd.jpg']);
    expect(parseTable('observations', tagged['observations.csv'])).toHaveLength(3);
    expect(parseTable('deployments', tagged['deployments.csv']).map((d) => d.locationID)).toEqual(['AA01', '0000', 'AA10']);
    const untagged = packageOf(model, one, latlon2, resultForTag(model, filter(model), 'untagged'));
    expect(parseTable('media', untagged['media.csv']).map((x) => x.fileName)).toEqual(['b.jpg', 'c.jpg']);
    expect(parseTable('observations', untagged['observations.csv'])).toEqual([]);
    expect(parseTable('deployments', untagged['deployments.csv']).map((d) => d.locationID)).toEqual(['AA01', '0000', 'AA10']);
  });
});

describe("downloads follow each table's sort", () => {
  const sorted = (sorting: Parameters<typeof tableOrder>[1]) =>
    opts({ order: tableOrder({ model, display: opts(), totalDetections: 3 }, sorting, false) });
  const byDefault = { locations: [{ id: 'id', desc: false }], species: [{ id: 'dets', desc: true }], photos: [{ id: 'time', desc: true }] };

  it('lists locations, species and photos as the tables do', () => {
    const o = sorted({ ...byDefault, locations: [{ id: 'photos', desc: true }], species: [{ id: 'common', desc: true }] });
    expect(column(locationsTable(model, filter(model), o), 'Location ID')).toEqual(['AA01', '0000', 'AA10']);
    expect(column(speciesTable(model, filter(model), o), 'Common name')).toEqual(['Coyote', 'Bobcat']);
    // Newest first, as the Photos list opens.
    expect(column(photosTable(model, filter(model), o), 'File name')).toEqual(['d.jpg', 'c.jpg', 'b.jpg', 'a.jpg']);
    const csv = csvFiles(model, filter(model), o, facts);
    expect(csv['photos.csv'].split('\r\n').slice(1, 5).map((l) => l.split(',')[1])).toEqual(['d.jpg', 'c.jpg', 'b.jpg', 'a.jpg']);
  });

  it('keeps locations with no matching photos, last, in the same order as the table', () => {
    const coyotes = filter(model, { species: onlySpecies(model, ['Canis latrans']) });
    const ids = (o: ExportOptions) => column(locationsTable(model, coyotes, o), 'Location ID');
    // No order given: by ID, which leaves no location last among the rest.
    expect(ids(opts())).toEqual(['AA01', 'AA10', '0000']);
    expect(ids(sorted(byDefault))).toEqual(['AA01', '0000', 'AA10']);
    expect(ids(sorted({ ...byDefault, locations: [{ id: 'id', desc: true }] }))).toEqual(['AA01', 'AA10', '0000']);
    expect(column(locationsTable(model, coyotes, sorted(byDefault)), 'Photos')).toEqual([1, 0, 0]);
    const swapped = filter(model, { species: onlySpecies(model, ['Lynx rufus']) });
    expect(column(locationsTable(model, swapped, opts()), 'Location ID')).toEqual(['AA01', 'AA10', '0000']);
  });

  it("counts a person's locations with matching photos, as the Locations figure does", () => {
    const coyotes = filter(model, { species: onlySpecies(model, ['Canis latrans']) });
    expect(column(peopleTable(model, coyotes, opts()), 'Locations')).toEqual([1]);
    expect(summaryTable(model, coyotes, opts(), facts).rows.find((r) => r[0] === 'Locations')![1]).toBe(1);
  });

  it("keeps each photo's detections together, in the Photos order", () => {
    const o = sorted(byDefault);
    expect(column(detectionsTable(model, filter(model), o), 'File name')).toEqual(['d.jpg', 'a.jpg', 'a.jpg']);
    expect(column(detectionsTable(model, filter(model), opts()), 'File name')).toEqual(['a.jpg', 'a.jpg', 'd.jpg']);
  });

  it('carries the order into the workbook', () => {
    const tables = spreadsheetTables(model, filter(model), sorted({ ...byDefault, photos: [{ id: 'time', desc: false }] }), facts);
    expect(column(tables.find((t) => t.name === 'Photos')!, 'File name')).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']);
  });
});

describe('a camera that moved under one deployment ID', () => {
  const loaded = [
    person('Moved', 'mmm')
      .upload('u1', {
        deployments: [deployment('MV01', 'Moved', 12.5, -100.5)],
        media: [media('u1', 'm1.jpg', 'MV01', '2023-01-01T10:00:00')],
        observations: [observation('u1', 'm1.jpg', 'MV01', '', { common: 'Bobcat', scientific: 'Lynx rufus' })],
      })
      .upload('u2', {
        deployments: [deployment('MV01', 'Moved', 12.7, -100.7)],
        media: [media('u2', 'm2.jpg', 'MV01', '2023-06-01T10:00:00')],
        observations: [observation('u2', 'm2.jpg', 'MV01', '', { common: 'Coyote', scientific: 'Canis latrans' })],
      })
      .upload('u3', {
        deployments: [deployment('MV01', 'Moved', 12.5, -100.5)],
        media: [media('u3', 'm3.jpg', 'MV01', '2024-01-01T10:00:00')],
      })
      .build(),
  ];
  const m = built(loaded);

  it('keeps each position as its own deployment, and each photo at its own', () => {
    const files = packageOf(m, loaded, latlon2);
    expect(parseTable('deployments', files['deployments.csv']).map((d) => [d.deploymentID, d.latitude, d.longitude])).toEqual([
      ['u1/MV01', '12.5', '-100.5'],
      ['u2/MV01', '12.7', '-100.7'],
      ['u3/MV01', '12.5', '-100.5'],
    ]);
    expect(parseTable('media', files['media.csv']).map((x) => [x.fileName, x.deploymentID])).toEqual([
      ['m1.jpg', 'u1/MV01'],
      ['m2.jpg', 'u2/MV01'],
      ['m3.jpg', 'u3/MV01'],
    ]);
    expect(parseTable('observations', files['observations.csv']).map((o) => [o.scientificName, o.deploymentID])).toEqual([
      ['Lynx rufus', 'u1/MV01'],
      ['Canis latrans', 'u2/MV01'],
    ]);
  });

});
