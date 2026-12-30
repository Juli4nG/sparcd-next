import { describe, expect, it } from 'vitest';
import { S3Error, serializeTable, type Bucket, type PackageRows, type Session, type SessionParts } from '@sparcd/bucket';
import type { Detections, Photo } from '../src/data';
import type { OldData } from '../src/old/combine';
import type { Kept, Shown } from '../src/read/kept';
import type { File } from '../src/read/lists';
import { reader, type Tell } from '../src/read/reader';
import { deployment, media, observation, photosOf } from './support/fixtures';

const hex = (n: number) => String(n).padStart(64, '0');
const photo = (n: number, upload: string) => ({ ...media('u', `${n}.jpg`, upload, '2024-01-01T10:00:00-07:00'), mediaID: hex(n), filePath: `Media/${hex(n)}/${n}.jpg` });
const tag = (n: number, upload: string) => ({ ...observation('u', `${n}.jpg`, upload), mediaID: hex(n), observationType: 'animal', scientificName: 'Lynx rufus', count: '1' });
const packageOf = (rows: PackageRows): Record<string, string> => ({
  'deployments.csv': serializeTable('deployments', rows.deployments),
  'media.csv': serializeTable('media', rows.media),
  'observations.csv': serializeTable('observations', rows.observations),
});
const upload = (site: string, ...photos: number[]): PackageRows => ({ deployments: [deployment(site, site, 31.8, -110.6)], media: photos.map((n) => photo(n, site)), observations: [] });

type Storage = {
  /** Each bucket's files. A file's text is its ETag here, so a change shows. */
  files: Record<string, Record<string, string>>;
  people: string[];
  admin: boolean;
  /** What answers with this status, a bucket or one `bucket key`, or 0 for no answer. */
  broken: Record<string, number>;
  /** What a read of each `bucket key` waits for. */
  held: Record<string, Promise<void>>;
  /** What was asked of storage, as `bucket key`, or `bucket ?` for a listing; `=` before a key answered "unchanged". */
  asked: string[];
};

const LAB = JSON.stringify({ title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] });
const SPECIES = JSON.stringify([{ name: 'Bobcat', scientificName: 'Lynx rufus' }]);

const storage = (files: Storage['files'], admin = true): Storage => ({
  files: { settings: { 'lab.json': LAB, 'species.json': SPECIES }, ...files },
  people: Object.keys(files).filter((name) => name !== 'ana'),
  admin,
  broken: {},
  held: {},
  asked: [],
});

/** The lists downloaded, leaving out listings, unchanged files and settings. */
const downloaded = (s: Storage) => s.asked.filter((a) => !a.startsWith('settings') && !/[?=]/.test(a));

function sessionOn(s: Storage): Session {
  const bucket = (name: string): Bucket => {
    const ask = (what: string) => {
      const status = s.broken[name] ?? s.broken[`${name} ${what}`];
      if (status !== undefined) throw status ? new S3Error(status, 'refused') : new TypeError('Failed to fetch');
      s.asked.push(`${name} ${what}`);
    };
    const files = () => s.files[name] ?? {};
    return {
      name,
      other: bucket,
      getText: async (key: string) => {
        ask(key);
        return files()[key] ?? null;
      },
      listKeys: async (prefix: string) => {
        ask(`${prefix}?`);
        return Object.keys(files()).filter((key) => key.startsWith(prefix));
      },
      listFiles: async () => {
        ask('?');
        return Object.entries(files()).map(([key, text]) => ({ key, size: text.length }));
      },
      getIfChanged: async (key: string, etag: string | null, onBytes: (n: number) => void = () => {}) => {
        const text = files()[key];
        const same = text !== undefined && text === etag;
        ask(`${same ? '=' : ''}${key}`);
        if (text === undefined) return null;
        if (same) return 'same';
        await s.held[`${name} ${key}`];
        onBytes(text.length);
        return { text, etag: text };
      },
    } as unknown as Bucket;
  };
  const gate = async () => {
    if ('gate' in s.broken) throw new S3Error(s.broken.gate, '/-/lab');
    return Response.json({ tagging: false, people: s.people.map((code) => ({ code, name: code, bucket: code })) });
  };
  return { name: 'ana', code: 'ana', bucket: bucket('ana'), settings: bucket('settings'), admin: s.admin, gate } as unknown as Session;
}

type Computer = Kept & { files: Map<string, File>; shown: Shown | null };

