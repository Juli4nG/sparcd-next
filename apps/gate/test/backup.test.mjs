// Backups: what a run copies, what it says is wrong, what it clears away, and
// bringing a person or the settings back, from storage or from an exported file.

import { randomBytes } from 'node:crypto';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { checkBackups, copyOf, openBackup } from '../backup-file.mjs';
import { keptCopies, makeBackups } from '../backup.mjs';
import { makeRegistry } from '../people.mjs';
import { makeSettings } from '../settings.mjs';

const DEP = 'north-wash_2026-11-01';
const TABLES = {
  'deployments.csv': `deploymentID,locationID\n${DEP},north-wash\n`,
  'media.csv': `mediaID,deploymentID\nm1,${DEP}\nm2,${DEP}\n`,
  'observations.csv': `observationID,deploymentID,mediaID\no1,${DEP},m1\n`,
  'datapackage.json': '{"name":"ana"}',
};
const SITES = 'locationID,locationName,latitude,longitude\nnorth-wash,North Wash,31.51234,-110.51234\n';
const NOON = Date.parse('2026-11-20T12:00:00Z');
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const key = Buffer.alloc(32, 7);

const person = (code, more = {}) => JSON.stringify({ code, name: code, status: 'active', wrappedSecret: 'v1.a.b', ...more });
const bucketFiles = (bucket, files) => Object.fromEntries(Object.entries(files).map(([name, text]) => [`${bucket}/${name}`, text]));
const LAB = {
  ...bucketFiles('sparcd-next-settings', {
    'lab.json': '{"title":"t","sitePositionDecimals":1}',
    'species.json': '[]',
    'access/sites.csv': SITES,
    'access/people/ana.json': person('ana'),
    'access/people/ben.json': person('ben'),
  }),
  ...bucketFiles('sparcd-next-ana', {
    ...TABLES, [`tags/${DEP}/ben.csv`]: 'observationID\n', 'Media/aa/IMG_1.JPG': 'photo',
  }),
};

/** Backups over an in-memory store (`bucket/key` → text), as storage lists and serves it. */
function setup(objects = LAB) {
  const clock = { t: NOON };
  let version = 0;
  const store = new Map();
  const write = (path, body) => store.set(path, {
    bytes: Buffer.from(body), etag: `"${(version += 1)}"`, lastModified: new Date(clock.t).toISOString(),
  });
  for (const [path, text] of Object.entries(objects)) write(path, text);
  const buckets = new Set([...store.keys()].map((path) => path.split('/')[0]));
  // Ben has a login and no files yet.
  if (buckets.size) buckets.add('sparcd-next-ben');
  const calls = { read: [], put: [], deleted: [] };
  const hooks = {};
  const under = (bucket, prefix) => {
    if (!buckets.has(bucket)) throw new Error(`LIST ${bucket}/${prefix} → 404`);
    return [...store].filter(([path]) => path.startsWith(`${bucket}/${prefix}`))
      .map(([path, o]) => ({ key: path.slice(bucket.length + 1), etag: o.etag, size: o.bytes.length, lastModified: o.lastModified }));
  };
  const upstream = {
    url: (bucket, name) => `${bucket}/${name}`,
    async send(path, { method = 'GET' } = {}) {
      if (method === 'DELETE') {
        calls.deleted.push(path);
        store.delete(path);
        return new Response(null, { status: 204 });
      }
      calls.read.push(path);
      await hooks.read?.(path);
      const got = store.get(path);
      return got ? new Response(got.bytes, { headers: { etag: got.etag, 'content-type': 'text/csv' } }) : new Response('', { status: 404 });
    },
    async listPage(bucket, { delimiter }) {
      const all = under(bucket, '');
      return {
        keys: all.filter((o) => !o.key.includes(delimiter)),
        commonPrefixes: [...new Set(all.filter((o) => o.key.includes(delimiter)).map((o) => o.key.split(delimiter)[0] + delimiter))],
        nextToken: null,
      };
    },
    listAll: async (bucket, prefix) => under(bucket, prefix),
    async getJson(bucket, name) {
      const got = store.get(`${bucket}/${name}`);
      return got ? { status: 200, etag: got.etag, value: JSON.parse(got.bytes) } : { status: 404 };
    },
    async put(bucket, name, body, { ifNoneMatch, ifMatch } = {}) {
      const path = `${bucket}/${name}`;
      if (!buckets.has(bucket)) throw new Error(`PUT ${path} → 404`);
      if ((ifNoneMatch && store.has(path)) || (ifMatch && store.get(path)?.etag !== ifMatch)) return false;
      calls.put.push(path);
      write(path, body);
      return store.get(path).etag;
    },
    bucketExists: async (bucket) => buckets.has(bucket),
    createBucket: async (bucket) => !buckets.has(bucket) && !!buckets.add(bucket),
  };
  const waited = [];
  const settingsBucket = 'sparcd-next-settings';
  const registry = makeRegistry({ upstream, settingsBucket, inNamespace: () => true, wrap: async () => 'v1.c.d' });
  const backups = makeBackups({
    upstream, settingsBucket, registry, settingsFiles: makeSettings({ upstream, settingsBucket }),
    guarded: (bucket) => bucket, now: () => clock.t, wait: async (ms) => { waited.push(ms); },
  });
  const said = [];
  return {
    waited, backups, registry, buckets, store, calls, hooks, clock, write, said,
    say: (line) => said.push(line),
    run: () => backups.run((line) => said.push(line)),
    text: (path) => store.get(path)?.bytes.toString(),
    copies: async (who) => (await backups.stored.copies()).filter((copy) => copy.who === who).map((copy) => copy.at),
    wipe: (bucket) => { for (const path of [...store.keys()]) if (path.startsWith(`${bucket}/`)) store.delete(path); },
    pause: (code) => registry.edit(code, { status: 'paused' }),
  };
}

