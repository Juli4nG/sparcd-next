// Area access: a person given areas or sites sees other people's uploads there,
// and of them only photos taken in the dates they were given, served as
// filtered views of the owner's files. A Tagger tags them and writes nothing else.

import { createHash } from 'node:crypto';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { csvRows } from '../csv.mjs';
import { DROP_CONTENT_TYPE, TAGS_MAX_BYTES, makeDropbox } from '../dropbox.mjs';
import { areaOf, makeLabTagging } from '../labtagging.mjs';
import { makeApi } from '../admin.mjs';
import { makeRegistry } from '../people.mjs';
import { makeRemovals } from '../removals.mjs';
import { NOT_YOURS, decide } from '../rules.mjs';

const hex = (n) => n.toString(16).padStart(64, '0');
const ONE = 'north-wash_2026-11-01';
const TWO = 'south-mesa_2026-11-02';
const OWN_SITE = 'ana-creek-bend_2026-11-03';
const PLAIN = 'plain-flat_2026-11-04';
const SHARE_COPY = `${'k'.repeat(26)}-1`;
const SITES = 'locationID,locationName,latitude,longitude,deploymentGroups\n'
  + 'north-wash,North Wash,31.51234,-110.51234,area:Area 1\n'
  + 'south-mesa,South Mesa,31.21234,-110.21234,area:Area 2\n'
  + 'plain-flat,Plain Flat,31.31234,-110.31234,\n';
const DEPLOYMENTS = 'deploymentID,locationID,locationName,latitude,longitude,coordinateUncertainty,deploymentGroups\n'
  + `${ONE},north-wash,North Wash,31.51234,-110.51234,,area:Area 1\n`
  + `${TWO},south-mesa,South Mesa,31.21234,-110.21234,,area:Area 2\n`
  // A site the owner added keeps the area it was made with; one on the lab's list takes the list's.
  + `${OWN_SITE},ana-creek-bend,Creek Bend,31.11234,-110.11234,,area:Area 2\n`
  + `${PLAIN},plain-flat,Plain Flat,31.31234,-110.31234,,area:Area 1\n`
  + `${SHARE_COPY},,,31.2,-110.2,8000,area:Area 2 | share:kkkk\n`;
const MEDIA_HEADER = 'mediaID,deploymentID,timestamp,filePath,filePublic\n';
const media = (id, dep, open = 'true') => `${hex(id)},${dep},t,Media/${hex(id)}/IMG_${id}.JPG,${open}\n`;
const MEDIA = MEDIA_HEADER + media(1, ONE) + media(2, TWO) + media(3, TWO, 'false') + media(4, OWN_SITE) + media(5, PLAIN)
  + media(6, SHARE_COPY);
const OBS_HEADER = 'observationID,deploymentID,mediaID,observationType\n';
const OBSERVATIONS = OBS_HEADER + `o1,${ONE},${hex(1)},animal\no2,${TWO},${hex(2)},animal\no3,${TWO},${hex(3)},human\no4,${OWN_SITE},${hex(4)},blank\n`;

const PEOPLE = {
  ana: { code: 'ana', name: 'Ana', status: 'active' },
  cal: { code: 'cal', name: 'Cal', status: 'active' },
  fay: { code: 'fay', name: 'Fay', status: 'paused' },
  ben: { code: 'ben', name: 'Ben', status: 'active', areas: ['Area 2'], areaAccess: 'tag' },
  pat: { code: 'pat', name: 'Pat', status: 'active', canUpload: false, areas: ['Area 1'] },
  vic: { code: 'vic', name: 'Vic', status: 'active' },
  eve: { code: 'eve', name: 'Eve', status: 'active', admin: true },
};

/** An in-memory store (`bucket/key` → text) behind lab tagging, the drop box and the registry. */
function setup(objects = {}) {
  const store = new Map(Object.entries({
    'sparcd-next-settings/lab.json': '{"title":"t","sitePositionDecimals":1}',
    'sparcd-next-settings/access/sites.csv': SITES,
    'sparcd-next-ana/deployments.csv': DEPLOYMENTS,
    'sparcd-next-ana/media.csv': MEDIA,
    'sparcd-next-ana/observations.csv': OBSERVATIONS,
    [`sparcd-next-ana/tags/${ONE}/vic.csv`]: `${OBS_HEADER}v1,${ONE},${hex(1)},animal\n`,
    [`sparcd-next-ana/tags/${TWO}/vic.csv`]: `${OBS_HEADER}v2,${TWO},${hex(2)},animal\n`,
    'sparcd-next-cal/deployments.csv': DEPLOYMENTS.split('\n').slice(0, 2).join('\n'),
    'sparcd-next-fay/deployments.csv': DEPLOYMENTS,
    'sparcd-next-fay/media.csv': MEDIA,
    ...objects,
  }).map(([path, text]) => [path, { text, etag: '"1"' }]));
  let version = 1;
  const write = (path, text) => store.set(path, { text, etag: `"${(version += 1)}"` });
  const upstream = {
    url: (bucket, key) => `${bucket}/${key}`,
    async send(path) {
      const got = store.get(path);
      if (typeof got?.text === 'function') return got.text();
      return got ? new Response(got.text, { headers: { etag: got.etag } }) : new Response('', { status: 404 });
    },
    async listAll(bucket, prefix) {
      return [...store].filter(([path]) => path.startsWith(`${bucket}/${prefix}`))
        .map(([path, { etag }]) => ({ key: path.slice(bucket.length + 1), etag, size: 1 }));
    },
    async getJson(bucket, key) {
      const got = store.get(`${bucket}/${key}`);
      return got ? { status: 200, etag: got.etag, value: JSON.parse(got.text) } : { status: 404 };
    },
    async put(bucket, key, body, { ifMatch, ifNoneMatch } = {}) {
      const got = store.get(`${bucket}/${key}`);
      if ((ifNoneMatch === '*' && got) || (ifMatch && got?.etag !== ifMatch)) return false;
      write(`${bucket}/${key}`, body.toString());
      return store.get(`${bucket}/${key}`).etag;
    },
    bucketExists: async () => false,
    createBucket: async () => true,
  };
  const people = { get: (code) => PEOPLE[code] ?? null, all: () => Object.values(PEOPLE), reread: async () => {} };
  const options = { upstream, people, settingsBucket: 'sparcd-next-settings', retryMs: 1 };
  const clock = { t: 1e12 };
  const lab = makeLabTagging({ ...options, now: () => clock.t });
  const decideDrop = makeDropbox(options);
  const ask = async (who, op, key, { bucket = 'sparcd-next-ana', query = '', person = PEOPLE[who], ...extra } = {}) => {
    const request = {
      op, bucket, key, query: new URLSearchParams(query), presigned: false, ifMatch: null, ifNoneMatch: null,
      forwards: [], bytes: 0, contentType: null, ...extra,
    };
    let verdict = decide(person, { ...request, settingsBucket: 'sparcd-next-settings' });
    if (verdict.reason === NOT_YOURS) verdict = await lab.decideLab(person, request);
    if (verdict.reason === NOT_YOURS) verdict = await decideDrop(person, request);
    return verdict;
  };
  const allowed = async (...args) => (await ask(...args)).allow;
  const put = (who, key, { text = OBS_HEADER, ...extra } = {}) => ask(who, 'PutObject', key, {
    bytes: text.length, body: [Buffer.from(text)], contentType: DROP_CONTENT_TYPE, forwards: ['content-type', 'if-none-match'], ifNoneMatch: '*', ...extra,
  });
  /** What the gate answers this person for a read it allows, as rows by column. */
  const read = async (who, key, { bucket = 'sparcd-next-ana', person = PEOPLE[who], query = '' } = {}) => {
    const op = key === '' ? 'ListObjectsV2' : 'GetObject';
    const verdict = await ask(who, op, key, { bucket, person, query });
    assert.equal(verdict.allow, true, `${who} ${key}: ${verdict.reason}`);
    assert.ok(verdict.rebuilt, `${who} ${key} is filtered`);
    return lab.answer(verdict, bucket, new URLSearchParams(query).get('prefix') ?? '');
  };
  const rows = async (...args) => {
    const [header, ...body] = csvRows((await read(...args)).body);
    return body.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i]])));
  };
  const api = makeApi({
    settingsBucket: 'sparcd-next-settings',
    people,
    registry: makeRegistry({ upstream, settingsBucket: 'sparcd-next-settings', inNamespace: () => true, wrap: async () => 'v1.x.y' }),
    settings: null,
    labTagging: lab,
    removals: makeRemovals({ upstream, people, labTagging: lab, inNamespace: (bucket) => bucket !== 'sparcd-next-vic', now: () => clock.t }),
    log: () => {},
  });
  const call = (who, name, { target, body, person = PEOPLE[who] } = {}) =>
    api({ name, target }, person, { body: Buffer.from(body === undefined ? '' : JSON.stringify(body)), ifMatch: null, ifNoneMatch: null });
  return { store, write, clock, lab, ask, allowed, put, read, rows, call };
}

const ids = (list) => list.map((r) => r.deploymentID);

test('an upload counts in its site’s area from the lab’s list, else the area it was made with', () => {
  const sites = new Map([['north-wash', 'Area 1'], ['plain-flat', null]]);
  assert.equal(areaOf({ locationID: 'north-wash', deploymentGroups: 'area:Area 2' }, sites), 'Area 1');
  assert.equal(areaOf({ locationID: 'plain-flat', deploymentGroups: 'area:Area 1' }, sites), null);
  assert.equal(areaOf({ locationID: 'ana-bend', deploymentGroups: 'trail | area: Area 2 ' }, sites), 'Area 2');
  assert.equal(areaOf({ locationID: 'ana-bend', deploymentGroups: 'Area:Area 2' }, sites), 'Area 2');
  assert.equal(areaOf({ locationID: 'ana-bend', deploymentGroups: '' }, sites), null);
  // Trimmed, then exact.
  assert.equal(areaOf({ locationID: ' north-wash ', deploymentGroups: 'area:Area 2' }, sites), 'Area 1');
  assert.equal(areaOf({ locationID: 'North-Wash', deploymentGroups: 'area:Area 2' }, sites), 'Area 2');
});

test('a padded locationID counts in the listed site’s area, not the group the row has', async () => {
  const padded = DEPLOYMENTS.replace(`${TWO},south-mesa,South Mesa,31.21234,-110.21234,,area:Area 2`, `${TWO},south-mesa ,South Mesa,31.21234,-110.21234,,area:Area 1`);
  const { rows } = setup({ 'sparcd-next-ana/deployments.csv': padded });
  assert.deepEqual(ids(await rows('ben', 'deployments.csv')), [TWO, OWN_SITE]);
  assert.deepEqual(ids(await rows('pat', 'deployments.csv')), [ONE]);
});