/** One computer's memory between visits. */
function computer(): Computer {
  const c: Computer = {
    files: new Map(),
    shown: null,
    load: async () => ({ files: new Map(c.files), shown: c.shown }),
    saveFiles: async (files) => void (c.files = new Map(files)),
    saveShown: async (shown) => void (c.shown = structuredClone(shown)),
    saveChecked: async (version, at) => void (c.shown?.version === version && (c.shown = { ...c.shown, checkedAt: at })),
    forget: async () => {
      c.files.clear();
      c.shown = null;
    },
  };
  return c;
}

type Told = { build: number; people: string[]; photos: Photo[]; detections: Detections; failed: string[]; checking: boolean };

/** A visit to the Explorer, with all the page is told. */
function visit(s: Storage, kept: Kept = computer()) {
  const told: Tell[] = [];
  const models: Told[] = [];
  const ask = reader(
    (message) => {
      told.push(message);
      if (message.tell !== 'model') return;
      const { build, model, failed, checking } = message;
      models.push({ build, people: model.people.map((p) => p.key), photos: photosOf(model), detections: model.detections, failed, checking });
    },
    () => kept,
    () => sessionOn(s),
  );
  return {
    ask,
    told,
    models,
    open: () => ask({ ask: 'open', parts: null as unknown as SessionParts }),
    last: () => told[told.length - 1],
    shown: () => models[models.length - 1],
  };
}

const ANA = packageOf(upload('AA01', 1));
const BEN = packageOf({ ...upload('BB01', 2, 3), observations: [tag(2, 'BB01')] });

describe('reading the lab', () => {
  it('shows the person’s own package first and everyone’s they may read, without those who have no uploads', async () => {
    const v = visit(storage({ ana: ANA, ben: BEN, cleo: {} }));
    await v.open();
    expect(v.models).toMatchObject([{ people: ['ana', 'ben'], failed: [], checking: false }]);
    expect([v.shown().photos.map((p) => Number(p.mediaID)), v.shown().detections.length]).toEqual([[1, 2, 3], 1]);
  });

  it('asks once about someone with no uploads, as an admin or not', async () => {
    for (const admin of [true, false]) {
      const s = storage({ ana: ANA, cleo: {} }, admin);
      await visit(s).open();
      expect(s.asked.filter((a) => a.startsWith('cleo'))).toHaveLength(1);
    }
  });

  it('reads what the gate shows of someone else to a login that may not list their files', async () => {
    const s = storage({ ana: ANA, ben: { ...BEN, 'shares.json': '{}', 'tags/BB01_2024-01-01/dee.csv': serializeTable('observations', []) } }, false);
    const v = visit(s);
    await v.open();
    expect(s.asked.filter((a) => a.startsWith('ben')).sort()).toEqual([
      'ben deployments.csv',
      'ben media.csv',
      'ben observations.csv',
      'ben tags/?',
      'ben tags/BB01_2024-01-01/dee.csv',
    ]);
    expect(v.shown().people).toEqual(['ana', 'ben']);
  });

  it('counts a helper’s tags', async () => {
    const id = 'bb01_2024-01-01';
    const rows = packageOf(upload(id, 2, 3));
    const s = storage({ ana: ANA, ben: { ...rows, [`tags/${id}/dee.csv`]: serializeTable('observations', [tag(3, id)]) } });
    const v = visit(s);
    await v.open();
    expect(v.shown().detections).toHaveLength(1);
  });

  it('keeps going when one package cannot be read or made sense of, and names whose', async () => {
    const s = storage({ ana: ANA, ben: BEN, cleo: BEN, dee: { ...BEN, 'media.csv': 'mediaID,mediaID\n1,2\n' } });
    s.broken.ben = 0;
    const v = visit(s);
    await v.open();
    expect(v.models).toMatchObject([{ people: ['ana', 'cleo'], failed: ['ben', 'dee'] }]);
    await v.ask({ ask: 'check' });
    expect(v.last()).toMatchObject({ tell: 'same', failed: ['ben', 'dee'] });
  });

  it('says how much is done once every listing is in, never backwards or past 1', async () => {
    const v = visit(storage({ ana: ANA, ben: BEN }));
    await v.open();
    const steps = v.told.flatMap((m) => (m.tell === 'progress' ? [m.done] : []));
    expect(steps[0]).toBeNull();
    const known = steps.filter((n) => n !== null);
    expect(known.length).toBeGreaterThan(2);
    expect(known).toEqual([...known].sort((a, b) => a - b));
    expect(known[known.length - 1]).toBeLessThanOrEqual(1);
  });

  it('hears nothing more from a package it has given up on', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    s.broken['ben observations.csv'] = 0;
    let letGo = () => {};
    s.held['ben media.csv'] = new Promise((resolve) => (letGo = resolve));
    const v = visit(s);
    await v.open();
    expect(v.models).toMatchObject([{ people: ['ana'], failed: ['ben'] }]);
    expect(s.asked).toContain('ben media.csv');
    const { length } = v.told;
    letGo();
    await new Promise((resolve) => setTimeout(resolve));
    expect(v.told).toHaveLength(length);
  });

  it('hands a big lab over at once, with no object per photo to copy', async () => {
    const many = Array.from({ length: 12_000 }, (_, i) => i + 1);
    const v = visit(storage({ ana: packageOf(upload('AA01', ...many)) }));
    await v.open();
    expect(v.shown().photos).toHaveLength(12_000);
    const [model] = v.told.flatMap((m) => (m.tell === 'model' ? [m.model] : []));
    const columns = [...Object.values(model.photos), ...Object.values(model.detections)];
    expect(columns.filter((c) => !(typeof c === 'number' || ArrayBuffer.isView(c) || typeof c.all === 'string'))).toEqual([]);
  });
});

