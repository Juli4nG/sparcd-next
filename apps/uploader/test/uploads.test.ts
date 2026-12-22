import { describe, expect, it, vi } from 'vitest';
import { serializeTable, type Bucket, type Deployment, type Media, type Observation } from '@sparcd/bucket';
import { ownUploads, readUploads } from '../src/uploads';

const dep = (id: string, end: string, groups = ''): Deployment => ({
  deploymentID: id,
  latitude: '1',
  longitude: '2',
  deploymentStart: '2026-11-01T06:00:00-07:00',
  deploymentEnd: end,
  deploymentGroups: groups,
});
const media = (mediaID: string, deploymentID: string, fileMediatype = 'image/jpeg'): Media => ({
  mediaID,
  deploymentID,
  timestamp: '2026-11-01T06:00:00-07:00',
  filePath: `Media/${mediaID}/x.jpg`,
  filePublic: 'true',
  fileMediatype,
});
const obs = (n: number, mediaID: string, deploymentID: string): Observation => ({
  observationID: `${deploymentID}-${n}`,
  deploymentID,
  mediaID,
  eventStart: '2026-11-01T06:00:00-07:00',
  eventEnd: '2026-11-01T06:00:00-07:00',
  observationLevel: 'media',
  observationType: 'animal',
});

const old = dep('a_2026-11-01', '2026-11-01T07:00:00-07:00');
const mid = dep('b_2026-11-10', '2026-11-10T07:00:00-07:00', 'area: Santa Ritas');
const newest = dep('c_2026-11-17', '2026-11-17T07:00:00-07:00');
const shared = dep('d_2026-11-18', '2026-11-18T07:00:00-07:00', 'area: Santa Ritas|share:k3');