test('a lab whose list predates access/sites.csv takes its areas from sites.csv', async () => {
  const { rows, call, store } = setup({ 'sparcd-next-settings/sites.csv': SITES });
  store.delete('sparcd-next-settings/access/sites.csv');
  // Plain Flat is on the list with no area, whatever its upload was made with.
  assert.deepEqual(ids(await rows('pat', 'deployments.csv')), [ONE]);
  assert.equal((await call('eve', 'add', { body: { code: 'pia', name: 'Pia', areas: ['Area 2'] } })).status, 200);
});

test('a list that names a site twice shuts area access', async () => {
  const twice = `${SITES}north-wash,North Wash,31.51234,-110.51234,area:Area 2\n`;
  const { allowed } = setup({ 'sparcd-next-settings/access/sites.csv': twice });
  assert.equal(await allowed('ben', 'GetObject', 'deployments.csv'), false);
  assert.equal(await allowed('pat', 'GetObject', 'deployments.csv'), false);
  assert.equal(await allowed('eve', 'GetObject', 'deployments.csv'), true);
});

describe('a helper who tags Area 2', () => {
  test('reads Area 2 rows only, positions rounded, sites named', async () => {
    const { rows } = setup();
    const deployments = await rows('ben', 'deployments.csv');
    assert.deepEqual(ids(deployments), [TWO, OWN_SITE]);
    assert.deepEqual([deployments[0].locationID, deployments[0].locationName, deployments[0].latitude, deployments[0].coordinateUncertainty],
      ['south-mesa', 'South Mesa', '31.2', '8000']);
    // The private photo is not offered, nor is the share copy, nor the rows on them.
    assert.deepEqual((await rows('ben', 'media.csv')).map((r) => r.mediaID), [hex(2), hex(4)]);
    assert.deepEqual((await rows('ben', 'observations.csv')).map((r) => r.observationID), ['o2', 'o4']);
  });

  test('sees only Area 2 photos and tags files, listed or read', async () => {
    const { allowed, read, write } = setup();
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(4)}/IMG_4.JPG`, { presigned: true }), true);
    for (const id of [1, 3, 5, 6]) assert.equal(await allowed('ben', 'GetObject', `Media/${hex(id)}/thumb.jpg`), false, id);
    assert.equal(await allowed('ben', 'GetObject', `tags/${TWO}/vic.csv`), true);
    assert.equal(await allowed('ben', 'HeadObject', `tags/${ONE}/vic.csv`), false);
    const listing = (await read('ben', '', { query: 'list-type=2&prefix=tags/' })).body;
    assert.match(listing, new RegExp(`<Key>tags/${TWO}/vic.csv</Key><StorageClass>`));
    assert.doesNotMatch(listing, new RegExp(ONE));
    // Vic tags a private photo: nothing Ben is listed changes.
    write(`sparcd-next-ana/tags/${TWO}/vic.csv`, `${OBS_HEADER}v2,${TWO},${hex(2)},animal\nv3,${TWO},${hex(3)},animal\n`);
    assert.equal((await read('ben', '', { query: 'list-type=2&prefix=tags/' })).body, listing);
    assert.equal(await allowed('ben', 'ListObjectsV2', '', { query: 'list-type=2&prefix=tags/&delimiter=/' }), false);
    for (const key of ['shares.json', 'datapackage.json', `Media/${hex(2)}/x.jpg`]) assert.equal(await allowed('ben', 'GetObject', key), false, key);
  });

  test('tags Area 2 but not Area 1, and only their own file', async () => {
    const { put } = setup();
    assert.equal((await put('ben', `tags/${TWO}/ben.csv`)).allow, true);
    assert.equal((await put('ben', `tags/${OWN_SITE}/ben.csv`)).allow, true);
    assert.match((await put('ben', `tags/${ONE}/ben.csv`)).reason, /not one you were given/);
    assert.match((await put('ben', `tags/${TWO}/vic.csv`)).reason, /only your own tags/);
    assert.match((await put('ben', `tags/${TWO}/ben.csv`, { ifNoneMatch: null, forwards: ['content-type'] })).reason, /If-Match/);
  });

  test('a paused owner, or one with nothing in Area 2, stays closed', async () => {
    const { allowed } = setup();
    assert.equal(await allowed('ben', 'GetObject', 'media.csv', { bucket: 'sparcd-next-fay' }), false);
    assert.equal((await setup().ask('ben', 'GetObject', 'media.csv', { bucket: 'sparcd-next-cal' })).reason, NOT_YOURS);
  });
});

describe('a partner who views Area 1', () => {
  test('reads Area 1 only', async () => {
    const { rows, allowed } = setup();
    assert.deepEqual(ids(await rows('pat', 'deployments.csv')), [ONE]);
    assert.deepEqual(ids(await rows('pat', 'media.csv')), [ONE]);
    assert.deepEqual(ids(await rows('pat', 'observations.csv')), [ONE]);
    assert.equal(await allowed('pat', 'GetObject', `Media/${hex(1)}/view.jpg`), true);
    assert.equal(await allowed('pat', 'GetObject', `Media/${hex(2)}/view.jpg`), false);
  });

  test('writes nothing anywhere, their own bucket included', async () => {
    const { put } = setup({ 'sparcd-next-ana/shares.json': JSON.stringify({ shares: [{ id: 'a'.repeat(26), expiresAt: '2099-01-01T00:00:00Z' }] }) });
    for (const [key, bucket] of [[`tags/${ONE}/pat.csv`, 'sparcd-next-ana'], [`shared/${'a'.repeat(26)}/tags/pat.csv`, 'sparcd-next-ana'],
      ['media.csv', 'sparcd-next-pat'], [`Media/${hex(9)}/IMG_9.JPG`, 'sparcd-next-pat'], ['shares.json', 'sparcd-next-pat']]) {
      assert.match((await put('pat', key, { bucket, forwards: ['content-type'], ifNoneMatch: '*' })).reason, /for viewing data/, key);
    }
  });

  test('tags nothing, whatever lab tagging says', async () => {
    for (const lab of ['{}', '{"labTagging":true}']) {
      const { put, call } = setup({ 'sparcd-next-settings/lab.json': lab });
      assert.match((await put('pat', `tags/${ONE}/pat.csv`)).reason, /for viewing data/, lab);
      assert.equal((await call('pat', 'lab')).json.tagging, false, lab);
    }
  });
});

describe('the lab’s site list', () => {
  const COLUMNS = 'locationID,locationName,latitude,longitude,coordinateUncertainty,deploymentGroups\n';
  const NORTH = 'north-wash,North Wash,31.5,-110.5,8000,area:Area 1\n';
  const PUBLISHED = `${COLUMNS}${NORTH}south-mesa,South Mesa,31.2,-110.2,8000,area:Area 2\nplain-flat,Plain Flat,31.3,-110.3,8000,\n`;
  const SETTINGS = { bucket: 'sparcd-next-settings' };

  test('a partner reads only the sites in their areas, by GET and HEAD alike, with the ETag of what they get', async () => {
    const { ask, read, write, lab } = setup({ 'sparcd-next-settings/sites.csv': PUBLISHED });
    const got = await read('pat', 'sites.csv', SETTINGS);
    assert.equal(got.body, COLUMNS + NORTH);
    assert.match(got.etag, /^"[0-9a-f]{32}"$/);
    assert.equal((await lab.answer(await ask('pat', 'HeadObject', 'sites.csv', SETTINGS), 'sparcd-next-settings', '')).etag, got.etag);
    assert.equal((await read('pat', 'sites.csv', { ...SETTINGS, person: { ...PEOPLE.pat, areas: [] } })).body, COLUMNS);
    // A site out of view changes, then one in view.
    write('sparcd-next-settings/sites.csv', PUBLISHED.replace('South Mesa', 'South Bench'));
    assert.equal((await read('pat', 'sites.csv', SETTINGS)).etag, got.etag);
    write('sparcd-next-settings/sites.csv', PUBLISHED.replace('North Wash', 'North Bench'));
    assert.notEqual((await read('pat', 'sites.csv', SETTINGS)).etag, got.etag);
  });

  test('a site’s area is the exact list’s, as for an upload', async () => {
    const { read, write, lab } = setup({ 'sparcd-next-settings/sites.csv': PUBLISHED });
    write('sparcd-next-settings/access/sites.csv', SITES.replace('area:Area 2', 'area:Area 1'));
    lab.forgetLab();
    assert.deepEqual(csvRows((await read('pat', 'sites.csv', SETTINGS)).body).slice(1).map(([id]) => id), ['north-wash', 'south-mesa']);
  });

  test('volunteers, helpers and admins read it as stored; a partner can’t while lab.json is unusable', async () => {
    const { ask } = setup({ 'sparcd-next-settings/sites.csv': PUBLISHED });
    for (const person of [PEOPLE.vic, PEOPLE.ben, PEOPLE.eve, { ...PEOPLE.eve, canUpload: false }]) {
      for (const op of ['GetObject', 'HeadObject']) assert.deepEqual(await ask(person.code, op, 'sites.csv', { ...SETTINGS, person }), { allow: true }, person.code);
    }
    const broken = setup({ 'sparcd-next-settings/sites.csv': PUBLISHED, 'sparcd-next-settings/lab.json': '{"sitePositionDecimals":9}' });
    assert.equal(await broken.read('pat', 'sites.csv', SETTINGS), null);
    assert.equal(await setup().read('pat', 'sites.csv', SETTINGS), undefined);
  });
});

describe('everyone else', () => {
  test('a volunteer with no areas gets only their own', async () => {
    const { ask, allowed } = setup();
    for (const key of ['deployments.csv', 'media.csv', 'observations.csv', `Media/${hex(1)}/thumb.jpg`, `tags/${ONE}/vic.csv`]) {
      assert.equal((await ask('vic', 'GetObject', key)).reason, NOT_YOURS, key);
    }
    assert.equal((await ask('vic', 'PutObject', `tags/${ONE}/vic.csv`)).reason, NOT_YOURS);
    assert.equal(await allowed('vic', 'GetObject', 'media.csv', { bucket: 'sparcd-next-vic' }), true);
  });

  test('an admin reads all as stored and tags with lab tagging off', async () => {
    const { ask, put } = setup();
    for (const key of ['deployments.csv', 'media.csv', 'observations.csv', 'shares.json', `Media/${hex(3)}/IMG_3.JPG`]) {
      assert.deepEqual(await ask('eve', 'GetObject', key), { allow: true }, key);
    }
    assert.equal((await put('eve', `tags/${ONE}/eve.csv`)).allow, true);
    assert.equal((await put('eve', `tags/${ONE}/ben.csv`)).allow, false);
  });

  test('with lab tagging on, a person with areas sees every upload as lab tagging serves it', async () => {
    const { ask, rows } = setup({ 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
    assert.deepEqual(await ask('ben', 'GetObject', 'media.csv'), { allow: true });
    assert.deepEqual(ids(await rows('ben', 'deployments.csv')), [ONE, TWO, OWN_SITE, PLAIN]);
  });

  test('with lab tagging on, a partner still sees only their areas, and with none nothing at all', async () => {
    const { ask, allowed, rows, call } = setup({ 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
    assert.deepEqual(ids(await rows('pat', 'deployments.csv')), [ONE]);
    assert.deepEqual(ids(await rows('pat', 'media.csv')), [ONE]);
    assert.equal(await allowed('pat', 'GetObject', `Media/${hex(1)}/view.jpg`), true);
    assert.equal(await allowed('pat', 'GetObject', `Media/${hex(2)}/view.jpg`), false);
    assert.equal(await allowed('pat', 'GetObject', `tags/${TWO}/vic.csv`), false);
    assert.deepEqual((await call('pat', 'lab')).json, { tagging: false, people: [{ code: 'ana', name: 'Ana', bucket: 'sparcd-next-ana' }, { code: 'cal', name: 'Cal', bucket: 'sparcd-next-cal' }] });
    const none = { ...PEOPLE.pat, areas: [] };
    for (const key of ['deployments.csv', 'media.csv', 'observations.csv', `Media/${hex(1)}/view.jpg`, `tags/${ONE}/vic.csv`]) {
      assert.equal((await ask('pat', 'GetObject', key, { person: none })).reason, NOT_YOURS, key);
    }
    assert.equal((await ask('pat', 'ListObjectsV2', '', { person: none, query: 'list-type=2&prefix=tags/' })).reason, NOT_YOURS);
    assert.deepEqual((await call('pat', 'lab', { person: none })).json, { tagging: false, people: [] });
  });

  test('an unusable lab.json shuts area access', async () => {
    const { ask } = setup({ 'sparcd-next-settings/lab.json': '{"sitePositionDecimals":9}' });
    assert.equal((await ask('ben', 'GetObject', 'media.csv')).reason, NOT_YOURS);
    assert.equal((await ask('eve', 'PutObject', `tags/${ONE}/eve.csv`, {
      bytes: OBS_HEADER.length, body: [Buffer.from(OBS_HEADER)], contentType: DROP_CONTENT_TYPE, forwards: ['content-type', 'if-none-match'], ifNoneMatch: '*',
    })).allow, true);
  });
});

describe('a site list that can’t be read or checked shuts area access, and only that', () => {
  const BROKEN = {
    'a failed read': () => new Response('', { status: 500 }),
    'one over 1 MiB': SITES.padEnd(1024 * 1024 + 1),
    'one that does not parse': `${SITES}"north-wash`,
    'one without a locationID column': SITES.replace('locationID', 'siteID'),
  };
  const SETTINGS = { bucket: 'sparcd-next-settings' };
  for (const [kind, broken] of Object.entries(BROKEN)) {
    for (const legacy of [false, true]) {
      test(`${kind} of ${legacy ? 'a sites.csv that predates access/sites.csv' : 'access/sites.csv'}`, async () => {
        const at = (objects) => {
          const lab = setup(legacy ? { ...objects, 'sparcd-next-settings/sites.csv': broken }
            : { ...objects, 'sparcd-next-settings/access/sites.csv': broken, 'sparcd-next-settings/sites.csv': SITES });
          if (legacy) lab.store.delete('sparcd-next-settings/access/sites.csv');
          return lab;
        };
        const off = at();
        for (const who of ['ben', 'pat']) assert.equal((await off.ask(who, 'GetObject', 'media.csv')).reason, NOT_YOURS, who);
        // A list storage doesn't give isn't an empty one.
        if (kind === 'a failed read') assert.equal((await off.call('ben', 'lab')).status, 503);
        else assert.deepEqual((await off.call('ben', 'lab')).json, { tagging: false, people: [] });
        assert.deepEqual((await off.call('vic', 'lab')).json, { tagging: false, people: [] });
        const sites = await off.ask('pat', 'GetObject', 'sites.csv', SETTINGS);
        assert.equal(await off.lab.answer(sites, 'sparcd-next-settings', '').catch(() => null), null);
        // lab.json still says who makes share links, and turns lab tagging on for everyone who uploads.
        assert.equal((await off.call('vic', 'whoami')).json.canShare, true);
        const on = at({ 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
        assert.deepEqual(ids(await on.rows('vic', 'deployments.csv')), [ONE, TWO, OWN_SITE, PLAIN]);
        assert.equal((await on.call('ben', 'lab')).json.tagging, true);
        assert.equal((await on.ask('pat', 'GetObject', 'media.csv')).reason, NOT_YOURS);
      });
    }
  }

  test('one that could not be read is read again by the next request', async () => {
    const { ask, write } = setup({ 'sparcd-next-settings/access/sites.csv': () => new Response('', { status: 503 }) });
    assert.equal((await ask('ben', 'GetObject', 'media.csv')).reason, NOT_YOURS);
    write('sparcd-next-settings/access/sites.csv', SITES);
    assert.equal((await ask('ben', 'GetObject', 'media.csv')).allow, true);
  });
});

describe('whose uploads someone sees, when storage fails for a moment', () => {
  const codes = async (call, who) => {
    const { status, json } = await call(who, 'lab');
    return status === 200 ? json.people.map((p) => p.code) : status;
  };
  /** Fails `n` times, then gives `text`. */
  const flaky = (n, text, fail) => () => (n-- > 0 ? fail() : Promise.resolve(new Response(text, { headers: { etag: '"1"' } })));
  const FAILURES = { 'a 429': async () => new Response('', { status: 429 }), 'a dropped connection': () => Promise.reject(new TypeError('fetch failed')) };
  const READS = {
    'an owner’s deployments.csv': ['sparcd-next-cal/deployments.csv', DEPLOYMENTS.split('\n').slice(0, 2).join('\n')],
    'the site list': ['sparcd-next-settings/access/sites.csv', SITES],
    'lab.json': ['sparcd-next-settings/lab.json', '{}'],
  };
  for (const [what, [path, text]] of Object.entries(READS)) {
    for (const [how, fail] of Object.entries(FAILURES)) {
      test(`${how} on ${what} leaves nobody out`, async () => {
        assert.deepEqual(await codes(setup({ [path]: flaky(1, text, fail) }).call, 'pat'), ['ana', 'cal']);
      });
      test(`${how} on ${what} every time is a 503, not a shorter list`, async () => {
        const { call, write } = setup({ [path]: flaky(Infinity, text, fail) });
        assert.equal(await codes(call, 'pat'), 503);
        write(path, text);
        assert.deepEqual(await codes(call, 'pat'), ['ana', 'cal']);
      });
    }
  }

  test('a site list that reads again only in time for the people never answers that a Tagger may not tag', async () => {
    for (let failed = 1; failed <= 8; failed += 1) {
      const { call } = setup({ [READS['the site list'][0]]: flaky(failed, SITES, FAILURES['a 429']) });
      const { status, json } = await call('ben', 'lab');
      assert.ok(status === 503 || json.tagging, `${failed} failed reads: ${status}`);
    }
  });

  test('an admin, who needs none of those reads, still gets everyone', async () => {
    const down = Object.fromEntries(Object.values(READS).map(([path, text]) => [path, flaky(Infinity, text, FAILURES['a 429'])]));
    assert.equal((await setup(down).call('eve', 'lab')).json.people.length, Object.keys(PEOPLE).length - 1);
  });
});

describe('filtered answers', () => {
  test('carry an ETag of the bytes sent, by GET and HEAD alike, that an edit out of view leaves alone', async () => {
    const tagsKey = `tags/${TWO}/vic.csv`;
    const { ask, read, write, lab } = setup({ [`sparcd-next-ana/${tagsKey}`]: `${OBS_HEADER}v1,${TWO},${hex(2)},animal\n` });
    const tag = async (who, key, person) => (await read(who, key, { person })).etag;
    // What changes for others only, then what Ben sees change.
    const edits = {
      'deployments.csv': [DEPLOYMENTS.replace('31.51234', '31.61234'), DEPLOYMENTS.replace('31.21234', '31.41234')],
      'media.csv': [MEDIA + media(7, ONE) + media(8, TWO, 'false'), MEDIA + media(7, TWO)],
      'observations.csv': [`${OBSERVATIONS}o9,${ONE},${hex(1)},animal\n`, `${OBSERVATIONS}o9,${TWO},${hex(2)},animal\n`],
      [tagsKey]: [`${OBS_HEADER}v1,${TWO},${hex(2)},animal\nv2,${TWO},${hex(3)},animal\n`, `${OBS_HEADER}v1,${TWO},${hex(2)},blank\n`],
    };
    for (const [key, [unseen, seen]] of Object.entries(edits)) {
      const first = await tag('ben', key);
      assert.match(first, /^"[0-9a-f]{32}"$/);
      assert.equal(await tag('ben', key), first);
      if (key !== 'deployments.csv') assert.equal((await lab.answer(await ask('ben', 'HeadObject', key), 'sparcd-next-ana', '')).etag, first, key);
      if (key !== tagsKey) {
        assert.notEqual(await tag('pat', key), first);
        assert.notEqual(await tag('ben', key, { ...PEOPLE.ben, areas: ['Area 1', 'Area 2'] }), first);
      }
      write(`sparcd-next-ana/${key}`, unseen);
      lab.forget('sparcd-next-ana', key);
      assert.equal(await tag('ben', key), first, key);
      write(`sparcd-next-ana/${key}`, seen);
      lab.forget('sparcd-next-ana', key);
      assert.notEqual(await tag('ben', key), first, key);
    }
  });

  test('are built from the reads that allowed them, whatever is written in between', async () => {
    const tagsKey = `tags/${TWO}/vic.csv`;
    const { ask, rows, write, lab } = setup({ [`sparcd-next-ana/${tagsKey}`]: `${OBS_HEADER}v1,${TWO},${hex(2)},animal\nv7,${TWO},${hex(7)},animal\n` });
    const deployments = await ask('ben', 'GetObject', 'deployments.csv');
    const tags = await ask('ben', 'GetObject', tagsKey);
    // Ana moves TWO to Area 1, and photo 7 joins it.
    write('sparcd-next-ana/deployments.csv', DEPLOYMENTS.replace(`${TWO},south-mesa,South Mesa`, `${TWO},north-wash,North Wash`));
    lab.forget('sparcd-next-ana', 'deployments.csv');
    write('sparcd-next-ana/media.csv', MEDIA + media(7, TWO));
    lab.forget('sparcd-next-ana', 'media.csv');
    const served = csvRows((await lab.answer(deployments, 'sparcd-next-ana', '')).body).slice(1);
    assert.deepEqual(served.map(([id, locationID]) => [id, locationID]), [[TWO, 'south-mesa'], [OWN_SITE, 'ana-creek-bend']]);
    assert.equal((await lab.answer(tags, 'sparcd-next-ana', '')).body, `${OBS_HEADER}v1,${TWO},${hex(2)},animal\n`);
    // The next request is judged on what is stored now.
    assert.deepEqual(ids(await rows('ben', 'deployments.csv')), [OWN_SITE]);
  });

  test('a tags write that reads media.csv again refuses a newer copy that gives a photo two public rows', async () => {
    const THREE = 'south-mesa_2026-11-05';
    const objects = { 'sparcd-next-ana/deployments.csv': `${DEPLOYMENTS}${THREE},south-mesa,South Mesa,31.2,-110.2,,\n` };
    for (const [newer, allowed] of [[MEDIA + media(9, THREE) + media(2, ONE), false], [MEDIA + media(9, THREE), true]]) {
      const { put, write, clock } = setup(objects);
      assert.match((await put('ben', `tags/${THREE}/ben.csv`)).reason, /no photo of that upload is offered/);
      // Written past the gate, so only the one more look finds photo 9.
      clock.t += 3000;
      write('sparcd-next-ana/media.csv', newer);
      assert.equal((await put('ben', `tags/${THREE}/ben.csv`)).allow, allowed);
    }
  });

  test('a stored file the gate saw written is read again at once', async () => {
    const { rows, write, lab } = setup();
    assert.equal((await rows('ben', 'observations.csv')).length, 2);
    write('sparcd-next-ana/observations.csv', `${OBSERVATIONS}o5,${TWO},${hex(2)},animal\n`);
    assert.equal((await rows('ben', 'observations.csv')).length, 2);
    lab.forget('sparcd-next-ana', 'observations.csv');
    assert.equal((await rows('ben', 'observations.csv')).length, 3);
  });

  test('a file that does not parse is unusable, a missing one is not there', async () => {
    const { read, write, lab } = setup();
    write('sparcd-next-ana/media.csv', `${MEDIA}"x`);
    assert.equal(await read('ben', 'media.csv'), null);
    lab.forget('sparcd-next-ana', 'media.csv');
    write('sparcd-next-ana/observations.csv', 'no,deployment\n');
    assert.equal(await read('ben', 'observations.csv'), null);
  });

  test('an observations.csv without a mediaID column is unusable', async () => {
    const { read } = setup({ 'sparcd-next-ana/observations.csv': `observationID,deploymentID\no2,${TWO}\n` });
    assert.equal(await read('ben', 'observations.csv'), null);
  });

  test('a row of another width, or a quote inside a field, makes a table or tags file unusable', async () => {
    // A last row of one field, and a quote inside the field of an upload in view.
    for (const [name, broken] of [['short', (text) => `${text}x\n`], ['quoted', (text) => text.replace(TWO, `${TWO}"x"`)]]) {
      const { ask } = setup({ 'sparcd-next-ana/deployments.csv': broken(DEPLOYMENTS) });
      assert.equal((await ask('ben', 'GetObject', 'media.csv')).reason, 'deployments.csv in that bucket is unusable', name);
      const { read, allowed } = setup({
        'sparcd-next-ana/media.csv': broken(MEDIA), 'sparcd-next-ana/observations.csv': broken(OBSERVATIONS),
        [`sparcd-next-ana/tags/${TWO}/vic.csv`]: broken(`${OBS_HEADER}o2,${TWO},${hex(2)},animal\n`),
      });
      for (const key of ['media.csv', 'observations.csv', `tags/${TWO}/vic.csv`]) assert.equal(await read('ben', key), null, `${name} ${key}`);
      assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false, name);
    }
  });
});

describe("other people's tags files", () => {
  const KEY = `tags/${TWO}/vic.csv`;
  const KEPT = `v1,${TWO},${hex(2)},animal\n`;
  const VIC = OBS_HEADER + KEPT
    + `v2,${TWO},${hex(3)},animal\n` // a private photo
    + `v3,${ONE},${hex(1)},animal\n` // another upload's row
    + `v4,${TWO},${hex(4)},animal\n` // a public photo of another upload
    + `v5,${TWO},${hex(9)},animal\n` // no photo at all
    + `v6,${TWO},nope,animal\n`;

  test('carry only their rows on that upload’s public photos, by GET and HEAD alike', async () => {
    const { ask, read } = setup({ [`sparcd-next-ana/${KEY}`]: VIC });
    for (const op of ['GetObject', 'HeadObject']) assert.equal((await ask('ben', op, KEY)).rebuilt, KEY, op);
    assert.equal((await read('ben', KEY)).body, OBS_HEADER + KEPT);
    const on = setup({ [`sparcd-next-ana/${KEY}`]: VIC, 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
    assert.equal((await on.read('cal', KEY)).body, OBS_HEADER + KEPT);
  });

  test('one’s own comes as stored, as its ETag guards the next save, and an admin reads any as stored', async () => {
    const { ask } = setup({ [`sparcd-next-ana/tags/${TWO}/ben.csv`]: VIC, [`sparcd-next-ana/${KEY}`]: VIC });
    for (const op of ['GetObject', 'HeadObject']) {
      assert.deepEqual(await ask('ben', op, `tags/${TWO}/ben.csv`), { allow: true }, op);
      assert.deepEqual(await ask('eve', op, KEY), { allow: true }, op);
    }
  });

  test('one over 20 MiB, that does not parse, or without deploymentID or mediaID is refused, and so is any while media.csv is', async () => {
    for (const text of [`${VIC}"x`, 'observationID,mediaID\n', 'observationID,deploymentID\n', '', Buffer.from([0xff]),
      VIC.padEnd(TAGS_MAX_BYTES + 1, '\n')]) {
      assert.equal(await setup({ [`sparcd-next-ana/${KEY}`]: text }).read('ben', KEY), null, String(text).slice(0, 40));
    }
    assert.equal(await setup({ [`sparcd-next-ana/${KEY}`]: VIC, 'sparcd-next-ana/media.csv': `${MEDIA}"x` }).read('ben', KEY), null);
    assert.equal(await setup().read('ben', `tags/${TWO}/zed.csv`), undefined);
  });
});

describe('ambiguous owner data', () => {
  // ONE again, in Area 2 this time: ben would get Area 1's row of it as well.
  const TWICE = `${DEPLOYMENTS}${ONE},south-mesa,South Mesa,31.2,-110.2,,area:Area 2\n`;
  // Photo 2, in Area 2, in a second public row in Area 1's upload.
  const TWO_ROWS = MEDIA + media(2, ONE);

  test('a deploymentID in two rows closes that bucket to area callers, and only to them', async () => {
    const { ask, put, call } = setup({ 'sparcd-next-ana/deployments.csv': TWICE });
    for (const key of ['deployments.csv', 'media.csv', 'observations.csv', `tags/${TWO}/vic.csv`, `Media/${hex(2)}/thumb.jpg`]) {
      assert.equal((await ask('ben', 'GetObject', key)).reason, 'deployments.csv in that bucket is unusable', key);
    }
    assert.equal((await ask('ben', 'ListObjectsV2', '', { query: 'list-type=2&prefix=tags/' })).allow, false);
    assert.equal((await put('ben', `tags/${TWO}/ben.csv`)).allow, false);
    assert.deepEqual((await call('ben', 'lab')).json.people, []);
    assert.deepEqual(await ask('eve', 'GetObject', 'deployments.csv'), { allow: true });
    const on = setup({ 'sparcd-next-ana/deployments.csv': TWICE, 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
    assert.equal((await on.rows('cal', 'deployments.csv')).length, 5);
  });

  test('a photo in two public rows closes that bucket to area callers, and only to them', async () => {
    const { ask, lab } = setup({ 'sparcd-next-ana/media.csv': TWO_ROWS });
    for (const key of ['deployments.csv', 'media.csv', 'observations.csv', `Media/${hex(2)}/thumb.jpg`, `Media/${hex(4)}/thumb.jpg`]) {
      assert.equal((await ask('ben', 'GetObject', key)).reason, 'media.csv in that bucket is unusable', key);
    }
    assert.equal((await ask('pat', 'GetObject', `Media/${hex(1)}/thumb.jpg`)).allow, false);
    // The filtered media.csv refuses itself as well, whatever the photo copy says.
    assert.equal(await lab.answer({ rebuilt: 'media.csv', uploads: new Set([ONE]) }, 'sparcd-next-ana', ''), null);
    const on = setup({ 'sparcd-next-ana/media.csv': TWO_ROWS, 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
    assert.equal(await on.allowed('cal', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
  });

  test('a photo with a public row and a private one is only private', async () => {
    const { allowed } = setup({ 'sparcd-next-ana/media.csv': MEDIA + media(2, TWO, 'false') });
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(4)}/thumb.jpg`), true);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
  });
});

describe('the endpoints', () => {
  test('whoami says what the login may do', async () => {
    const { call } = setup();
    assert.deepEqual((await call('pat', 'whoami')).json, {
      name: 'Pat', code: 'pat', bucket: 'sparcd-next-pat', settingsBucket: 'sparcd-next-settings', admin: false,
      canUpload: false, areas: ['Area 1'], sites: [], areaAccess: 'view', dataFrom: null, dataTo: null, canShare: false, gzipLists: true,
    });
    const vic = (await call('vic', 'whoami')).json;
    assert.deepEqual([vic.canUpload, vic.areas, vic.sites, vic.areaAccess, vic.canShare], [true, [], [], 'view', true]);
  });

  test('/-/lab lists whose uploads each may read, and whether they tag', async () => {
    const { call } = setup();
    const lab = async (who) => {
      const { tagging, people } = (await call(who, 'lab')).json;
      return [tagging, people.map((p) => p.code)];
    };
    assert.deepEqual(await lab('ben'), [true, ['ana']]);
    assert.deepEqual(await lab('pat'), [false, ['ana', 'cal']]);
    assert.deepEqual(await lab('vic'), [false, []]);
    assert.deepEqual(await lab('eve'), [true, ['ana', 'ben', 'cal', 'fay', 'pat', 'vic']]);
    const on = setup({ 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
    const everyone = (await on.call('vic', 'lab')).json;
    assert.deepEqual([everyone.tagging, everyone.people.map((p) => p.code)], [true, ['ana', 'ben', 'cal', 'eve', 'pat']]);
    const partner = (await on.call('pat', 'lab')).json;
    assert.deepEqual([partner.tagging, partner.people.map((p) => p.code)], [false, ['ana', 'cal']]);
  });

  test('an admin sets access on add and edit, with areas from the lab’s list only', async () => {
    const { call, store } = setup();
    assert.equal((await call('eve', 'add', { body: { code: 'pia', name: 'Pia', canUpload: false, areas: ['Area 1'], areaAccess: 'view' } })).status, 200);
    const stored = JSON.parse(store.get('sparcd-next-settings/access/people/pia.json').text);
    assert.deepEqual([stored.canUpload, stored.areas, stored.areaAccess], [false, ['Area 1'], 'view']);
    const edited = await call('eve', 'edit', { target: 'pia', body: { areas: ['Area 2', ' Area 1 '], areaAccess: 'tag', canUpload: true } });
    assert.deepEqual([edited.status, edited.json.areas, edited.json.areaAccess, edited.json.canUpload], [200, ['Area 2', 'Area 1'], 'tag', true]);
    assert.equal((await call('eve', 'add', { body: { code: 'quin', name: 'Quin' } })).status, 200);
    const listed = (await call('eve', 'list')).json;
    assert.deepEqual(listed.find((p) => p.code === 'quin'), {
      ...listed.find((p) => p.code === 'quin'), canUpload: true, areas: [], sites: [], areaAccess: 'view', dataFrom: null, dataTo: null,
    });
    assert.deepEqual(Object.keys(listed[0]), ['code', 'name', 'status', 'admin', 'canUpload', 'areas', 'sites', 'areaAccess', 'dataFrom', 'dataTo', 'createdAt', 'updatedAt']);
    for (const [body, why] of [
      [{ areas: ['Area 9'] }, /"Area 9" is not an area/],
      [{ areas: 'Area 1' }, /areas is a list/],
      [{ areas: [''] }, /areas is a list/],
      [{ areas: [1] }, /areas is a list/],
      [{ areaAccess: 'edit' }, /areaAccess is view or tag/],
      [{ canUpload: 'no' }, /canUpload is true or false/],
      [{ admin: true }, /unknown field: admin/],
    ]) {
      const got = await call('eve', 'edit', { target: 'pia', body });
      assert.equal(got.status, 400, JSON.stringify(body));
      assert.match(got.json.error, why);
    }
    assert.equal((await call('eve', 'add', { body: { code: 'rex', name: 'Rex', areas: ['Nowhere'] } })).status, 400);
    assert.equal(store.has('sparcd-next-settings/access/people/rex.json'), false);
  });

  test("an admin's older page doesn't give back a site another admin took away", async () => {
    const { call } = setup();
    await call('eve', 'add', { body: { code: 'pia', name: 'Pia', sites: ['north-wash', 'south-mesa'] } });
    const pia = async () => (await call('eve', 'list')).json.find((p) => p.code === 'pia');
    // Made a moment ago, so the next change has another time.
    const wait = () => new Promise((resolve) => { setTimeout(resolve, 5); });
    const { areas, sites, updatedAt } = await pia();
    const older = { areaAccess: 'tag', areas, sites, updatedAt };
    await wait();
    const taken = await call('eve', 'edit', { target: 'pia', body: { sites: ['south-mesa'], updatedAt } });
    assert.deepEqual([taken.status, taken.json.sites], [200, ['south-mesa']]);
    const late = await call('eve', 'edit', { target: 'pia', body: older });
    assert.deepEqual([late.status, late.json.error], [412, 'pia was changed by someone else since you opened this page']);
    assert.deepEqual([(await pia()).sites, (await pia()).areaAccess], [['south-mesa'], 'view']);
    // From the page as it is now it goes through, and an Admin tab from before this sends no updatedAt.
    assert.equal((await call('eve', 'edit', { target: 'pia', body: { ...older, sites: ['south-mesa'], updatedAt: taken.json.updatedAt } })).status, 200);
    assert.equal((await call('eve', 'edit', { target: 'pia', body: { name: 'Pia P' } })).json.name, 'Pia P');
  });

  test('canUpload false has no effect on an admin, and the endpoints set it on none', async () => {
    const ada = { code: 'ada', name: 'Ada', status: 'active', admin: true, canUpload: false };
    const { call } = setup({ 'sparcd-next-settings/access/people/ada.json': JSON.stringify(ada) });
    assert.equal((await call('ada', 'whoami', { person: ada })).json.canUpload, true);
    assert.equal((await call('eve', 'list')).json.find((p) => p.code === 'ada').canUpload, true);
    const self = await call('ada', 'edit', { target: 'ada', body: { canUpload: false }, person: ada });
    assert.deepEqual([self.status, self.json.error], [400, 'an admin always uploads']);
    assert.equal((await call('eve', 'edit', { target: 'ada', body: { canUpload: false } })).status, 403);
    assert.equal((await call('ada', 'edit', { target: 'ada', body: { canUpload: true }, person: ada })).status, 200);
  });
});

describe('sites given one by one', () => {
  const sia = { code: 'sia', name: 'Sia', status: 'active', areaAccess: 'tag', sites: ['plain-flat'] };

  test('give the uploads at those sites, a site with no area too', async () => {
    const { rows, allowed } = setup();
    assert.deepEqual(ids(await rows('sia', 'deployments.csv', { person: sia })), [PLAIN]);
    assert.deepEqual(ids(await rows('sia', 'media.csv', { person: sia })), [PLAIN]);
    assert.equal(await allowed('sia', 'GetObject', `Media/${hex(5)}/thumb.jpg`, { person: sia }), true);
    assert.equal(await allowed('sia', 'GetObject', `Media/${hex(1)}/thumb.jpg`, { person: sia }), false);
  });

  test('add to the areas given, and a site is matched as an upload’s area is: trimmed, then exact', async () => {
    const padded = DEPLOYMENTS.replace(`${ONE},north-wash,`, `${ONE}, north-wash ,`);
    const { rows } = setup({ 'sparcd-next-ana/deployments.csv': padded });
    const mixed = { ...sia, areas: ['Area 2'], sites: ['north-wash'] };
    assert.deepEqual(ids(await rows('sia', 'deployments.csv', { person: mixed })), [ONE, TWO, OWN_SITE]);
    const cased = { ...sia, sites: ['North-Wash'] };
    assert.equal((await setup().ask('sia', 'GetObject', 'deployments.csv', { person: cased })).reason, NOT_YOURS);
  });

  test('a whole area given covers a site added to it later; sites given one by one do not', async () => {
    const LATER = 'west-tank_2026-11-06';
    const { rows, write, lab } = setup({
      'sparcd-next-ana/deployments.csv': `${DEPLOYMENTS}${LATER},west-tank,West Tank,31.4,-110.4,,\n`,
      'sparcd-next-ana/media.csv': MEDIA + media(9, LATER),
    });
    const area = { ...sia, sites: [], areas: ['Area 2'] };
    const oneByOne = { ...sia, sites: ['south-mesa'] };
    assert.deepEqual(ids(await rows('sia', 'deployments.csv', { person: area })), [TWO, OWN_SITE]);
    write('sparcd-next-settings/access/sites.csv', `${SITES}west-tank,West Tank,31.4,-110.4,area:Area 2\n`);
    lab.forgetLab();
    assert.deepEqual(ids(await rows('sia', 'deployments.csv', { person: area })), [TWO, OWN_SITE, LATER]);
    assert.deepEqual(ids(await rows('sia', 'deployments.csv', { person: oneByOne })), [TWO]);
  });

  test('a partner reads the sites given as well as those in their areas', async () => {
    const PUBLISHED = 'locationID,locationName,latitude,longitude,deploymentGroups\n'
      + 'north-wash,North Wash,31.5,-110.5,area:Area 1\nsouth-mesa,South Mesa,31.2,-110.2,area:Area 2\nplain-flat,Plain Flat,31.3,-110.3,\n';
    const { read } = setup({ 'sparcd-next-settings/sites.csv': PUBLISHED });
    const person = { ...PEOPLE.pat, sites: ['plain-flat'] };
    const got = await read('pat', 'sites.csv', { bucket: 'sparcd-next-settings', person });
    assert.deepEqual(csvRows(got.body).slice(1).map(([id]) => id), ['north-wash', 'plain-flat']);
  });

  test('shut with the site list, as areas are', async () => {
    const { ask, call } = setup({ 'sparcd-next-settings/access/sites.csv': `${SITES}"x` });
    assert.equal((await ask('sia', 'GetObject', 'deployments.csv', { person: sia })).reason, NOT_YOURS);
    assert.deepEqual((await call('sia', 'lab', { person: sia })).json, { tagging: false, people: [] });
  });
});

describe('a Tagger', () => {
  const tia = { code: 'tia', name: 'Tia', status: 'active', canUpload: false, areaAccess: 'tag', sites: ['south-mesa'] };
  const LIVE = 'a'.repeat(26);
  const objects = { 'sparcd-next-ana/shares.json': JSON.stringify({ shares: [{ id: LIVE, expiresAt: '2099-01-01T00:00:00Z' }] }) };

  test('writes its own tags file on an upload it was given, and nothing else', async () => {
    const { put } = setup(objects);
    const as = (key, extra = {}) => put('tia', key, { person: tia, ...extra });
    assert.equal((await as(`tags/${TWO}/tia.csv`)).allow, true);
    assert.match((await as(`tags/${ONE}/tia.csv`)).reason, /not one you were given/);
    assert.match((await as(`tags/${TWO}/vic.csv`)).reason, /only your own tags/);
    for (const [key, bucket] of [['media.csv', 'sparcd-next-tia'], [`Media/${hex(9)}/IMG_9.JPG`, 'sparcd-next-tia'],
      [`tags/${TWO}/tia.csv`, 'sparcd-next-tia'], ['shares.json', 'sparcd-next-tia'], ['keys.json', 'sparcd-next-tia'],
      [`shared/${LIVE}/tags/tia.csv`, 'sparcd-next-ana'], ['media.csv', 'sparcd-next-ana'], [`Media/${hex(9)}/IMG_9.JPG`, 'sparcd-next-ana'],
      [`tags/${TWO}/tia.csv`, 'sparcd-next-settings'], ['lab.json', 'sparcd-next-settings']]) {
      assert.equal((await as(key, { bucket })).allow, false, `${bucket}/${key}`);
    }
  });

  test('is never widened by lab tagging, and says it tags', async () => {
    for (const file of ['{}', '{"labTagging":true}']) {
      const { rows, put, call } = setup({ 'sparcd-next-settings/lab.json': file });
      assert.deepEqual(ids(await rows('tia', 'deployments.csv', { person: tia })), [TWO], file);
      assert.match((await put('tia', `tags/${ONE}/tia.csv`, { person: tia })).reason, /not one you were given/, file);
      assert.deepEqual((await call('tia', 'lab', { person: tia })).json, { tagging: true, people: [{ code: 'ana', name: 'Ana', bucket: 'sparcd-next-ana' }] }, file);
      const who = (await call('tia', 'whoami', { person: tia })).json;
      assert.deepEqual([who.canUpload, who.areaAccess, who.sites, who.canShare], [false, 'tag', ['south-mesa'], false], file);
    }
  });

  test('saves its own tagger-keys.json, JSON of at most 64 KiB written with If-Match or If-None-Match, and reads it back', async () => {
    const { ask } = setup();
    const keys = (extra = {}, text = '{"numbers":[],"letters":{}}') => ask('tia', 'PutObject', 'tagger-keys.json', {
      bucket: 'sparcd-next-tia', person: tia, bytes: Buffer.byteLength(text), body: [Buffer.from(text)],
      contentType: 'application/json', forwards: ['content-type', 'if-none-match'], ifNoneMatch: '*', ...extra,
    });
    assert.equal((await keys()).allow, true);
    assert.equal((await keys({ ifNoneMatch: null, ifMatch: '"abc"', forwards: ['content-type', 'if-match'] })).allow, true);
    for (const [extra, text, why] of [
      [{ ifNoneMatch: null }, undefined, /If-Match/],
      [{ ifMatch: '"abc"' }, undefined, /If-Match/],
      [{ contentType: 'text/csv; charset=utf-8' }, undefined, /application\/json/],
      [{ query: 'x-id=PutObject' }, undefined, /no query/],
      [{ forwards: ['content-type', 'if-none-match', 'x-amz-meta-a'] }, undefined, /x-amz-meta-a/],
      [{}, '{"numbers":', /is JSON/],
      [{}, JSON.stringify({ numbers: ['x'.repeat(64 * 1024)] }), /64 KiB/],
      [{ bucket: 'sparcd-next-ana' }, undefined, /only tags/],
      [{ person: { ...tia, areaAccess: 'view' } }, undefined, /for viewing data/],
    ]) assert.match((await keys(extra, text)).reason, why, JSON.stringify(extra));
    for (const op of ['GetObject', 'HeadObject']) {
      assert.equal((await ask('tia', op, 'tagger-keys.json', { bucket: 'sparcd-next-tia', person: tia })).allow, true, op);
    }
  });

  test('with nothing given sees and tags nothing', async () => {
    const none = { ...tia, sites: [] };
    const { ask, call } = setup({ 'sparcd-next-settings/lab.json': '{"labTagging":true}' });
    assert.equal((await ask('tia', 'GetObject', 'deployments.csv', { person: none })).reason, NOT_YOURS);
    assert.deepEqual((await call('tia', 'lab', { person: none })).json, { tagging: false, people: [] });
  });

  test('a partner given the same site still only reads', async () => {
    const { put, rows } = setup();
    const partner = { ...tia, areaAccess: 'view' };
    assert.deepEqual(ids(await rows('tia', 'deployments.csv', { person: partner })), [TWO]);
    assert.match((await put('tia', `tags/${TWO}/tia.csv`, { person: partner })).reason, /for viewing data/);
  });
});

describe('a grant’s dates', () => {
  const LATER = 'south-mesa_2026-12-01';
  const EDGE = 'south-mesa_2026-11-09';
  const BACKWARDS = 'south-mesa_2026-11-06';
  const COLUMNS = 'deploymentID,locationID,locationName,latitude,longitude,coordinateUncertainty,deploymentStart,deploymentEnd,deploymentGroups\n';
  const row = (id, site, start, end, groups = '') => `${id},${site},S,31.2,-110.2,,${start}T10:00:00-07:00,${end}T18:00:00-07:00,${groups}\n`;
  const DATED = COLUMNS + row(ONE, 'north-wash', '2026-11-01', '2026-11-10') + row(TWO, 'south-mesa', '2026-11-02', '2026-11-20')
    + row(OWN_SITE, 'ana-creek-bend', '2026-11-03', '2026-11-05', 'area:Area 2') + row(EDGE, 'south-mesa', '2026-11-09', '2026-11-12')
    + row(LATER, 'south-mesa', '2026-12-01', '2026-12-05') + `${TWO.replace('2026-11-02', '2026-11-30')},south-mesa,S,31.2,-110.2,,,,\n`
    + row(BACKWARDS, 'south-mesa', '2026-11-08', '2026-11-07');
  const at = (id, dep, time, open = 'true') => `${hex(id)},${dep},${time},Media/${hex(id)}/IMG_${id}.JPG,${open}\n`;
  const PHOTOS = MEDIA_HEADER + at(1, ONE, '2026-11-01T10:00:00-07:00') + at(2, TWO, '2026-11-02T23:59:00-07:00')
    + at(3, TWO, '2026-11-03T10:00:00-07:00', 'false') + at(4, OWN_SITE, '2026-11-04T10:00:00-07:00')
    + at(7, TWO, '2026-11-15T10:00:00-07:00') + at(8, TWO, 'sometime') + at(9, LATER, '2026-12-02T10:00:00-07:00')
    + at(10, EDGE, '2026-11-11T10:00:00-07:00') + at(11, TWO, '2026-11-10T00:00:00+00:00')
    // Not written as FORMAT.md's times are, or on no real day.
    + at(12, TWO, '2026-11-05T10:00:00Z') + at(13, TWO, '2026-11-31T10:00:00-07:00') + at(14, TWO, '2026-11-05T10:00:00.5-07:00')
    + at(15, TWO, '2026-11-05T24:00:00-07:00') + at(16, BACKWARDS, '2026-11-08T10:00:00-07:00');
  const OBS = 'observationID,deploymentID,mediaID,eventStart,observationType\n'
    + `o2,${TWO},${hex(2)},2026-11-02T23:59:00-07:00,animal\no3,${TWO},${hex(3)},2026-11-03T10:00:00-07:00,human\n`
    + `o4,${OWN_SITE},${hex(4)},2026-11-04T10:00:00-07:00,blank\no7,${TWO},${hex(7)},2026-11-15T10:00:00-07:00,animal\n`
    + `e1,${TWO},,2026-11-05T10:00:00-07:00,animal\ne2,${TWO},,2026-11-15T10:00:00-07:00,animal\ne3,${TWO},,,animal\n`
    + `o9,${LATER},${hex(9)},2026-12-02T10:00:00-07:00,animal\nox,${TWO},nope,2026-11-05T10:00:00-07:00,animal\n`;
  const TAGS = `${OBS_HEADER}v2,${TWO},${hex(2)},animal\nv7,${TWO},${hex(7)},animal\nv11,${TWO},${hex(11)},animal\n`;
  const dee = { code: 'dee', name: 'Dee', status: 'active', areas: ['Area 2'], areaAccess: 'tag', dataFrom: '2026-11-02', dataTo: '2026-11-10' };
  const dated = (more = {}) => setup({
    'sparcd-next-ana/deployments.csv': DATED, 'sparcd-next-ana/media.csv': PHOTOS, 'sparcd-next-ana/observations.csv': OBS,
    [`sparcd-next-ana/tags/${TWO}/vic.csv`]: TAGS, [`sparcd-next-ana/tags/${LATER}/vic.csv`]: OBS_HEADER, ...more,
  });
  const opts = { person: dee };

  test('keep the uploads whose days overlap them, and of those the photos taken in them', async () => {
    const { rows } = dated();
    // One that ends before it starts overlaps no days.
    assert.deepEqual(ids(await rows('dee', 'deployments.csv', opts)), [TWO, OWN_SITE, EDGE]);
    // As written: 23:59 on the 2nd is the 2nd, and midnight UTC on the 10th is the 10th, whatever the zone. A time
    // written another way, or on a day that doesn't exist, has no day.
    assert.deepEqual((await rows('dee', 'media.csv', opts)).map((r) => r.mediaID), [hex(2), hex(4), hex(11)]);
  });

  test('keep observations on those photos, and those on none by their start', async () => {
    const { rows } = dated();
    assert.deepEqual((await rows('dee', 'observations.csv', opts)).map((r) => r.observationID), ['o2', 'o4', 'e1']);
  });

  test('keep others’ tags rows, listings and photos to those photos', async () => {
    const { read, allowed } = dated();
    assert.equal((await read('dee', `tags/${TWO}/vic.csv`, opts)).body, `${OBS_HEADER}v2,${TWO},${hex(2)},animal\nv11,${TWO},${hex(11)},animal\n`);
    const listing = (await read('dee', '', { ...opts, query: 'list-type=2&prefix=tags/' })).body;
    assert.match(listing, new RegExp(`tags/${TWO}/vic.csv`));
    assert.doesNotMatch(listing, new RegExp(LATER));
    for (const [id, ok] of [[2, true], [4, true], [11, true], [1, false], [3, false], [7, false], [8, false], [9, false], [10, false],
      [12, false], [13, false], [14, false], [15, false], [16, false]]) {
      assert.equal(await allowed('dee', 'GetObject', `Media/${hex(id)}/view.jpg`, opts), ok, String(id));
    }
  });

  test('let a tagger tag only an upload with a photo taken in them', async () => {
    const { put } = dated();
    assert.equal((await put('dee', `tags/${TWO}/dee.csv`, opts)).allow, true);
    assert.match((await put('dee', `tags/${EDGE}/dee.csv`, opts)).reason, /no photo of that upload is offered/);
    assert.match((await put('dee', `tags/${LATER}/dee.csv`, opts)).reason, /not one you were given/);
  });

  test('let a save add, change or take away rows only on those photos', async () => {
    const mine = `${OBS_HEADER}d2,${TWO},${hex(2)},animal\nd7,${TWO},${hex(7)},animal\n`;
    const { put } = dated({ [`sparcd-next-ana/tags/${TWO}/dee.csv`]: mine });
    const save = (text) => put('dee', `tags/${TWO}/dee.csv`, { ...opts, text, ifNoneMatch: null, ifMatch: '"1"', forwards: ['content-type', 'if-match'] });
    // A row out of their days, kept as it was, stays.
    assert.equal((await save(`${OBS_HEADER}d2,${TWO},${hex(2)},blank\nd7,${TWO},${hex(7)},animal\n`)).allow, true);
    for (const text of [`${OBS_HEADER}d2,${TWO},${hex(2)},animal\nd7,${TWO},${hex(7)},blank\n`, `${OBS_HEADER}d2,${TWO},${hex(2)},animal\n`,
      `${mine}d3,${TWO},${hex(3)},animal\n`, `${mine}d9,${LATER},${hex(9)},animal\n`, `${mine}d1,${TWO},${hex(1)},animal\n`,
      `${mine}d8,${TWO},${hex(8)},animal\n`, `${mine}dx,${ONE},${hex(2)},animal\n`]) {
      assert.match((await save(text)).reason, /a photo you may not tag/, text);
    }
  });

  test('may be open at either end', async () => {
    const { rows } = dated();
    const since = { person: { ...dee, dataTo: null } };
    assert.deepEqual((await rows('dee', 'media.csv', since)).map((r) => r.mediaID), [hex(2), hex(4), hex(7), hex(9), hex(10), hex(11)]);
    const until = { person: { ...dee, dataFrom: undefined, dataTo: '2026-11-04' } };
    assert.deepEqual((await rows('dee', 'media.csv', until)).map((r) => r.mediaID), [hex(2), hex(4)]);
    // Without dates a photo with no readable time is offered, as before.
    assert.deepEqual((await rows('dee', 'media.csv', { person: { ...dee, dataFrom: null, dataTo: null } })).length, 12);
  });

  test('leave out the people with nothing in them', async () => {
    const { call } = dated();
    assert.deepEqual((await call('dee', 'lab', opts)).json.people.map((p) => p.code), ['ana']);
    const none = { ...dee, dataFrom: '2027-01-01', dataTo: null };
    assert.deepEqual((await call('dee', 'lab', { person: none })).json, { tagging: true, people: [] });
  });

  test('carry an ETag that is a hash of the bytes sent', async () => {
    const { read, write, lab } = dated();
    for (const key of ['deployments.csv', 'media.csv', 'observations.csv', `tags/${TWO}/vic.csv`]) {
      const got = await read('dee', key, opts);
      assert.equal(got.etag, `"${createHash('sha256').update(`${key}\n`).update(got.body).digest('hex').slice(0, 32)}"`, key);
    }
    // A photo out of their days changes; what they get doesn't.
    const before = (await read('dee', 'media.csv', opts)).etag;
    write('sparcd-next-ana/media.csv', PHOTOS.replace(`${hex(7)}/IMG_7.JPG`, `${hex(7)}/IMG_70.JPG`));
    lab.forget('sparcd-next-ana', 'media.csv');
    assert.equal((await read('dee', 'media.csv', opts)).etag, before);
  });

  test('limit nothing of lab tagging, an admin, or the person’s own uploads', async () => {
    const on = setup({
      'sparcd-next-settings/lab.json': '{"labTagging":true}', 'sparcd-next-ana/deployments.csv': DATED, 'sparcd-next-ana/media.csv': PHOTOS,
    });
    assert.deepEqual(await on.ask('dee', 'GetObject', 'media.csv', opts), { allow: true });
    assert.equal((await on.rows('dee', 'deployments.csv', opts)).length, 7);
    const { ask } = dated();
    assert.deepEqual(await ask('eve', 'GetObject', `Media/${hex(7)}/IMG_7.JPG`, { person: { ...PEOPLE.eve, dataTo: '2026-11-01' } }), { allow: true });
    assert.deepEqual(await ask('dee', 'GetObject', `Media/${hex(7)}/IMG_7.JPG`, { ...opts, bucket: 'sparcd-next-dee' }), { allow: true });
  });
});

describe('a helper’s Human tag', () => {
  const HUMAN = `${OBS_HEADER}v2,${TWO},${hex(2)},human\n`;
  const ON = { 'sparcd-next-settings/lab.json': '{"labTagging":true}' };

  test('withdraws the photo, its rows and the tags files left with none from everyone but that helper', async () => {
    const { allowed, rows, read, put } = setup({ [`sparcd-next-ana/tags/${TWO}/vic.csv`]: HUMAN });
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(4)}/thumb.jpg`), true);
    assert.deepEqual((await rows('ben', 'media.csv')).map((r) => r.mediaID), [hex(4)]);
    assert.deepEqual((await rows('ben', 'observations.csv')).map((r) => r.observationID), ['o4']);
    // Vic's file has rows only on that photo, so to Ben it isn't there.
    assert.equal(await read('ben', `tags/${TWO}/vic.csv`), undefined);
    assert.doesNotMatch((await read('ben', '', { query: 'list-type=2&prefix=tags/' })).body, /vic\.csv/);
    // Its one public photo withdrawn, the upload has none left for Ben to tag, a file of no rows included.
    for (const text of [OBS_HEADER, `${OBS_HEADER}b2,${TWO},${hex(2)},animal\n`]) {
      assert.match((await put('ben', `tags/${TWO}/ben.csv`, { text })).reason, /no photo of that upload is offered/);
    }
    assert.equal((await put('ben', `tags/${OWN_SITE}/ben.csv`)).allow, true);
    const on = setup({ ...ON, [`sparcd-next-ana/tags/${TWO}/vic.csv`]: HUMAN });
    assert.equal(await on.allowed('vic', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
    assert.equal(await on.allowed('cal', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    assert.match((await on.read('vic', '', { query: 'list-type=2&prefix=tags/' })).body, new RegExp(`<Key>tags/${TWO}/vic.csv</Key><ETag>`));
  });

  test('by two helpers, withdraws it from both', async () => {
    const { allowed } = setup({ ...ON, [`sparcd-next-ana/tags/${TWO}/vic.csv`]: HUMAN, [`sparcd-next-ana/tags/${TWO}/cal.csv`]: HUMAN });
    for (const who of ['vic', 'cal', 'ben']) assert.equal(await allowed(who, 'GetObject', `Media/${hex(2)}/thumb.jpg`), false, who);
  });

  test('taken away, gives the photo back at once when the gate carried the write, else within 30 s', async () => {
    const { allowed, write, lab, clock } = setup({ [`sparcd-next-ana/tags/${TWO}/vic.csv`]: HUMAN });
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    write(`sparcd-next-ana/tags/${TWO}/vic.csv`, `${OBS_HEADER}v2,${TWO},${hex(2)},animal\n`);
    lab.forget('sparcd-next-ana', `tags/${TWO}/vic.csv`);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
    write(`sparcd-next-ana/tags/${TWO}/vic.csv`, HUMAN);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
    clock.t += 30_000;
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
  });

  test('counts only on a photo of that file’s own upload, in a row naming it', async () => {
    const stray = `${OBS_HEADER}v4,${TWO},${hex(4)},human\nv2,${ONE},${hex(2)},human\n`;
    const { allowed } = setup({ ...ON, [`sparcd-next-ana/tags/${TWO}/vic.csv`]: stray });
    for (const id of [2, 4]) assert.equal(await allowed('cal', 'GetObject', `Media/${hex(id)}/thumb.jpg`), true, String(id));
  });

  test('is read once per ETag its listing gives, whatever ETag the read carries', async () => {
    // On MinIO with SSE-C a listing carries an encrypted form of the ETag a GET gives.
    const path = `sparcd-next-ana/tags/${TWO}/vic.csv`;
    let looks = 0;
    const { allowed, write, clock } = setup({
      [path]: () => {
        looks += 1;
        return new Response(HUMAN, { headers: { etag: '"plain"' } });
      },
    });
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(4)}/thumb.jpg`), true);
    clock.t += 30_000;
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    assert.equal(looks, 1);
    write(path, `${OBS_HEADER}v2,${TWO},${hex(2)},animal\n`);
    clock.t += 30_000;
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
  });

  test('in a file storage refuses, hides only that upload, and is read again next time', async () => {
    for (const status of [403, 503]) {
      const path = `sparcd-next-ana/tags/${TWO}/vic.csv`;
      const { allowed, rows, write, clock } = setup({ [path]: () => new Response('', { status }) });
      assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false, String(status));
      assert.equal(await allowed('ben', 'GetObject', `Media/${hex(4)}/thumb.jpg`), true, String(status));
      assert.deepEqual((await rows('ben', 'media.csv')).map((r) => r.mediaID), [hex(4)], String(status));
      write(path, `${OBS_HEADER}v2,${TWO},${hex(2)},animal\n`);
      clock.t += 30_000;
      assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true, String(status));
    }
  });

  test('in a file that can’t be read, withdraws that file’s whole upload', async () => {
    const { allowed } = setup({ [`sparcd-next-ana/tags/${TWO}/vic.csv`]: 'nonsense' });
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(4)}/thumb.jpg`), true);
  });
});

describe('the people endpoints check sites and dates', () => {
  test('sites on the lab’s list only, in the site ID form', async () => {
    const { call, store } = setup();
    const added = await call('eve', 'add', { body: { code: 'sia', name: 'Sia', canUpload: false, areaAccess: 'tag', sites: [' plain-flat ', 'plain-flat'] } });
    assert.equal(added.status, 200);
    assert.deepEqual(JSON.parse(store.get('sparcd-next-settings/access/people/sia.json').text).sites, ['plain-flat']);
    for (const [sites, why] of [
      [['nowhere'], /"nowhere" is not a site in the lab's site list/],
      [['Plain Flat'], /"Plain Flat" is not a site ID/],
      [['plain--flat'], /is not a site ID/],
      ['plain-flat', /sites is a list/],
      [[''], /sites is a list/],
      [[7], /sites is a list/],
    ]) {
      const got = await call('eve', 'edit', { target: 'sia', body: { sites } });
      assert.equal(got.status, 400, JSON.stringify(sites));
      assert.match(got.json.error, why);
    }
    assert.equal((await call('eve', 'add', { body: { code: 'rex', name: 'Rex', sites: ['nowhere'] } })).status, 400);
    assert.equal(store.has('sparcd-next-settings/access/people/rex.json'), false);
  });

  test('real dates, the first not after the last, and null clears one', async () => {
    const { call } = setup();
    assert.equal((await call('eve', 'add', { body: { code: 'dee', name: 'Dee', dataFrom: '2026-11-02', dataTo: '2026-11-02' } })).status, 200);
    for (const body of [{ dataFrom: '2026-02-30' }, { dataFrom: '2026-13-01' }, { dataTo: '2026-00-10' }, { dataFrom: '2026-1-01' }, { dataTo: '11/02/2026' }, { dataTo: 20261102 }, { dataFrom: '' }]) {
      const got = await call('eve', 'edit', { target: 'dee', body });
      assert.equal(got.status, 400, JSON.stringify(body));
      assert.match(got.json.error, /is a date written YYYY-MM-DD, or null/);
    }
    // Checked against what is stored, so one end alone can't pass the other.
    assert.match((await call('eve', 'edit', { target: 'dee', body: { dataTo: '2026-11-01' } })).json.error, /dataFrom is after dataTo/);
    assert.match((await call('eve', 'add', { body: { code: 'rex', name: 'Rex', dataFrom: '2026-11-03', dataTo: '2026-11-02' } })).json.error, /after/);
    const cleared = await call('eve', 'edit', { target: 'dee', body: { dataFrom: null, dataTo: '2026-11-01' } });
    assert.deepEqual([cleared.status, cleared.json.dataFrom, cleared.json.dataTo], [200, null, '2026-11-01']);
    assert.equal((await call('eve', 'add', { body: { code: 'lee', name: 'Lee', dataFrom: '2028-02-29' } })).status, 200);
  });
});

describe('removed uploads', () => {
  const remove = (call, upload, removed, who = 'eve') => call(who, 'removeUpload', { target: `ana/${upload}`, body: { removed } });
  const events = (store) => JSON.parse(store.get('sparcd-next-ana/removals.json').text).events;

  test('an admin removes an upload: no one else sees it, nothing stored changes, and it comes back', async () => {
    const { call, rows, allowed, store } = setup();
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
    const gone = await remove(call, TWO, true);
    assert.deepEqual([gone.status, gone.json], [200, { removed: [TWO] }]);
    assert.deepEqual(ids(await rows('ben', 'deployments.csv')), [OWN_SITE]);
    assert.deepEqual((await rows('ben', 'media.csv')).map((r) => r.mediaID), [hex(4)]);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    assert.equal(await allowed('ben', 'GetObject', `tags/${TWO}/vic.csv`), false);
    assert.equal(store.get('sparcd-next-ana/deployments.csv').text, DEPLOYMENTS);
    assert.equal(store.get('sparcd-next-ana/media.csv').text, MEDIA);
    assert.deepEqual(events(store), [{ deploymentID: TWO, removed: true, by: 'eve', at: new Date(1e12).toISOString() }]);
    // Asked again, or by a second admin: already done, and nothing is added.
    assert.deepEqual((await remove(call, TWO, true)).json, { removed: [TWO] });
    assert.equal(events(store).length, 1);
    assert.deepEqual((await remove(call, TWO, false)).json, { removed: [] });
    assert.deepEqual(ids(await rows('ben', 'deployments.csv')), [TWO, OWN_SITE]);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), true);
    assert.deepEqual(events(store).map((e) => e.removed), [true, false]);
  });

  test('admins read the file as stored; its owner reads it and can’t write it; no one else reads it', async () => {
    const { call, ask, allowed } = setup();
    await remove(call, ONE, true);
    assert.equal(await allowed('eve', 'GetObject', 'removals.json'), true);
    assert.equal(await allowed('ana', 'GetObject', 'removals.json'), true);
    assert.match((await ask('ana', 'PutObject', 'removals.json')).reason, /changed by an admin/);
    for (const who of ['ben', 'pat', 'vic']) assert.equal(await allowed(who, 'GetObject', 'removals.json'), false, who);
  });

  test('refused: no such person or upload, one still uploading, a body that isn’t true or false', async () => {
    const uploading = 'deploymentID,latitude,longitude,deploymentGroups,deploymentTags\n'
      + `${ONE},31.5,-110.5,area:Area 1,trail | uploading:3\n${TWO},31.2,-110.2,area:Area 2,trail\n`;
    const { call, store } = setup({ 'sparcd-next-ana/deployments.csv': uploading });
    assert.equal((await call('eve', 'removeUpload', { target: `zed/${ONE}`, body: { removed: true } })).status, 404);
    assert.equal((await remove(call, 'nowhere_2026-01-01', true)).status, 404);
    const busy = await remove(call, ONE, true);
    assert.deepEqual([busy.status, busy.json.error], [409, 'this upload is still uploading. Try again once it has finished']);
    for (const body of [{ removed: 'yes' }, { removed: null }, {}, { removed: true, why: 'x' }]) {
      assert.equal((await call('eve', 'removeUpload', { target: `ana/${TWO}`, body })).status, 400, JSON.stringify(body));
    }
    assert.equal(store.has('sparcd-next-ana/removals.json'), false);
    assert.equal((await remove(call, TWO, true)).status, 200);
  });

  test('refused: a bucket outside BUCKET_ALLOW, and a file that one more event would take past what the gate reads', async () => {
    const outside = await setup({ 'sparcd-next-vic/deployments.csv': DEPLOYMENTS }).call('eve', 'removeUpload', { target: `vic/${ONE}`, body: { removed: true } });
    assert.equal(outside.status, 403);
    const file = (n) => `${JSON.stringify({ events: Array.from({ length: n }, () => ({ deploymentID: 'gone_2026-01-01', removed: false, by: 'eve', at: new Date(0).toISOString() })) }, null, 2)}\n`;
    const each = file(2).length - file(1).length;
    // The most events that still fit; the one the gate adds is longer than each of them.
    const full = file(Math.floor((1024 * 1024 - file(1).length) / each) + 1);
    assert.ok(full.length <= 1024 * 1024 && full.length + each > 1024 * 1024);
    const { call, rows, store } = setup({ 'sparcd-next-ana/removals.json': full });
    assert.deepEqual(ids(await rows('ben', 'deployments.csv')), [TWO, OWN_SITE]);
    const refused = await remove(call, TWO, true);
    assert.deepEqual([refused.status, refused.json.error], [409, 'ana\'s removals.json is full']);
    assert.equal(store.get('sparcd-next-ana/removals.json').text, full);
  });

  test('a removals.json that can’t be read shuts that owner’s uploads to others, and refuses changes', async () => {
    const { call, allowed, store } = setup({ 'sparcd-next-ana/removals.json': '{"events":[{"deploymentID":"x"}]}' });
    assert.equal(await allowed('ben', 'GetObject', 'deployments.csv'), false);
    assert.equal(await allowed('ben', 'GetObject', `Media/${hex(2)}/thumb.jpg`), false);
    assert.equal((await remove(call, TWO, true)).status, 409);
    assert.equal(store.get('sparcd-next-ana/removals.json').text, '{"events":[{"deploymentID":"x"}]}');
  });
});

test('a filtered read of 50,000 photos and 25,000 observations', async (t) => {
  const deployments = Array.from({ length: 100 }, (_, i) => `site-${i}_2026-11-01`);
  const sites = `locationID,locationName,latitude,longitude,deploymentGroups\n${deployments
    .map((_, i) => `site-${i},Site ${i},31.${i},-110.${i},area:Area ${i % 2 ? 2 : 1}`).join('\n')}\n`;
  const deps = `deploymentID,locationID,locationName,latitude,longitude,coordinateUncertainty,deploymentGroups\n${deployments
    .map((id, i) => `${id},site-${i},Site ${i},31.${i},-110.${i},,`).join('\n')}\n`;
  const mediaHeader = 'mediaID,deploymentID,captureMethod,timestamp,filePath,filePublic,fileName,fileMediatype,exifData,favorite,mediaComments\n';
  let mediaText = mediaHeader;
  for (let i = 0; i < 50_000; i += 1) {
    mediaText += `${hex(i)},${deployments[i % 100]},activityDetection,2026-11-01T10:00:00-07:00,Media/${hex(i)}/IMG_${i}.JPG,true,IMG_${i}.JPG,image/jpeg,,false,\n`;
  }
  let obsText = 'observationID,deploymentID,mediaID,eventID,eventStart,eventEnd,observationLevel,observationType,scientificName,count,classificationMethod,classifiedBy,classificationTimestamp\n';
  for (let i = 0; i < 25_000; i += 1) {
    obsText += `obs-${i},${deployments[i % 100]},${hex(i)},,2026-11-01T10:00:00-07:00,2026-11-01T10:00:00-07:00,media,animal,Lynx rufus,1,human,ana,2026-11-02T10:00:00-07:00\n`;
  }
  const { read, lab } = setup({
    'sparcd-next-settings/access/sites.csv': sites, 'sparcd-next-ana/deployments.csv': deps,
    'sparcd-next-ana/media.csv': mediaText, 'sparcd-next-ana/observations.csv': obsText,
  });
  globalThis.gc?.();
  const before = process.memoryUsage();
  let peak = 0;
  const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().heapUsed); }, 1);
  const started = performance.now();
  const got = await read('ben', 'media.csv');
  const firstMs = performance.now() - started;
  const obs = await read('ben', 'observations.csv');
  const bothMs = performance.now() - started;
  const again = performance.now();
  await read('ben', 'media.csv');
  const cachedMs = performance.now() - again;
  clearInterval(sample);
  peak = Math.max(peak, process.memoryUsage().heapUsed);
  assert.equal(csvRows(got.body).length, 25_001);
  assert.equal(csvRows(obs.body).length, 12_501);
  const mb = (n) => (n / 2 ** 20).toFixed(1);
  t.diagnostic(`media.csv ${mb(mediaText.length)} MiB: first filtered read ${firstMs.toFixed(0)} ms, with observations.csv ${bothMs.toFixed(0)} ms, cached ${cachedMs.toFixed(0)} ms`);
  t.diagnostic(`heap ${mb(before.heapUsed)} MiB before, peak ${mb(peak)} MiB (+${mb(peak - before.heapUsed)})`);
  assert.ok(firstMs < 5000, `${firstMs} ms`);
  lab.forget('sparcd-next-ana', 'media.csv');
});