describe('a check', () => {
  it('downloads only what changed, and says so when nothing did', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const v = visit(s);
    await v.open();
    s.asked = [];
    await v.ask({ ask: 'check' });
    expect(v.last()).toMatchObject({ tell: 'same', failed: [] });
    expect([v.models.length, downloaded(s)]).toEqual([1, []]);

    s.files.ben['observations.csv'] = serializeTable('observations', [tag(2, 'BB01'), tag(3, 'BB01')]);
    s.asked = [];
    await v.ask({ ask: 'check' });
    expect(downloaded(s)).toEqual(['ben observations.csv']);
    expect(v.shown().detections).toHaveLength(2);
  });

  it('follows a species the lab renamed', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const v = visit(s);
    await v.open();
    s.files.settings['species.json'] = JSON.stringify([{ name: 'Lynx', scientificName: 'Lynx rufus' }]);
    await v.ask({ ask: 'check' });
    expect(v.models).toHaveLength(2);
  });

  it('leaves out someone whose package is refused now, and someone no longer listed', async () => {
    const s = storage({ ana: ANA, ben: BEN, cleo: BEN });
    const kept = computer();
    const v = visit(s, kept);
    await v.open();
    s.broken.ben = 403;
    s.people = ['ben'];
    await v.ask({ ask: 'check' });
    expect(v.shown()).toMatchObject({ people: ['ana'], failed: ['ben'] });
    expect([...kept.files.keys()].filter((path) => !path.startsWith('ana/'))).toEqual([]);
  });

  it('tells the page when the server can’t be reached, and when the login is refused', async () => {
    const s = storage({ ana: ANA });
    const v = visit(s);
    await v.open();
    s.broken.settings = 0;
    await v.ask({ ask: 'check' });
    expect(v.last()).toEqual({ tell: 'failed', refused: false });
    s.broken = { gate: 403 };
    await v.ask({ ask: 'check' });
    expect(v.last()).toEqual({ tell: 'failed', refused: true });
  });
});