const sealed = async (backups, dataKey = key) => {
  const parts = [];
  for await (const part of backups.exported(dataKey)) parts.push(part);
  return Buffer.concat(parts);
};

describe('a run', () => {
  test('copies every file but the photos, and nothing again until something changes', async () => {
    const lab = setup();
    assert.equal(await lab.run(), true);
    const [at] = await lab.copies('ana');
    const { files, rows, problems } = await lab.backups.stored.set({ who: 'ana', at });
    assert.deepEqual(Object.keys(files).sort(), ['datapackage.json', 'deployments.csv', 'media.csv', 'observations.csv', `tags/${DEP}/ben.csv`]);
    assert.deepEqual([rows['media.csv'], rows['observations.csv'], problems], [2, 1, []]);
    assert.equal((await copyOf(lab.backups.stored, files['media.csv'].sha256)).toString(), TABLES['media.csv']);
    assert.equal((await lab.copies('ben')).length, 1, 'with no files yet, so a login can come back too');
    assert.equal((await lab.copies('settings')).length, 1);

    Object.assign(lab.calls, { read: [], put: [] });
    lab.clock.t += HOUR;
    assert.equal(await lab.run(), true);
    assert.deepEqual([lab.calls.read, lab.calls.put], [[], ['sparcd-next-backups/running.json', 'sparcd-next-backups/status.json']]);

    lab.write('sparcd-next-ana/observations.csv', `${TABLES['observations.csv']}o2,${DEP},m2\n`);
    Object.assign(lab.calls, { read: [], put: [] });
    lab.clock.t += HOUR;
    await lab.run();
    assert.deepEqual(lab.calls.read.filter((path) => path.startsWith('sparcd-next-ana/')), ['sparcd-next-ana/observations.csv']);
    assert.equal(lab.calls.put.filter((path) => path.startsWith('sparcd-next-backups/files/')).length, 1);
    assert.equal((await lab.copies('ana')).length, 2);
  });

  test('the same bytes written again make no new copy, and are read once', async () => {
    const lab = setup();
    await lab.run();
    lab.write('sparcd-next-ana/media.csv', TABLES['media.csv']);
    await lab.run();
    assert.equal((await lab.copies('ana')).length, 1);
    lab.calls.read = [];
    await lab.run();
    assert.deepEqual(lab.calls.read, []);
  });

  test('a save in the middle of a read still gives tables that fit together', async () => {
    const lab = setup();
    let saved = false;
    lab.hooks.read = (path) => {
      if (saved || path !== 'sparcd-next-ana/media.csv') return;
      saved = true;
      lab.write('sparcd-next-ana/media.csv', `${TABLES['media.csv']}m3,${DEP}\n`);
      lab.write('sparcd-next-ana/observations.csv', `${TABLES['observations.csv']}o3,${DEP},m3\n`);
    };
    assert.equal(await lab.run(), true);
    const { rows, files } = await lab.backups.stored.set({ who: 'ana', at: (await lab.copies('ana'))[0] });
    assert.deepEqual([rows['media.csv'], rows['observations.csv']], [3, 2]);
    assert.equal(files['observations.csv'].etag, lab.store.get('sparcd-next-ana/observations.csv').etag);
  });

  test('a copy lost from the backups is taken again', async () => {
    const lab = setup();
    await lab.run();
    const before = [...lab.store.keys()].filter((path) => path.startsWith('sparcd-next-backups/files/'));
    lab.store.delete(before[0]);
    assert.equal(await lab.run(), true);
    assert.deepEqual([...lab.store.keys()].filter((path) => path.startsWith('sparcd-next-backups/files/')).sort(), before.sort());
  });

  test('says what is wrong, every hour until it is put right', async () => {
    const lab = setup();
    await lab.run();
    lab.write('sparcd-next-ana/media.csv', `mediaID,deploymentID\nm2,${DEP}\n`);
    for (let hour = 0; hour < 2; hour += 1) {
      lab.clock.t += HOUR;
      lab.said.length = 0;
      assert.equal(await lab.run(), false);
      assert.match(lab.said.join('\n'), /PROBLEM: ana: 1 photos in observations\.csv are not in media\.csv/);
    }
    assert.equal(await checkBackups(lab.backups.stored, lab.say, lab.clock.t), false);

    lab.write('sparcd-next-ana/media.csv', TABLES['media.csv']);
    lab.clock.t += HOUR;
    assert.equal(await lab.run(), true);
    assert.equal(await checkBackups(lab.backups.stored, lab.say, lab.clock.t), true);
    assert.equal(await checkBackups(lab.backups.stored, lab.say, lab.clock.t + 4 * HOUR), false, 'and when runs stop');
  });

  test('an emptied bucket or a missing table is a problem, and the earlier copy stays', async () => {
    const lab = setup();
    await lab.run();
    lab.store.delete('sparcd-next-ana/observations.csv');
    lab.clock.t += HOUR;
    assert.equal(await lab.run(), false);
    assert.match(lab.said.join('\n'), /ana: observations\.csv is missing/);
    lab.wipe('sparcd-next-ana');
    lab.clock.t += HOUR;
    assert.equal(await lab.run(), false);
    assert.match(lab.said.join('\n'), /ana: every table is gone/);
    assert.equal((await lab.copies('ana')).length, 3);

    // Still so after something else is saved there.
    lab.write('sparcd-next-ana/tagger-keys.json', '{}');
    lab.clock.t += HOUR;
    lab.said.length = 0;
    assert.equal(await lab.run(), false);
    assert.match(lab.said.join('\n'), /ana: every table is gone/);
    lab.store.delete('sparcd-next-settings/lab.json');
    await lab.run();
    assert.match(lab.said.join('\n'), /settings: lab\.json is missing/);
  });

  test('someone taken off the list is fine while their bucket is there, and a problem once both are gone', async () => {
    const lab = setup();
    await lab.run();
    lab.store.delete('sparcd-next-settings/access/people/ana.json');
    assert.equal(await lab.run(), true);
    lab.wipe('sparcd-next-ana');
    lab.buckets.delete('sparcd-next-ana');
    assert.equal(await lab.run(), false);
    assert.match(lab.said.join('\n'), /ana: their login and their bucket are both gone/);
  });

  test('a file that never stops changing is read again on the next run', async () => {
    const lab = setup();
    let n = 0;
    lab.hooks.read = (path) => {
      if (path === 'sparcd-next-ana/observations.csv') lab.write(path, `${TABLES['observations.csv']}x${(n += 1)},${DEP},m2\n`);
    };
    assert.equal(await lab.run(), true);
    lab.hooks.read = null;
    lab.calls.read = [];
    await lab.run();
    assert.deepEqual(lab.calls.read.filter((path) => path.startsWith('sparcd-next-ana/')), ['sparcd-next-ana/observations.csv']);
  });

  test('one at a time, and a lock left by a run that died gives way after an hour', async () => {
    const lab = setup();
    let second;
    lab.hooks.read = () => { second ??= lab.backups.run(() => {}).then(() => 'ran', (err) => err.message); };
    assert.equal(await lab.run(), true);
    assert.match(await second, /another backup or restore is running/);
    assert.equal(lab.store.has('sparcd-next-backups/running.json'), false);

    lab.write('sparcd-next-backups/running.json', JSON.stringify({ at: new Date(lab.clock.t).toISOString() }));
    await assert.rejects(lab.run(), /another backup or restore is running/);
    lab.clock.t += HOUR + 1000;
    assert.equal(await lab.run(), true);
  });

  test('one bucket that cannot be read does not stop the others', async () => {
    const lab = setup({ ...LAB, 'sparcd-next-settings/access/people/abe.json': person('abe') });
    assert.equal(await lab.run(), false);
    assert.match(lab.said.join('\n'), /abe: not copied: LIST/);
    assert.equal((await lab.copies('ana')).length, 1);
  });

  test('"backups" can never be a person', async () => {
    await assert.rejects(setup().registry.add('backups', 'B'), { status: 400 });
  });
});

