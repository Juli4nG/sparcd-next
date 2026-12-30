// Runs an Uploader and a Tagger session against the fake S3 and writes the
// resulting package to SAMPLE_PACKAGE_DIR (default: <tmp>/sparcd-bucket-sample)
// so it can be checked with `uvx frictionless validate <dir>/datapackage.json`.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  applyFilePublic, cameraTime, deploymentId, ESTIMATED_TIME_COMMENT, estimateTimes, mergeDeployments, mergeMedia,
  createShare, originalKey, parseSites, readPackage, replaceObservations, savePackage, signIn, tagRows, timeRange, writeShare,
  type Deployment, type Lab, type Media, type Session, type Site, type Tag,
} from '../src';
import { fakeS3 } from './fakeS3';

const lab: Lab = {
  title: 'Example Wildlife Lab',
  timeZone: 'America/Phoenix',
  shareLicenses: [
    { name: 'CC-BY-NC-4.0', path: 'https://creativecommons.org/licenses/by-nc/4.0/', scope: 'data' },
    { name: 'CC-BY-NC-4.0', path: 'https://creativecommons.org/licenses/by-nc/4.0/', scope: 'media' },
  ],
};
const sites = parseSites(
  'locationID,locationName,latitude,longitude,deploymentGroups\n' +
    'juniper-draw,Juniper Draw,12.34567,-98.76543,area:East Range\n' +
    'mesa-top,"Mesa Top, north",12.40001,-98.70001,\n',
);
const about = { personName: 'Ana', lab };
const s3 = fakeS3();
const sampleDir = process.env.SAMPLE_PACKAGE_DIR ?? join(tmpdir(), 'sparcd-bucket-sample');
let session: Session;

beforeAll(async () => {
  vi.stubGlobal('fetch', s3.fetch);
  session = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
});
afterAll(() => vi.unstubAllGlobals());

type CardPhoto = { name: string; exif?: string; offset?: string };

/** What the Uploader does with one card once its photo files are stored. */
async function uploadCard(site: Site, cardDate: string, photos: CardPhoto[]) {
  const shots = photos.map((p) => {
    const id = createHash('sha256').update(`${site.locationID}/${p.name}`).digest('hex');
    return { id, name: p.name, timestamp: cameraTime(p.exif, p.offset, lab.timeZone), lastModified: 0 };
  });
  const estimates = estimateTimes(shots, lab.timeZone);
  const deploymentID = deploymentId(site.locationID, cardDate);
  const media: Media[] = shots.map((s) => ({
    mediaID: s.id,
    deploymentID,
    timestamp: s.timestamp ?? estimates.get(s.id)!,
    filePath: originalKey(s.id, s.name.split('/').pop()!),
    filePublic: 'true',
    fileName: s.name.split('/').pop()!,
    fileMediatype: 'image/jpeg',
    mediaComments: s.timestamp ? '' : ESTIMATED_TIME_COMMENT,
  }));
  const [deploymentStart, deploymentEnd] = timeRange(media.map((m) => m.timestamp));
  const deployment: Deployment = {
    deploymentID, locationID: site.locationID, locationName: site.locationName,
    latitude: String(site.latitude), longitude: String(site.longitude), deploymentGroups: site.deploymentGroups,
    deploymentStart, deploymentEnd, cameraModel: 'Acme-TrailCam 2',
  };
  return savePackage(session.bucket, {
    deployments: (rows) => mergeDeployments(rows, [deployment], 'widen'),
    media: (rows) => mergeMedia(rows, media),
  }, about);
}

/** What the Tagger does when the owner saves one photo's tags. */
function tagPhoto(media: Media, tags: Tag[]) {
  const rows = tagRows(media, tags, 'ana', { timestamp: '2026-11-19T09:00:00-07:00' });
  return savePackage(session.bucket, {
    media: (current) => applyFilePublic(current, rows, [media.mediaID]),
    observations: (current) => replaceObservations(current, [media.mediaID], rows),
  }, about);
}