describe('a second visit', () => {
  it('shows what was kept at once, then downloads only what changed', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    await visit(s, kept).open();
    s.files.ana = packageOf(upload('AA01', 1, 4));
    s.asked = [];
    const v = visit(s, kept);
    await v.open();
    expect(v.models.map((m) => [m.checking, m.photos.length])).toEqual([[true, 3], [false, 4]]);
    expect(downloaded(s)).toEqual(['ana media.csv']);
    expect(v.told.findIndex((m) => m.tell === 'model')).toBeLessThan(v.told.findIndex((m) => m.tell === 'progress' && m.done !== null));
  });

  it('leaves out an upload an admin removed since, though none of the lists changed', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    await visit(s, kept).open();
    const removal = (removed: boolean) => ({ deploymentID: 'BB01', removed, by: 'eve', at: '2026-12-21T17:00:00.000Z' });
    s.files.ben['removals.json'] = JSON.stringify({ events: [removal(true)] });
    const v = visit(s, kept);
    await v.open();
    expect(v.models.map((m) => [m.checking, m.people])).toEqual([[true, ['ana', 'ben']], [false, ['ana']]]);
    s.files.ben['removals.json'] = JSON.stringify({ events: [removal(true), removal(false)] });
    s.asked = [];
    await v.ask({ ask: 'check' });
    expect(downloaded(s)).toEqual(['ben removals.json']);
    expect(v.shown().people).toEqual(['ana', 'ben']);
  });

  it('builds nothing when nothing changed, and is as fresh as its check', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    await visit(s, kept).open();
    kept.shown!.checkedAt = 5;
    const v = visit(s, kept);
    await v.open();
    expect(v.models.map((m) => m.checking)).toEqual([true]);
    expect(v.told.find((m) => m.tell === 'model')).toMatchObject({ checkedAt: 5 });
    expect(v.last().tell).toBe('same');
    expect(kept.shown!.checkedAt).toBeGreaterThan(5);
  });

  it('never shows someone this person may no longer read, nor keeps them', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    await visit(s, kept).open();
    s.people = [];
    const v = visit(s, kept);
    await v.open();
    expect(v.models.map((m) => m.people)).toEqual([['ana']]);
    expect([...kept.files.keys()].filter((path) => path.startsWith('ben/'))).toEqual([]);
    expect(JSON.stringify(kept.shown)).not.toContain('"ben"');
  });

  it('waits for the storage before showing someone else’s photos to a login that is no admin', async () => {
    const s = storage({ ana: ANA, ben: BEN }, false);
    const kept = computer();
    await visit(s, kept).open();
    expect([kept.shown, kept.files.has('ben/media.csv')]).toEqual([null, true]);
    // Ben is still listed, but fewer of his photos are.
    s.files.ben = packageOf(upload('BB01', 2));
    const v = visit(s, kept);
    await v.open();
    expect(v.models.map((m) => m.photos.length)).toEqual([2]);
    // With only their own to see, it shows at once.
    s.people = [];
    await visit(s, kept).open();
    const alone = visit(s, kept);
    await alone.open();
    expect(alone.models.map((m) => [m.checking, m.people])).toEqual([[true, ['ana']]]);
  });

  it('never calls what was kept before someone couldn’t be reached up to date', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    const v = visit(s, kept);
    await v.open();
    kept.shown!.checkedAt = 5;
    s.broken.ben = 0;
    await v.ask({ ask: 'check' });
    await v.ask({ ask: 'check' });
    expect(v.last()).toMatchObject({ tell: 'same', failed: ['ben'] });
    expect(kept.shown!.checkedAt).toBe(5);
  });

  it('leaves what is shown when nobody could be reached, and says so', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    const v = visit(s, kept);
    await v.open();
    s.broken = { ana: 0, ben: 0 };
    await v.ask({ ask: 'check' });
    expect(v.models).toHaveLength(1);
    expect(v.last()).toEqual({ tell: 'failed', refused: false });
    const next = visit(s, kept);
    await next.open();
    expect(next.models.map((m) => m.people)).toEqual([['ana', 'ben']]);
    expect(next.last()).toEqual({ tell: 'failed', refused: false });
    s.broken = {};
    await v.ask({ ask: 'check' });
    expect(v.last()).toMatchObject({ tell: 'same', failed: [] });
  });

  it('leaves nothing shown when one is refused and nobody else could be reached, or one is no longer listed', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const refused = visit(s);
    await refused.open();
    const unlisted = visit(s);
    await unlisted.open();
    s.broken = { ana: 0, ben: 403 };
    await refused.ask({ ask: 'check' });
    expect(refused.shown().people).toEqual([]);
    s.broken = { ana: 0 };
    s.people = [];
    await unlisted.ask({ ask: 'check' });
    expect(unlisted.shown().people).toEqual([]);
  });

  it('shows nothing kept when the gate refuses, and forgets it all', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    await visit(s, kept).open();
    s.broken.gate = 403;
    const v = visit(s, kept);
    await v.open();
    expect([v.models, kept.files.size, kept.shown]).toEqual([[], 0, null]);
  });

  it('keeps the files of someone who couldn’t be reached, and not a view without them', async () => {
    const s = storage({ ana: ANA, ben: BEN });
    const kept = computer();
    await visit(s, kept).open();
    s.broken.ben = 0;
    const v = visit(s, kept);
    await v.open();
    expect(v.shown()).toMatchObject({ people: ['ana'], failed: ['ben'] });
    s.broken = {};
    s.asked = [];
    const next = visit(s, kept);
    await next.open();
    expect(next.models.map((m) => [m.checking, m.people])).toEqual([[true, ['ana', 'ben']]]);
    expect(downloaded(s)).toEqual([]);
  });
});

