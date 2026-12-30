import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { labTagsKey, savePackage, serializeTable, signIn, tagRows, type Deployment, type Lab, type LabMember, type Media, type Session, type Tag } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { readLabUploads, readLabUploadsOnce } from '../src/lab';

const lab: Lab = { title: 'Example Lab', timeZone: 'America/Phoenix', shareLicenses: [] };
const JUNIPER = 'juniper-draw_2026-11-17';
const OWL = 'owl-canyon_2026-11-19';
const deployment = (deploymentID: string): Deployment => ({
  deploymentID, locationID: deploymentID.split('_')[0], latitude: '12.3', longitude: '-98.8', deploymentGroups: '',
  deploymentStart: '2026-11-02T06:00:00-07:00', deploymentEnd: `${deploymentID.slice(-10)}T07:00:00-07:00`,
});
const photo = (c: string, deploymentID: string, fileMediatype = 'image/jpeg'): Media => ({
  mediaID: c.repeat(64), deploymentID, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${c.repeat(64)}/IMG.JPG`, filePublic: 'true', fileMediatype,
});
const bobcat: Tag = { observationType: 'animal', scientificName: 'Lynx rufus', count: 1 };
const rows = (m: Media, code: string) => tagRows(m, [bobcat], code, { timestamp: '2026-11-19T09:00:00-07:00' });
const SPECIES = [{ name: 'Bobcat', scientificName: 'Lynx rufus', speciesIconURL: '', keyBinding: null, observationType: 'animal' }];

const s3 = { current: fakeS3() };
let ben: Session;
let ana: LabMember;
let cal: LabMember;
const labWith = (tagging: boolean) => async () => Response.json({ tagging, people: [ana, cal].map((p) => ({ code: p.code, name: p.name, bucket: p.bucket.name })) });
const [a, b, c] = ['a', 'b', 'c'].map((x) => photo(x, JUNIPER));

beforeEach(async () => {
  s3.current = fakeS3();
  vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => s3.current.fetch(new Request(input, init)));
  const session = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ben', 'pw');
  ana = { code: 'ana', name: 'Ana', bucket: session.bucket.other('sparcd-next-ana') };
  cal = { code: 'cal', name: 'Cal', bucket: session.bucket.other('sparcd-next-cal') };
  ben = { ...session, code: 'ben', gate: labWith(true) };
  await session.settings.putText('species.json', JSON.stringify(SPECIES));
  // Ana tagged a, Ben tagged b, and c is untagged.
  await savePackage(ana.bucket, { deployments: () => [deployment(JUNIPER)], media: () => [a, b, c], observations: () => rows(a, 'ana') }, { personName: 'Ana', lab });
  await ana.bucket.putText(labTagsKey(JUNIPER, 'ben'), serializeTable('observations', rows(b, 'ben')));
  // Cal's one upload is a video that Dee tagged.
  const video = photo('d', OWL, 'video/mp4');
  await savePackage(cal.bucket, { deployments: () => [deployment(OWL)], media: () => [video] }, { personName: 'Cal', lab });
  await cal.bucket.putText(labTagsKey(OWL, 'dee'), serializeTable('observations', rows(video, 'dee')));
});
afterEach(() => vi.unstubAllGlobals());

it("counts everyone's tags on each upload, and this person's apart", async () => {
  const { uploads, failed } = await readLabUploads(ben);
  expect(uploads.map((u) => [u.by.name, u.deployment.deploymentID, u.counts, u.mine])).toEqual([
    ['Ana', JUNIPER, { files: 3, videos: 0, tagged: 2 }, 1],
    ['Cal', OWL, { files: 1, videos: 1, tagged: 1 }, 0],
  ]);
  expect(failed).toEqual([]);
});

it('counts a photo a helper tagged Human, which the gate shows as not public, as tagged', async () => {
  await savePackage(ana.bucket, { media: () => [a, b, { ...c, filePublic: 'false' }] }, { personName: 'Ana', lab });
  const { uploads } = await readLabUploads(ben);
  expect(uploads[0].counts).toEqual({ files: 3, videos: 0, tagged: 3 });
});

it('is empty when /-/lab lists nobody, after asking only that', async () => {
  ben = { ...ben, gate: async () => Response.json({ tagging: false, people: [] }) };
  const before = s3.current.requests.length;
  expect(await readLabUploads(ben)).toEqual({ uploads: [], failed: [] });
  expect(s3.current.requests.length).toBe(before);
});

it('lists the uploads of someone who only sees an area, with none to tag', async () => {
  ben = { ...ben, gate: labWith(false) };
  const { uploads } = await readLabUploads(ben);
  expect(uploads.map((u) => [u.by.code, u.taggable])).toEqual([
    ['ana', false],
    ['cal', false],
  ]);
});

it("lists a paused person's uploads for an admin, marked as taking no tags", async () => {
  const lab = labWith(true);
  const people = [{ code: 'ana', status: 'paused' }, { code: 'cal', status: 'active' }];
  ben = { ...ben, admin: true, gate: async (path) => (path === '/-/admin/people' ? Response.json(people) : lab()) };
  const { uploads } = await readLabUploads(ben);
  expect(uploads.map((u) => [u.by.code, u.taggable])).toEqual([
    ['ana', false],
    ['cal', true],
  ]);
});

it('reads the lab once for each sign-in', async () => {
  const first = readLabUploadsOnce(ben);
  expect(readLabUploadsOnce(ben)).toBe(first);
  expect(readLabUploadsOnce({ ...ben })).not.toBe(first);
  await first;
});

it("names whose package couldn't be read, and keeps the others'", async () => {
  await ana.bucket.putText('media.csv', 'mediaID\n"unclosed');
  const { uploads, failed } = await readLabUploads(ben);
  expect(failed.map((p) => p.name)).toEqual(['Ana']);
  expect(uploads.map((u) => u.by.name)).toEqual(['Cal']);
});