describe('a sample package', () => {
  it('writes package files in order, observations header-only on the first write', async () => {
    await uploadCard(sites[0], '2026-11-17', [
      { name: 'DCIM/100ACME/IMG_0001.JPG', exif: '2026:11:02 06:15:03' },
      { name: 'DCIM/100ACME/IMG_0002.JPG', exif: '2026:11:02 06:15:04' },
      { name: 'DCIM/100ACME/IMG_0003.JPG' },
      { name: 'DCIM/100ACME/IMG_0004.JPG', exif: '2026:11:09 21:40:10' },
      { name: 'DCIM/100ACME/IMG_0010.JPG', exif: '2026:11:17 07:02:00', offset: '-07:00' },
      { name: 'DCIM/100ACME/thumb.jpg', exif: '2026:11:17 07:05:00' },
    ]);
    const puts = s3.requests.filter((r) => r.method === 'PUT').map((r) => r.url.pathname.split('/').pop());
    expect(puts).toEqual(['deployments.csv', 'media.csv', 'observations.csv', 'datapackage.json']);
    expect(s3.text('sparcd-next-ana/observations.csv').trim().split('\n')).toHaveLength(1);
  });

  it('adds a second card and the owner tags', async () => {
    await uploadCard(sites[1], '2026-11-18', [
      { name: 'DCIM/IMG_0001.JPG', exif: '2026:11:05 12:00:00' },
      { name: 'DCIM/IMG_0002.JPG', exif: '2026:11:05 12:00:30' },
      { name: 'DCIM/IMG_0003.JPG', exif: '2026:11:06 18:20:00' },
      { name: 'DCIM/IMG_0004.JPG', exif: '2026:11:18 08:00:00' },
    ]);
    const { media } = await readPackage(session.bucket);
    expect(media).toHaveLength(10);
    await tagPhoto(media[0], [{ observationType: 'animal', scientificName: 'Lynx rufus', count: 1 }]);
    await tagPhoto(media[1], [{ observationType: 'human', scientificName: 'Homo sapiens' }, { observationType: 'animal', scientificName: 'Canis latrans', count: 2 }]);
    await tagPhoto(media[2], [{ observationType: 'unknown' }]);
    const rows = await tagPhoto(media[6], [{ observationType: 'blank' }]);

    expect(rows.observations).toHaveLength(5);
    expect(rows.media.find((m) => m.mediaID === media[1].mediaID)!.filePublic).toBe('false');
    expect(rows.media.filter((m) => m.mediaComments === ESTIMATED_TIME_COMMENT)).toHaveLength(1);
    expect(rows.media.find((m) => m.fileName === 'thumb.jpg')!.filePath).toMatch(/\/original-thumb\.jpg$/);
    const dp = JSON.parse(s3.text('sparcd-next-ana/datapackage.json'));
    expect(dp.temporal).toEqual({ start: '2026-11-02', end: '2026-11-18' });
    expect(dp.spatial.type).toBe('Polygon');

    mkdirSync(sampleDir, { recursive: true });
    for (const name of ['datapackage.json', 'deployments.csv', 'media.csv', 'observations.csv']) {
      writeFileSync(join(sampleDir, name), s3.objects.get(`sparcd-next-ana/${name}`)!.body);
    }
  });

  it('a tags-only save asks for every table but downloads none, and writes only observations.csv and datapackage.json', async () => {
    const { media } = await readPackage(session.bucket);
    const from = s3.requests.length;
    await tagPhoto(media[3], [{ observationType: 'animal', scientificName: 'Lynx rufus', count: 1 }]);
    const made = s3.requests.slice(from);
    const name = (r: (typeof made)[number]) => r.url.pathname.split('/').pop();
    const tagOf = (key: string) => `"${createHash('md5').update(s3.objects.get(`sparcd-next-ana/${key}`)!.body).digest('hex')}"`;
    expect(made.filter((r) => r.method === 'PUT').map(name)).toEqual(['observations.csv', 'datapackage.json']);
    // Each re-read names the file this page last read or wrote, and storage still has it: a 304.
    expect(made.filter((r) => r.method === 'GET').map((r) => [name(r), r.headers.get('if-none-match')])).toEqual([
      ['media.csv', tagOf('media.csv')],
      ['deployments.csv', tagOf('deployments.csv')],
      ['observations.csv', expect.stringMatching(/^"[0-9a-f]{32}"$/)],
    ]);

    // A tag that changes whether the photo may be shared writes media.csv too.
    const from2 = s3.requests.length;
    await tagPhoto(media[3], [{ observationType: 'human', scientificName: 'Homo sapiens' }]);
    expect(s3.requests.slice(from2).filter((r) => r.method === 'PUT').map(name)).toEqual(['media.csv', 'observations.csv', 'datapackage.json']);
    // Untagged again, as the share tests below expect.
    await tagPhoto(media[3], []);
  });

  it('a merge that edits rows in place is still written, and the cache keeps what storage has', async () => {
    const key = 'sparcd-next-ana/media.csv';
    const id = (await readPackage(session.bucket)).media[2].mediaID;
    const edit = (comment: string) =>
      savePackage(session.bucket, { media: (rows) => (rows.find((m) => m.mediaID === id)!.mediaComments = comment, rows) }, about);
    await edit('edited in place');
    expect(s3.text(key)).toContain('edited in place');
    // A caller editing the rows it got back must not change what the next save compares against.
    const { media } = await savePackage(session.bucket, {}, about);
    media.find((m) => m.mediaID === id)!.mediaComments = 'never saved';
    await edit('edited again');
    expect(s3.text(key)).toContain('edited again');
    await edit('');
  });

  it('gives the media change the stored tags, before either file is written', async () => {
    const { observations } = await readPackage(session.bucket);
    const from = s3.requests.length;
    let seen: string[] = [];
    await savePackage(session.bucket, { media: (rows, stored) => ((seen = stored.map((o) => o.observationID)), rows) }, about);
    expect(seen).toEqual(observations.map((o) => o.observationID));
    expect(s3.requests.slice(from).filter((r) => r.url.pathname.endsWith('/observations.csv')).map((r) => r.method)).toEqual(['GET']);
  });

  it('a file another device wrote since is read anew, and its rows are kept', async () => {
    const key = 'sparcd-next-ana/observations.csv';
    const stored = s3.text(key);
    const theirs = stored.trim().split('\n')[1].replace(/^[^,]+/, 'from-another-device');
    s3.objects.set(key, { body: new TextEncoder().encode(`${stored}${theirs}\n`), contentType: 'text/csv; charset=utf-8' });
    const { media } = await readPackage(session.bucket);
    const rows = await tagPhoto(media[5], [{ observationType: 'blank' }]);
    expect(rows.observations.map((o) => o.observationID)).toContain('from-another-device');
    expect(s3.text(key)).toContain('from-another-device');
  });

  it('generates a share package', async () => {
    const share = {
      id: 'k3k3k3k3k3k3k3k3k3k3k3k3k3', createdAt: '2026-11-19T09:00:00-07:00', expiresAt: '2026-11-26T09:00:00-07:00',
      deploymentIDs: ['juniper-draw_2026-11-17'], positionDecimals: 1, image: 'view' as const,
    };
    const url = new URL(await writeShare(session.bucket, share, about));
    expect(url.pathname).toBe(`/sparcd-next-ana/shared/${share.id}/datapackage.json`);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('604800');
    const dp = JSON.parse(s3.text(`sparcd-next-ana/shared/${share.id}/datapackage.json`));
    expect(dp.licenses).toHaveLength(2);
    expect(dp.spatial).toEqual({ type: 'Point', coordinates: [-98.8, 12.3] });
    const media = s3.text(`sparcd-next-ana/shared/${share.id}/media.csv`).trim().split('\n');
    expect(media).toHaveLength(6); // header + the 5 public photos of that card
    expect(Object.keys(JSON.parse(s3.text(`sparcd-next-ana/shared/${share.id}/thumbs.json`)))).toHaveLength(5);
    expect(new URL(dp.sparcdThumbs).pathname).toBe(`/sparcd-next-ana/shared/${share.id}/thumbs.json`);
    mkdirSync(join(sampleDir, 'share'), { recursive: true });
    writeFileSync(join(sampleDir, 'share', 'datapackage.json'), JSON.stringify(dp, null, 2));
  });

  it('creates the share package and appends its recipe to shares.json', async () => {
    const now = Date.parse('2026-11-19T16:00:00Z');
    const first = new URL(await createShare(session.bucket, 'mesa-top_2026-11-18', about, now));
    await createShare(session.bucket, 'juniper-draw_2026-11-17', about, now);
    const { shares } = JSON.parse(s3.text('sparcd-next-ana/shares.json'));
    expect(shares).toHaveLength(2);
    expect(shares[0]).toMatchObject({
      createdAt: '2026-11-19T09:00:00-07:00', expiresAt: '2026-11-26T09:00:00-07:00',
      deploymentIDs: ['mesa-top_2026-11-18'], positionDecimals: 1, image: 'view',
    });
    expect(first.pathname).toBe(`/sparcd-next-ana/shared/${shares[0].id}/datapackage.json`);
    expect(s3.text(`sparcd-next-ana/shared/${shares[0].id}/media.csv`).trim().split('\n')).toHaveLength(5);
  });
});