describe('old SPARC’d data alongside', () => {
  const old = (n: number): OldData => ({
    people: [{ code: `old-${n}`, name: `Old ${n}`, bucket: 'old', rows: upload(`ZZ0${n}`, 90 + n), old: { storage: 'https://old.test' } }],
    species: [],
    from: '2024-01-01',
    to: '2024-12-31',
    failed: 0,
    unknownSites: 0,
    untimed: 0,
  });

  it('is counted, swapped and let go without asking storage again, and is never kept', async () => {
    const s = storage({ ana: ANA });
    const kept = computer();
    const v = visit(s, kept);
    await v.open();
    s.asked = [];
    await v.ask({ ask: 'old', old: old(1) });
    expect(v.shown().people).toEqual(['ana', 'old-1']);
    // Let go and replaced before either has been dealt with.
    void v.ask({ ask: 'old', old: null });
    await v.ask({ ask: 'old', old: old(2) });
    expect(v.shown().people).toEqual(['ana', 'old-2']);
    await v.ask({ ask: 'old', old: null });
    expect(v.shown().people).toEqual(['ana']);
    expect(s.asked).toEqual([]);
    expect(JSON.stringify(kept.shown)).not.toContain('old-');
  });
});

describe('old data during a check', () => {
  it('goes at once, and the check goes on', async () => {
    const s = storage({ ana: ANA });
    const v = visit(s);
    await v.open();
    await v.ask({ ask: 'old', old: { people: [{ code: 'old-1', name: 'Old 1', bucket: 'old', rows: upload('ZZ01', 91), old: { storage: 'https://old.test' } }], species: [], from: '2024-01-01', to: '2024-12-31', failed: 0, unknownSites: 0, untimed: 0 } as OldData });
    expect(v.shown().people).toEqual(['ana', 'old-1']);
    s.files.ana = packageOf(upload('AA01', 1, 4));
    let letGo = () => {};
    s.held['ana media.csv'] = new Promise((resolve) => (letGo = resolve));
    const check = v.ask({ ask: 'check' });
    await v.ask({ ask: 'old', old: null });
    expect(v.shown()).toMatchObject({ people: ['ana'], checking: true });
    expect(v.shown().photos).toHaveLength(1);
    letGo();
    await check;
    expect(v.shown()).toMatchObject({ people: ['ana'], checking: false });
    expect(v.shown().photos).toHaveLength(2);
  });
});

describe('a check asked for while the last one is being saved', () => {
  it('goes on when old data goes meanwhile', async () => {
    const s = storage({ ana: ANA });
    const kept = computer();
    const v = visit(s, kept);
    let letGo = () => {};
    const saving = new Promise<void>((resolve) => (letGo = resolve));
    const { saveShown } = kept;
    kept.saveShown = (shown) => saving.then(() => saveShown(shown));
    const open = v.open();
    while (!v.models.length) await new Promise((resolve) => setTimeout(resolve));
    const check = v.ask({ ask: 'check' });
    const old = v.ask({ ask: 'old', old: { people: [{ code: 'old-1', name: 'Old 1', bucket: 'old', rows: upload('ZZ01', 91), old: { storage: 'https://old.test' } }], species: [], from: '2024-01-01', to: '2024-12-31', failed: 0, unknownSites: 0, untimed: 0 } as OldData });
    await old;
    expect(v.shown()).toMatchObject({ people: ['ana', 'old-1'], checking: true });
    letGo();
    await Promise.all([open, check]);
    expect(v.last().tell).toBe('same');
  });
});

describe('the Camtrap DP download', () => {
  const all = { photos: [0, 1], detections: [0], effort: [0, 1], total: 2 } as never;
  const facts = {
    name: 'x',
    title: 'X',
    lab: { title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] },
    created: new Date(0),
    contributor: 'Ana',
    storage: 'https://s.test',
    filters: '',
  };
  const display = { coords: 'latlon' as const, precision: { method: 'round' as const, digits: 1 } };
  const ask = async (v: ReturnType<typeof visit>, build: number) => {
    await v.ask({ ask: 'camtrap', id: 7, build, result: all, display, facts });
    return v.last() as Extract<Tell, { tell: 'camtrap' }>;
  };

  it('is made from the rows of what is shown, kept or not, and refused for anything else', async () => {
    const s = storage({ ana: packageOf({ ...upload('AA01', 1, 2), observations: [tag(1, 'AA01')] }) });
    const kept = computer();
    const v = visit(s, kept);
    await v.open();
    const made = await ask(v, v.shown().build);
    expect(made.id).toBe(7);
    expect(made.files!['media.csv'].trim().split('\n')).toHaveLength(3);
    const again = visit(s, kept);
    await again.open();
    expect(again.shown().checking).toBe(true);
    expect((await ask(again, again.shown().build)).files).toEqual(made.files);
    expect((await ask(again, 99)).files).toBeNull();
  });
});