describe('clearing old copies', () => {
  test('keeps every copy for 30 days, one a day for a year, and how things stood before that', () => {
    const now = Date.parse('2026-12-31T12:00:00Z');
    const sound = (at) => ({ at, ok: true });
    const kept = keptCopies([
      '2025-03-01T09-00-00Z', '2025-11-01T09-00-00Z', // older than a year
      '2026-06-01T09-00-00Z', '2026-06-01T17-00-00Z', '2026-06-02T09-00-00Z',
      '2026-12-20T09-00-00Z', '2026-12-20T10-00-00Z',
    ].map(sound), now);
    assert.deepEqual([...kept].sort(), [
      '2025-11-01T09-00-00Z', '2026-06-01T17-00-00Z', '2026-06-02T09-00-00Z', '2026-12-20T09-00-00Z', '2026-12-20T10-00-00Z',
    ]);
    assert.deepEqual([...keptCopies([sound('2020-01-01T00-00-00Z')], now)], ['2020-01-01T00-00-00Z'], 'the only copy always stays');
    const broken = (at) => ({ at, ok: false });
    assert.deepEqual([...keptCopies([
      sound('2020-01-01T00-00-00Z'), broken('2020-01-02T00-00-00Z'),
      sound('2026-06-01T08-00-00Z'), sound('2026-06-01T09-00-00Z'), broken('2026-06-01T17-00-00Z'),
    ], now)].sort(), [
      '2020-01-01T00-00-00Z', '2020-01-02T00-00-00Z', '2026-06-01T09-00-00Z', '2026-06-01T17-00-00Z',
    ], 'a broken copy never takes the place of a good one');
  });

  test('deletes only in the backups bucket, and only files no kept copy names', async () => {
    const lab = setup();
    const tags = (n) => `${TABLES['observations.csv']}o9,${DEP},m${n}\n`;
    await lab.run();
    lab.clock.t += HOUR;
    lab.write('sparcd-next-ana/observations.csv', tags(2));
    await lab.run();
    const gone = (await lab.copies('ana')).sort()[0];
    const { files } = await lab.backups.stored.set({ who: 'ana', at: gone });
    const deleted = () => lab.calls.deleted.filter((path) => !path.endsWith('/running.json')).sort();
    assert.deepEqual(deleted(), []);

    lab.clock.t += 31 * DAY;
    assert.equal(await lab.run(), true);
    assert.deepEqual(deleted(), [
      `sparcd-next-backups/files/${files['observations.csv'].sha256}.gz`,
      `sparcd-next-backups/sets/ana/${gone}.json`,
    ]);
    const [at] = await lab.copies('ana');
    for (const file of Object.values((await lab.backups.stored.set({ who: 'ana', at })).files)) await copyOf(lab.backups.stored, file.sha256);
  });
});

