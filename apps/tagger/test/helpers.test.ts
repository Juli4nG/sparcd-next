import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { serializeTable, signIn, tagRows, type Media, type Observation, type Session } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { readHelpers } from '../src/data/helpers';

const s3 = fakeS3();
let ana: Session;
const OLD = 'a'.repeat(26);
const NEW = 'b'.repeat(26);
const OTHER = 'c'.repeat(26);
const id = 'juniper-draw_2026-11-17';
const photo = (c: string, deploymentID = id): Media => ({
  mediaID: c.repeat(64), deploymentID, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${c.repeat(64)}/IMG.JPG`, filePublic: 'true', fileMediatype: 'image/jpeg',
});
const [a, b, elsewhere] = [photo('a'), photo('b'), photo('e', 'owl-canyon_2026-11-18')];
/** A helper's rows as the share package numbers its upload. */
const rows = (share: string, m: Media, code: string, scientificName: string, extra: Partial<Observation> = {}): Observation[] =>
  tagRows({ ...m, deploymentID: `${share}-1` }, [{ observationType: 'animal', scientificName, count: 1 }], code).map((o) => ({ ...o, ...extra }));
const put = (share: string, name: string, text: string) => ana.bucket.putText(`shared/${share}/tags/${name}`, text);
const tag = (scientificName: string, by: string) => ({ key: scientificName, observationType: 'animal', scientificName, count: 1, by });

beforeAll(async () => {
  vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => s3.fetch(new Request(input, init)));
  ana = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
  const recipe = (share: string, deploymentID: string, expiresAt: string) => ({
    id: share, createdAt: '2026-11-01T09:00:00-07:00', expiresAt, deploymentIDs: [deploymentID], positionDecimals: 1, image: 'view',
  });
  await ana.bucket.putText(
    'shares.json',
    JSON.stringify({
      shares: [recipe(OLD, id, '2026-11-08T09:00:00-07:00'), recipe(NEW, id, '2099-01-01T09:00:00-07:00'), recipe(OTHER, elsewhere.deploymentID, '2099-01-01T09:00:00-07:00')],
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
});
afterAll(() => vi.unstubAllGlobals());

it("reads every share's drop box, ended ones too, crediting the file name and keeping only the upload's photos", async () => {
  const helpers = await readHelpers(ana.bucket, [a, b], id);
  expect([...helpers.keys()]).toEqual([id]);
  expect(helpers.get(id)).toEqual([
    // The later share wins for a photo both cover; event IDs belong to the share's copy and are dropped.
    { code: 'ben', tags: new Map([[a.mediaID, [tag('Odocoileus hemionus', 'ben')]], [b.mediaID, [tag('Lynx rufus', 'ben')]]]) },
    // Credited to the file's name, not its classifiedBy; the wrong upload number, another photo and an unknown type are skipped.
    { code: 'carl', tags: new Map([[a.mediaID, [tag('Ursus americanus', 'carl')]]]) },
  ]);
});

it('groups by upload when reading for Home', async () => {
  const helpers = await readHelpers(ana.bucket, [a, b, elsewhere]);
  expect([...helpers.keys()].sort()).toEqual([id, elsewhere.deploymentID]);
  expect(helpers.get(elsewhere.deploymentID)).toEqual([{ code: 'ben', tags: new Map([[elsewhere.mediaID, [tag('Nasua narica', 'ben')]]]) }]);
});