/** A bucket whose files arrive when the test says so; every read is recorded. */
function fakeBucket() {
  const files: Record<string, (text: string | null) => void> = {};
  const reads: string[] = [];
  const bucket = {
    name: 'sparcd-next-ana',
    getText: vi.fn((key: string) => {
      reads.push(key);
      return new Promise<string | null>((resolve) => (files[key] = resolve));
    }),
    getCached: vi.fn(<T,>(key: string, parse: (text: string) => T) => {
      reads.push(key);
      return new Promise<T | null>((resolve) => (files[key] = (text) => resolve(text === null ? null : parse(text))));
    }),
    putText: vi.fn(),
    putObject: vi.fn(),
    listKeys: vi.fn(),
  };
  return { bucket: bucket as unknown as Bucket & typeof bucket, files, reads };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('readUploads', () => {
  it('reads the three tables and the removed uploads once each, all started together, and writes nothing', () => {
    const { bucket, reads } = fakeBucket();
    readUploads(bucket);
    expect(reads).toEqual(['deployments.csv', 'removals.json', 'media.csv', 'observations.csv']);
    expect(bucket.putText).not.toHaveBeenCalled();
    expect(bucket.putObject).not.toHaveBeenCalled();
    expect(bucket.listKeys).not.toHaveBeenCalled();
  });

  it('hands over the uploads as soon as deployments.csv and removals.json arrive, before the other two files', async () => {
    const { bucket, files, reads } = fakeBucket();
    const { uploads, counts } = readUploads(bucket);
    let countsDone = false;
    void counts.then(() => (countsDone = true));
    files['deployments.csv'](serializeTable('deployments', [old, newest]));
    files['removals.json'](null);
    expect((await uploads).map((d) => d.deploymentID)).toEqual(['c_2026-11-17', 'a_2026-11-01']);
    await tick();
    expect(countsDone).toBe(false);
    files['media.csv'](serializeTable('media', []));
    files['observations.csv'](serializeTable('observations', []));
    await counts;
    expect(reads).toHaveLength(4);
  });

  it('leaves out an upload an admin removed, in the list and in the counts', async () => {
    const { bucket, files } = fakeBucket();
    const { uploads, counts } = readUploads(bucket);
    files['deployments.csv'](serializeTable('deployments', [old, newest]));
    files['removals.json'](JSON.stringify({ events: [{ deploymentID: old.deploymentID, removed: true, by: 'eve', at: '1' }] }));
    files['media.csv'](serializeTable('media', [media('m1', old.deploymentID), media('m2', newest.deploymentID)]));
    files['observations.csv'](serializeTable('observations', []));
    expect((await uploads).map((d) => d.deploymentID)).toEqual(['c_2026-11-17']);
    expect([...(await counts)]).toEqual([['c_2026-11-17', { files: 1, videos: 0, tagged: 0 }]]);
  });

  it('counts each upload\'s photos and videos, and a file with any observation row is tagged once', async () => {
    const { bucket, files } = fakeBucket();
    const { counts } = readUploads(bucket);
    files['deployments.csv'](serializeTable('deployments', [old, mid, newest]));
    files['removals.json'](null);
    files['media.csv'](
      serializeTable('media', [media('m1', old.deploymentID), media('m2', old.deploymentID), media('m3', old.deploymentID), media('m4', mid.deploymentID, 'video/mp4'), media('m5', 'gone_2026-01-01')]),
    );
    files['observations.csv'](
      serializeTable('observations', [obs(1, 'm1', old.deploymentID), obs(2, 'm1', old.deploymentID), obs(1, 'm2', old.deploymentID), obs(1, 'm9', 'gone_2026-01-01')]),
    );
    expect([...(await counts)]).toEqual([
      ['c_2026-11-17', { files: 0, videos: 0, tagged: 0 }],
      ['b_2026-11-10', { files: 1, videos: 1, tagged: 0 }],
      ['a_2026-11-01', { files: 3, videos: 0, tagged: 2 }],
    ]);
  });

  it('leaves out rows copied from a share, in the list and in the counts', async () => {
    const { bucket, files } = fakeBucket();
    const { uploads, counts } = readUploads(bucket);
    files['deployments.csv'](serializeTable('deployments', [old, shared]));
    files['removals.json'](null);
    files['media.csv'](serializeTable('media', [media('m1', old.deploymentID), media('m2', shared.deploymentID)]));
    files['observations.csv'](serializeTable('observations', [obs(1, 'm2', shared.deploymentID)]));
    expect((await uploads).map((d) => d.deploymentID)).toEqual(['a_2026-11-01']);
    expect([...(await counts).keys()]).toEqual(['a_2026-11-01']);
  });

  it('treats files that do not exist yet as no uploads', async () => {
    const { bucket, files } = fakeBucket();
    const { uploads, counts } = readUploads(bucket);
    for (const key of ['deployments.csv', 'removals.json', 'media.csv', 'observations.csv']) files[key](null);
    expect(await uploads).toEqual([]);
    expect([...(await counts)]).toEqual([]);
  });
});

describe('ownUploads', () => {
  it('drops shares and sorts by the end of the deployment, newest first', () => {
    expect(ownUploads([old, shared, newest, mid]).map((d) => d.deploymentID)).toEqual(['c_2026-11-17', 'b_2026-11-10', 'a_2026-11-01']);
  });

  it('goes by the date the volunteer gave each upload, not the time of its last photo', () => {
    const lateCard = dep('zz_2026-11-30', '2026-04-01T07:00:00-07:00');
    const early = dep('aa_2026-11-02', '2026-11-12T07:00:00-07:00');
    const sameDay = dep('mm_2026-11-30', '2026-04-02T07:00:00-07:00');
    expect(ownUploads([early, lateCard, sameDay]).map((d) => d.deploymentID)).toEqual(['mm_2026-11-30', 'zz_2026-11-30', 'aa_2026-11-02']);
  });

  it('recognizes a share marker among other groups, with or without spaces', () => {
    const groups = ['share:k', 'area: X|share:k', 'area: X| share:k', 'a|b|share:k'];
    for (const g of groups) expect(ownUploads([dep('x_2026-01-01', '2026-01-01T07:00:00-07:00', g)])).toEqual([]);
    for (const g of ['', 'area: share:x', 'area: Santa Ritas|trail']) expect(ownUploads([dep('x_2026-01-01', '2026-01-01T07:00:00-07:00', g)])).toHaveLength(1);
  });
});