describe('putting back', () => {
  test('a wiped person comes back as they were, with their login', async () => {
    const lab = setup();
    await lab.run();
    const [at] = await lab.copies('ana');
    await assert.rejects(lab.backups.restore('ana', at, lab.backups.stored, lab.say), /pause ana first/);
    const login = lab.text('sparcd-next-settings/access/people/ana.json');

    lab.wipe('sparcd-next-ana');
    lab.buckets.delete('sparcd-next-ana');
    lab.store.delete('sparcd-next-settings/access/people/ana.json');
    lab.clock.t += HOUR;
    await lab.run();
    await lab.backups.restore('ana', at, lab.backups.stored, lab.say);
    for (const [name, text] of Object.entries(TABLES)) assert.equal(lab.text(`sparcd-next-ana/${name}`), text, name);
    assert.equal(lab.text(`sparcd-next-ana/tags/${DEP}/ben.csv`), 'observationID\n');
    assert.equal(lab.text('sparcd-next-settings/access/people/ana.json'), login);
    const puts = lab.calls.put.filter((path) => path.startsWith('sparcd-next-ana/')).slice(0, 4).map((path) => path.split('/')[1]);
    assert.deepEqual(puts, ['deployments.csv', 'media.csv', 'observations.csv', 'datapackage.json'], 'in the order the apps write');
  });

  test('going back an hour keeps what was there, and leaves newer files alone', async () => {
    const lab = setup();
    await lab.run();
    const [at] = await lab.copies('ana');
    const bad = `observationID,deploymentID,mediaID\n`;
    lab.write('sparcd-next-ana/observations.csv', bad);
    lab.write('sparcd-next-ana/tagger-keys.json', '{}');
    await lab.pause('ana');
    // In the same second as the run: the copy of what was there must not take the older one's place.
    await lab.backups.restore('ana', at, lab.backups.stored, lab.say);
    assert.equal(lab.text('sparcd-next-ana/observations.csv'), TABLES['observations.csv']);
    assert.equal(lab.text('sparcd-next-ana/tagger-keys.json'), '{}');
    assert.match(lab.said.join('\n'), /put back 1 of 5 files; 1 added since are still there/);
    const times = (await lab.copies('ana')).sort();
    assert.equal(times.length, 2);
    const saved = await lab.backups.stored.set({ who: 'ana', at: times[1] });
    assert.equal((await copyOf(lab.backups.stored, saved.files['observations.csv'].sha256)).toString(), bad);
    assert.equal(JSON.parse(lab.text('sparcd-next-settings/access/people/ana.json')).status, 'paused', 'their login is left as it is');
    assert.deepEqual(lab.waited, [60_000], 'a save on its way when they were paused lands first');
  });

  test('a damaged copy is refused before anything is replaced', async () => {
    const lab = setup();
    await lab.run();
    const [at] = await lab.copies('ana');
    const { files } = await lab.backups.stored.set({ who: 'ana', at });
    for (const [name, text] of Object.entries(TABLES)) lab.write(`sparcd-next-ana/${name}`, `${text}\n`);
    await lab.pause('ana');
    lab.write(`sparcd-next-backups/files/${files['observations.csv'].sha256}.gz`, 'not it');
    await assert.rejects(lab.backups.restore('ana', at, lab.backups.stored, lab.say));
    for (const [name, text] of Object.entries(TABLES)) assert.equal(lab.text(`sparcd-next-ana/${name}`), `${text}\n`, name);
    assert.equal(lab.store.has('sparcd-next-backups/running.json'), false);
  });

  test('the settings come back through the writer that rounds positions, and people are left alone', async () => {
    const lab = setup();
    await lab.run();
    const [at] = await lab.copies('settings');
    lab.write('sparcd-next-settings/access/sites.csv', 'locationID,locationName,latitude,longitude\n');
    lab.write('sparcd-next-settings/lab.json', '{"title":"x"}');
    lab.store.delete('sparcd-next-settings/access/people/ben.json');
    await lab.backups.restore('settings', at, lab.backups.stored, lab.say);
    assert.equal(lab.text('sparcd-next-settings/access/sites.csv'), SITES);
    assert.equal(JSON.parse(lab.text('sparcd-next-settings/lab.json')).title, 't');
    assert.match(lab.text('sparcd-next-settings/sites.csv'), /north-wash,North Wash,31\.5,-110\.5,8000/);
    assert.equal(lab.store.has('sparcd-next-settings/access/people/ben.json'), false);
  });

  test('an unknown time or a name that is no person is refused', async () => {
    const lab = setup();
    await lab.run();
    await assert.rejects(lab.backups.restore('ana', '2026-01-01T00-00-00Z', lab.backups.stored, lab.say), /no copy of ana/);
    await assert.rejects(lab.backups.restore('backups', '2026-01-01T00-00-00Z', lab.backups.stored, lab.say), /not a person code/);
  });
});

