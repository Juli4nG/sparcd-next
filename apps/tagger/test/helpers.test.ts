import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { serializeTable, signIn, tagRows, type Media, type Observation, type Session, type Species, type Tag } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { helperNote, readHelpers } from '../src/data/helpers';
import { NOTHING } from '../src/data/tags';

const s3 = fakeS3();
let ana: Session;
const OLD = 'a'.repeat(26);
const NEW = 'b'.repeat(26);
const OTHER = 'c'.repeat(26);
const TIDY = 'd'.repeat(26);
const MANY = 'e'.repeat(26);
const id = 'juniper-draw_2026-11-17';
const pine = 'pine-flat_2026-11-19';
const photo = (c: string, deploymentID = id): Media => ({
  mediaID: c.repeat(64), deploymentID, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${c.repeat(64)}/IMG.JPG`, filePublic: 'true', fileMediatype: 'image/jpeg',
});
const [a, b, elsewhere] = [photo('a'), photo('b'), photo('e', 'owl-canyon_2026-11-18')];
const [c, d] = [photo('c', pine), photo('d', pine)];
/** A helper's rows as the share package numbers its upload. */
const rows = (share: string, m: Media, code: string, scientificName: string, extra: Partial<Observation> = {}): Observation[] =>
  tagRows({ ...m, deploymentID: `${share}-1` }, [{ observationType: 'animal', scientificName, count: 1 }], code).map((o) => ({ ...o, ...extra }));
const put = (share: string, name: string, text: string) => ana.bucket.putText(`shared/${share}/tags/${name}`, text);
const tag = (scientificName: string, by: string) => ({ key: scientificName, observationType: 'animal', scientificName, count: 1, by });
/** Several tags on one photo in one file, numbered in this order. */
const many = (share: string, m: Media, code: string, tags: Tag[]) => tagRows({ ...m, deploymentID: `${share}-1` }, tags, code);
const animals = (n: number, from = 0): Tag[] => Array.from({ length: n }, (_, i) => ({ observationType: 'animal', scientificName: `Species ${from + i}` }));
/** The lab's list: every animal these files name, but for one a helper made up. */
const LAB: Species[] = ['Canis latrans', 'Lynx rufus', 'Odocoileus hemionus', 'Ursus americanus', 'Taxidea taxus', 'Nasua narica', ...animals(41).map((t) => t.scientificName!)].map(
  (scientificName) => ({ name: scientificName, scientificName, speciesIconURL: '', keyBinding: null, observationType: 'animal' }),
);

beforeAll(async () => {
  vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => s3.fetch(new Request(input, init)));
  ana = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
  const recipe = (share: string, deploymentID: string, expiresAt: string) => ({
    id: share, createdAt: '2026-11-01T09:00:00-07:00', expiresAt, deploymentIDs: [deploymentID], positionDecimals: 1, image: 'view',
  });
  await ana.bucket.putText(
    'shares.json',
    JSON.stringify({
      shares: [
        recipe(OLD, id, '2026-11-08T09:00:00-07:00'),
        recipe(NEW, id, '2099-01-01T09:00:00-07:00'),
        recipe(OTHER, elsewhere.deploymentID, '2099-01-01T09:00:00-07:00'),
        recipe(TIDY, pine, '2099-01-01T09:00:00-07:00'),
        recipe(MANY, pine, '2099-01-01T09:00:00-07:00'),
      ],
    }),
  );
  await put(OLD, 'ben.csv', serializeTable('observations', [...rows(OLD, a, 'ben', 'Canis latrans', { eventID: 'x' }), ...rows(OLD, b, 'ben', 'Lynx rufus')]));
  await put(NEW, 'ben.csv', serializeTable('observations', rows(NEW, a, 'ben', 'Odocoileus hemionus')));
  await put(
    OLD,
    'carl.csv',
    serializeTable('observations', [
      ...rows(OLD, a, 'carl', 'Ursus americanus', { classifiedBy: 'mallory' }),
      ...rows(OLD, b, 'carl', 'Taxidea taxus', { deploymentID: `${OLD}-2` }),
      ...rows(OLD, elsewhere, 'carl', 'Nasua narica'),
      ...rows(OLD, b, 'carl', 'Bos taurus', { observationType: 'vehicle' }),
    ]),
  );
  await put(NEW, 'dan.csv', 'observationID,mediaID\n"unclosed');
  await put(NEW, 'notes.csv.txt', serializeTable('observations', rows(NEW, b, 'eve', 'Lynx rufus')));
  await put(OTHER, 'ben.csv', serializeTable('observations', rows(OTHER, elsewhere, 'ben', 'Nasua narica')));
  await put(
    TIDY,
    'ben.csv',
    serializeTable('observations', [
      ...many(TIDY, c, 'ben', [
        { observationType: 'animal', scientificName: 'Lynx rufus', count: 1 },
        { observationType: 'animal', scientificName: 'Lynx rufus', count: 3 },
        { observationType: 'blank' },
        { observationType: 'animal', scientificName: '' },
        ...animals(12),
      ]),
      ...many(TIDY, d, 'ben', [{ observationType: 'blank' }, { observationType: 'blank' }]),
    ]),
  );
  // Two photos in the upload: 40 rows is the most a file may hold.
  await put(MANY, 'carl.csv', serializeTable('observations', many(MANY, c, 'carl', animals(41))));
  await put(MANY, 'dan.csv', serializeTable('observations', many(MANY, c, 'dan', animals(40))));
});
afterAll(() => vi.unstubAllGlobals());

it("reads every share's drop box, ended ones too, crediting the file name and keeping only the upload's photos", async () => {
  const helpers = await readHelpers(ana.bucket, [a, b], LAB, [], id);
  expect([...helpers.keys()]).toEqual([id]);
  expect(helpers.get(id)).toEqual([
    // The later share wins for a photo both cover; event IDs belong to the share's copy and are dropped.
    { code: 'ben', tags: new Map([[a.mediaID, [tag('Odocoileus hemionus', 'ben')]], [b.mediaID, [tag('Lynx rufus', 'ben')]]]) },
    // Credited to the file's name, not its classifiedBy; the wrong upload number, another photo and an unknown type are skipped.
    { code: 'carl', tags: new Map([[a.mediaID, [tag('Ursus americanus', 'carl')]]]) },
  ]);
});

it('groups by upload when reading for Home', async () => {
  const helpers = await readHelpers(ana.bucket, [a, b, elsewhere], LAB, []);
  expect([...helpers.keys()].sort()).toEqual([id, elsewhere.deploymentID]);
  expect(helpers.get(elsewhere.deploymentID)).toEqual([{ code: 'ben', tags: new Map([[elsewhere.mediaID, [tag('Nasua narica', 'ben')]]]) }]);
});

it("keeps each photo's tags as the owner could have made them", async () => {
  const helpers = (await readHelpers(ana.bucket, [c, d], LAB, [], pine)).get(pine)!;
  // The first of a repeated species, no empty animal, no Nothing beside a species, and at most 10.
  expect(helpers.find((h) => h.code === 'ben')!.tags).toEqual(
    new Map([
      [c.mediaID, [tag('Lynx rufus', 'ben'), ...animals(9).map((t) => tag(t.scientificName!, 'ben'))]],
      [d.mediaID, [{ key: 'blank', observationType: 'blank', scientificName: '', count: 1, by: 'ben' }]],
    ]),
  );
});

it('skips a file with more than 20 rows per photo of the upload', async () => {
  const helpers = (await readHelpers(ana.bucket, [c, d], LAB, [], pine)).get(pine)!;
  expect(helpers.map((h) => h.code)).toEqual(['ben', 'dan']);
  expect(helpers[1].tags.get(c.mediaID)).toHaveLength(10);
});

it('downloads at most 4 tags files at a time', async () => {
  const getCached = ana.bucket.getCached.bind(ana.bucket);
  let open = 0;
  let most = 0;
  vi.spyOn(ana.bucket, 'getCached').mockImplementation(async (key, parse) => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setTimeout(resolve, 5));
    open--;
    return getCached(key, parse);
  });
  await readHelpers(ana.bucket, [a, b, c, d, elsewhere], LAB, []);
  vi.restoreAllMocks();
  expect(most).toBe(4);
});

it("skips a helper's animal that isn't on the lab's list, and keeps Human and Unknown", async () => {
  await put(
    NEW,
    'gus.csv',
    serializeTable('observations', [
      ...rows(NEW, a, 'gus', 'Not A Real Species'),
      ...many(NEW, b, 'gus', [{ observationType: 'human', scientificName: 'Homo sapiens', count: 1 }, { observationType: 'unknown', count: 1 }]),
    ]),
  );
  const gus = (await readHelpers(ana.bucket, [a, b], LAB, [], id)).get(id)!.find((h) => h.code === 'gus')!;
  expect(gus.tags).toEqual(
    new Map([
      [
        b.mediaID,
        [
          { key: 'Homo sapiens', observationType: 'human', scientificName: 'Homo sapiens', count: 1, by: 'gus' },
          { key: 'unknown', observationType: 'unknown', scientificName: '', count: 1, by: 'gus' },
        ],
      ],
    ]),
  );
});

it("keeps an animal the lab renamed or dropped when the owner has tagged it, matching names without case or outer spaces", async () => {
  await put(
    NEW,
    'hal.csv',
    serializeTable('observations', [
      ...many(NEW, a, 'hal', [
        { observationType: 'animal', scientificName: ' odocoileus HEMIONUS ', count: 1 },
        { observationType: 'animal', scientificName: 'puma concolor', count: 1 },
      ]),
      ...many(NEW, b, 'hal', [
        { observationType: 'animal', scientificName: 'Taxidea taxus', count: 1 },
        { observationType: 'animal', scientificName: 'Not A Real Species', count: 1 },
      ]),
    ]),
  );
  // The lab has since renamed Puma concolor and dropped Taxidea taxus; the owner tagged both before.
  const lab = [...LAB.filter((s) => s.scientificName !== 'Taxidea taxus'), { ...LAB[0], name: 'Cougar', scientificName: 'Puma concolor couguar' }];
  const own = tagRows(elsewhere, [{ observationType: 'animal', scientificName: 'Puma concolor', count: 1 }, { observationType: 'animal', scientificName: 'Taxidea taxus', count: 1 }], 'ana');
  const hal = (await readHelpers(ana.bucket, [a, b], lab, own, id)).get(id)!.find((h) => h.code === 'hal')!;
  expect(hal.tags).toEqual(
    new Map([
      [a.mediaID, [tag('Odocoileus hemionus', 'hal'), tag('Puma concolor', 'hal')]],
      [b.mediaID, [tag('Taxidea taxus', 'hal')]],
    ]),
  );
});

it("helperNote says how many of a helper's photos the owner hasn't tagged yet, and why the counts differ", () => {
  const ben = { code: 'ben', tags: new Map([a, b, c].map((m) => [m.mediaID, [NOTHING]])) };
  const used = [{ ...NOTHING, by: 'ben' }];
  expect(helperNote(ben, () => undefined)).toBe('ben tagged 3, all waiting for you');
  expect(helperNote(ben, (id) => (id === a.mediaID ? [NOTHING] : []))).toBe("ben tagged 3: 2 waiting for you, 1 you'd tagged already");
  expect(helperNote(ben, () => [NOTHING])).toBe("ben tagged 3, all of them you'd tagged already");
  expect(helperNote(ben, () => used)).toBe('ben tagged 3, and you used them all');
  expect(helperNote(ben, (id) => (id === a.mediaID ? used : id === b.mediaID ? [NOTHING] : undefined))).toBe("ben tagged 3: 1 waiting for you, 1 you used, 1 you'd tagged already");
});
