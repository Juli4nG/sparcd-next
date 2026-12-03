import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { serializeTable, type Bucket, type HelperTags, type LabMember, type PackageRows, type Session } from '@sparcd/bucket';
import { ExplorerDb, buildModel, countedRows, openLab } from '../src/data';
import { deployment, media, observation, person, species } from './support/fixtures';

const hex = (n: number) => String(n).padStart(64, '0');
const photo = (n: number, upload = 'AA01', filePublic = 'true') => ({
  ...media('u', `${n}.jpg`, upload, '2024-01-01T10:00:00-07:00'),
  mediaID: hex(n),
  filePath: `Media/${hex(n)}/${n}.jpg`,
  filePublic,
});
const tag = (n: number, observationType: string, scientificName = '') => ({ ...observation('u', `${n}.jpg`, 'AA01'), mediaID: hex(n), observationType, scientificName });
const helper = (code: string, ...observations: PackageRows['observations']): HelperTags => ({ code, observations });

describe('the rows that count', () => {
  const rows: PackageRows = {
    deployments: [deployment('AA01', 'Alpha', 31.8, -110.6), { ...deployment('k3-1', '', 31, -110), deploymentGroups: 'area:East | share:k3' }],
    media: [photo(1), photo(2, 'AA01', 'false'), photo(3), photo(4), photo(5, 'k3-1'), { ...photo(6), filePath: `Media/${hex(1)}/1.jpg` }],
    observations: [tag(1, 'animal', 'Lynx rufus'), tag(3, 'human', 'Homo sapiens'), tag(5, 'animal', 'Canis latrans')],
  };
  const ids = (r: PackageRows) => r.media.map((m) => Number(m.mediaID));

  it('leave out uploads copied from a share, with their photos and tags, for everyone', () => {
    const all = countedRows(rows, [], true);
    expect(all.deployments.map((d) => d.deploymentID)).toEqual(['AA01']);
    expect(ids(all)).toEqual([1, 2, 3, 4, 6]);
    expect(all.observations.map((o) => o.scientificName)).toEqual(['Lynx rufus', 'Homo sapiens']);
  });

  it('leave out what the gate keeps from the others: not public, tagged Human by anyone, or another photo’s file', () => {
    const others = countedRows(rows, [helper('ben', tag(4, 'human', 'Homo sapiens'))], false);
    expect(ids(others)).toEqual([1]);
    expect(others.observations.map((o) => o.mediaID)).toEqual([hex(1)]);
  });
});

/** A bucket with these text files; a name in `refused` answers with an error. */
function fakeBucket(name: string, files: Record<string, string>, refused = false): Bucket {
  const getText = async (key: string) => {
    if (refused) throw new Error('403');
    return files[key] ?? null;
  };
  const bucket = {
    name,
    getText,
    getCached: async <T>(key: string, parse: (text: string) => T) => {
      const text = await getText(key);
      return text === null ? null : parse(text);
    },
    listKeys: async () => [],
    other: () => bucket,
  };
  return bucket as unknown as Bucket;
}
const packageOf = (rows: PackageRows) => ({
  'deployments.csv': serializeTable('deployments', rows.deployments),
  'media.csv': serializeTable('media', rows.media),
  'observations.csv': serializeTable('observations', rows.observations),
});

const upload = (site: string, n: number): PackageRows => ({ deployments: [deployment(site, site, 31.8, -110.6)], media: [photo(n, site)], observations: [] });
const ANA = packageOf(upload('AA01', 1));
const BEN = packageOf(upload('BB01', 2));

function lab(members: { code: string; files: Record<string, string>; refused?: boolean }[], code = 'ana'): Session {
  const settings = fakeBucket('sparcd-next-settings', {
    'lab.json': JSON.stringify({ title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] }),
    'species.json': JSON.stringify([{ name: 'Bobcat', scientificName: 'Lynx rufus' }]),
  });
  const buckets = new Map(members.map((m) => [`sparcd-next-${m.code}`, fakeBucket(`sparcd-next-${m.code}`, m.files, m.refused)]));
  const own = { ...fakeBucket(`sparcd-next-${code}`, ANA), other: (name: string) => buckets.get(name)! } as unknown as Bucket;
  return {
    name: code,
    code,
    bucket: own,
    settings,
    admin: false,
    gate: async () => Response.json({ tagging: true, people: members.map((m) => ({ code: m.code, name: m.code, bucket: `sparcd-next-${m.code}` }) satisfies Omit<LabMember, 'bucket'> & { bucket: string }) }),
  };
}

describe('opening the lab', () => {
  let db: ExplorerDb;
  let n = 0;
  beforeEach(() => {
    db = new ExplorerDb(`loading-${n++}`);
  });
  const names = (people: { code: string }[]) => people.map((p) => p.code);

  it('reads the person’s own package and everyone’s they may read', async () => {
    const seen: string[] = [];
    const read = await openLab(lab([{ code: 'ben', files: BEN }]), db, { onProgress: (done, total) => seen.push(`${done}/${total}`) });
    expect(names(read.people)).toEqual(['ana', 'ben']);
    expect([read.failed, read.settings.lab.title, read.settings.species[0].name]).toEqual([[], 'Example Wildlife Lab', 'Bobcat']);
    expect(seen).toEqual(['1/2', '2/2']);
  });

  it('keeps going when one package cannot be read, and names whose', async () => {
    const read = await openLab(lab([{ code: 'ben', files: {}, refused: true }, { code: 'cleo', files: BEN }]), db);
    expect([names(read.people), read.failed]).toEqual([['ana', 'cleo'], ['ben']]);
  });

  it('shows last time’s rows first, and keeps them for a package that cannot be read now', async () => {
    await openLab(lab([{ code: 'ben', files: BEN }]), db);
    let cached: string[] = [];
    const read = await openLab(lab([{ code: 'ben', files: {}, refused: true }]), db, { onCached: (c) => (cached = names(c.people)) });
    expect(cached).toEqual(['ana', 'ben']);
    expect([names(read.people), read.failed]).toEqual([['ana', 'ben'], ['ben']]);
  });

  it('forgets someone this person may no longer read, and never shows one login another’s rows', async () => {
    await openLab(lab([{ code: 'ben', files: BEN }]), db);
    await openLab(lab([]), db);
    expect([...(await db.cached('ana')).keys()]).toEqual(['sparcd-next-ana']);
    expect((await db.cached('ben')).size).toBe(0);
  });
});

describe('the names of what was tagged', () => {
  const list = [species('Bobcat', 'Lynx rufus'), { ...species('Unknown', ''), observationType: 'unknown' as const }, { ...species('Ghost', ''), observationType: 'blank' as const }];
  const p = person('Ana', 'ana').build();
  p.rows = {
    deployments: [deployment('AA01', 'Alpha', 31.8, -110.6)],
    media: [1, 2, 3, 4].map((i) => photo(i)),
    observations: [tag(1, 'animal', 'Lynx rufus'), tag(2, 'animal', 'Puma concolor'), tag(3, 'unknown'), { ...tag(4, 'blank'), count: '' }],
  };

  it('come from the lab’s list, else the scientific name; nothing in it counts no animal', () => {
    const model = buildModel([p], list);
    expect(model.species.map((s) => s.name)).toEqual(['Bobcat', 'Puma concolor', 'Unknown', 'Ghost']);
    expect(model.detections.map((d) => d.count)).toEqual([1, 1, 1, 0]);
    expect(model.photos.every((x) => x.tagged)).toBe(true);
  });
});