describe('the exported file', () => {
  test('brings everything back on storage that has nothing', async () => {
    const lab = setup();
    await lab.run();
    const source = openBackup(key, await sealed(lab.backups));
    assert.equal(await checkBackups(source, () => {}, lab.clock.t), true);
    const fresh = setup({});
    const at = Object.fromEntries((await source.copies()).map((copy) => [copy.who, copy.at]));
    await fresh.backups.restore('settings', at.settings, source, fresh.say);
    await fresh.backups.restore('ana', at.ana, source, fresh.say);
    // Ben never uploaded, and his login comes back all the same.
    await fresh.backups.restore('ben', at.ben, source, fresh.say);
    for (const path of Object.keys(LAB)) {
      if (path.includes('/Media/')) assert.equal(fresh.text(path), undefined, path);
      else assert.equal(fresh.text(path), LAB[path], path);
    }
  });

  test('holds the last good copy as well when the newest has a problem', async () => {
    const lab = setup();
    await lab.run();
    const [good] = await lab.copies('ana');
    lab.store.delete('sparcd-next-ana/media.csv');
    lab.clock.t += HOUR;
    await lab.run();
    const source = openBackup(key, await sealed(lab.backups));
    const times = (await source.copies()).filter((copy) => copy.who === 'ana').map((copy) => copy.at);
    assert.equal(times.length, 2);
    assert.ok(times.includes(good));
    assert.equal(await checkBackups(source, () => {}, lab.clock.t), false);
  });

  test('is unreadable without the key, and refused when cut short or changed', async () => {
    const lab = setup();
    await lab.run();
    const bytes = await sealed(lab.backups);
    assert.equal(bytes.includes('north-wash'), false);
    assert.throws(() => openBackup(randomBytes(32), bytes), /another DATA_KEY/);
    assert.throws(() => openBackup(key, bytes.subarray(0, -1)), /damaged or cut short/);
    const changed = Buffer.from(bytes);
    changed[bytes.length >> 1] ^= 1;
    assert.throws(() => openBackup(key, changed), /damaged/);
    assert.throws(() => openBackup(key, Buffer.from('connection refused')), /not a SPARC'd backup/);
  });
});
