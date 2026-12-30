import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { csvParser, csvRows } from '../csv.mjs';
import { DROP_CONTENT_TYPE, TAGS_MAX_BYTES, dropTooLarge, makeDropbox } from '../dropbox.mjs';
import { MEDIA_MAX_BYTES, makeLabTagging, rebuildDeployments } from '../labtagging.mjs';
import { apiRoute, makeApi } from '../admin.mjs';
import { NOT_YOURS, bucketOwner, decide, presignLimit } from '../rules.mjs';
import { makeSettings } from '../settings.mjs';
import { entityTag } from '../upstream.mjs';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const D = 'd'.repeat(64);
const E = 'e'.repeat(64);
const DEP = 'juniper-draw_2026-11-17';
const PRIVATE_DEP = 'owl-canyon_2026-11-18';
const SHARED_DEP = `${'k'.repeat(26)}-1`;
const MEDIA_HEADER = 'mediaID,deploymentID,timestamp,filePath,filePublic\n';
const row = (id, { dep = DEP, path = `Media/${id}/IMG_1.JPG`, open = 'true' } = {}) => `${id},${dep},t,${path},${open}\n`;
const MEDIA = MEDIA_HEADER
  + row(A)
  + row(B, { dep: PRIVATE_DEP, open: 'false' })
  + row(C, { dep: SHARED_DEP, path: `https://x.example/Media/${C}/view.jpg?X-Amz-Signature=s` })
  + row(D, { path: `Media/${A}/IMG_1.JPG` })
  + row(E) + row(E, { open: 'false' });
const ON = '{"title":"t","labTagging":true}';
const TAGS_HEADER = 'observationID,deploymentID,mediaID,observationType\n';

const PEOPLE = {
  ana: { code: 'ana', status: 'active' },
  ben: { code: 'ben', status: 'active' },
  fay: { code: 'fay', status: 'paused' },
  eve: { code: 'eve', status: 'active', admin: true },
};

const tagOf = (found) => `"${createHash('md5').update(typeof found === 'function' ? 'fn' : found).digest('hex')}"`;

/** lab tagging over stored objects (`bucket/key` → text, bytes or a function), with a clock to move. */
function setup(objects = {}, more = {}) {
  const store = { 'sparcd-next-settings/lab.json': ON, 'sparcd-next-ana/media.csv': MEDIA, 'sparcd-next-fay/media.csv': MEDIA, ...objects };
  const reads = [];
  const clock = { t: 1e12 };
  const upstream = {
    url: (bucket, key) => `${bucket}/${key}`,
    async send(path) {
      reads.push(path);
      const found = store[path];
      if (typeof found === 'function') return found();
      return found === undefined ? new Response('', { status: 404 }) : new Response(found, { headers: { etag: tagOf(found) } });
    },
    async listAll(bucket, prefix) {
      return Object.keys(store).filter((path) => path.startsWith(`${bucket}/${prefix}`))
        .map((path) => ({ key: path.slice(bucket.length + 1), lastModified: '2026-12-01T00:00:00.000Z', etag: tagOf(store[path]), size: 9 }));
    },
  };
  const people = {
    get: (code) => PEOPLE[code] ?? null,
    all: () => Object.values(PEOPLE).map((p) => ({ ...p, name: p.code.toUpperCase() })),
  };
  const options = { upstream, people, settingsBucket: 'sparcd-next-settings', now: () => clock.t, retryMs: 1 };
  const lab = makeLabTagging({ ...options, ...more });
  const decideDrop = makeDropbox(options);
  const ask = async (who, op, key, { bucket = 'sparcd-next-ana', query = '', ...extra } = {}) => {
    const request = {
      op, bucket, key, query: new URLSearchParams(query), presigned: false, ifMatch: null, ifNoneMatch: null,
      forwards: [], bytes: 0, contentType: null, ...extra,
    };
    let verdict = decide(PEOPLE[who], { ...request, settingsBucket: 'sparcd-next-settings' });
    if (verdict.reason === NOT_YOURS) verdict = await lab.decideLab(PEOPLE[who], request);
    if (verdict.reason === NOT_YOURS) verdict = await decideDrop(PEOPLE[who], request);
    return verdict;
  };
  const allowed = async (...args) => (await ask(...args)).allow;
  const put = (who, key, { text = TAGS_HEADER, ...extra } = {}) => ask(who, 'PutObject', key, {
    bytes: text.length, body: [Buffer.from(text)], contentType: DROP_CONTENT_TYPE, forwards: ['content-type', 'if-none-match'], ifNoneMatch: '*', ...extra,
  });
  return { store, reads, clock, lab, ask, allowed, put, mediaReads: () => reads.filter((r) => r.endsWith('media.csv')).length };
}

describe('lab tagging reads', () => {
  test('the tables, tags files and authorized photos, and nothing else', async () => {
    const { ask, allowed } = setup();
    for (const op of ['GetObject', 'HeadObject']) {
      for (const key of ['media.csv', 'observations.csv', `tags/${DEP}/ben.csv`, `tags/${DEP}/cal.csv`,
        `Media/${A}/thumb.jpg`, `Media/${A}/view.jpg`, `Media/${A}/IMG_1.JPG`]) {
        assert.equal(await allowed('ben', op, key), true, `${op} ${key}`);
        assert.equal(await allowed('ben', op, key, { presigned: true }), true, `presigned ${op} ${key}`);
      }
      for (const key of ['shares.json', 'datapackage.json', 'shared/x/media.csv', `shared/${'a'.repeat(26)}/tags/ben.csv`,
        'Media.csv', 'media.csv/', 'media.csv/x', 'x/media.csv', 'Deployments.csv', 'tags', 'tags/', `tags/${DEP}`, `tags/${DEP}/`,
        `tags/${DEP}/ben.csv.bak`, `tags/${DEP}/x/ben.csv`, `tags/${DEP}/BEN.csv`, `tags/Owl_2026-11-17/ben.csv`,
        `tags/owl_2026-1-1/ben.csv`, `tags/owl--x_2026-11-17/ben.csv`, `tags/../shares.json`, `Media/${A}`, `Media/${A}/`,
        `Media/${A}/x/thumb.jpg`, `Media/${A}/../shares.json`, `Media/${A.toUpperCase()}/thumb.jpg`, `media/${A}/thumb.jpg`, `Media/abc/thumb.jpg`]) {
        assert.equal(await allowed('ben', op, key), false, `${op} ${key}`);
      }
    }
    for (const op of ['HeadBucket', 'GetBucketLocation', 'DeleteObject', 'CopyObject', null]) {
      assert.equal(await allowed('ben', op, ''), false, op);
      assert.equal(await allowed('ben', op, 'media.csv'), false, op);
    }
    assert.equal((await ask('ben', 'PutObject', 'media.csv')).reason, NOT_YOURS);
  });

  test('a photo without a row, not public, copied from a share, stored elsewhere or hidden by another row is refused', async () => {
    const { allowed } = setup();
    for (const id of [B, C, D, E, 'f'.repeat(64)]) {
      for (const name of ['thumb.jpg', 'view.jpg', 'IMG_1.JPG']) assert.equal(await allowed('ben', 'GetObject', `Media/${id}/${name}`), false, id + name);
    }
    for (const name of ['IMG_2.JPG', 'THUMB.JPG', 'thumb.jpg.bak', 'camera-data.exif']) assert.equal(await allowed('ben', 'GetObject', `Media/${A}/${name}`), false, name);
  });

  test('deployments.csv is rebuilt: no HEAD, no signed link', async () => {
    const { ask, allowed } = setup();
    assert.deepEqual(await ask('ben', 'GetObject', 'deployments.csv'), { allow: true, rebuilt: 'deployments.csv', uploads: undefined, deployments: undefined });
    assert.equal(await allowed('ben', 'GetObject', 'deployments.csv', { presigned: true }), false);
    assert.equal(await allowed('ben', 'HeadObject', 'deployments.csv'), false);
  });

  test("media.csv marks a photo someone else tagged Human as not public, but not for them, the owner or an admin", async () => {
    const F = 'f'.repeat(64);
    const media = `${MEDIA}${row(F)}`;
    const cals = `sparcd-next-ana/tags/${DEP}/cal.csv`;
    const { store, ask, lab, clock, mediaReads } = setup({ 'sparcd-next-ana/media.csv': media, [cals]: `${TAGS_HEADER}c,${DEP},${F},animal\n` });
    const read = async (who) => {
      const verdict = await ask(who, 'GetObject', 'media.csv');
      return verdict.rebuilt ? lab.answer(verdict, 'sparcd-next-ana', '') : verdict;
    };
    const tag = (type) => {
      store[cals] = `${TAGS_HEADER}c,${DEP},${F},${type}\n`;
      lab.forget('sparcd-next-ana', `tags/${DEP}/cal.csv`);
    };
    assert.deepEqual(await read('ben'), { allow: true });
    tag('human');
    const { body, etag } = await read('ben');
    // Every row is there, so the upload still counts all its photos.
    assert.equal(body, media.replace(row(F), row(F, { open: 'false' })));
    assert.notEqual(etag, tagOf(media));
    const reads = mediaReads();
    assert.equal((await read('ben')).etag, etag);
    assert.equal(mediaReads(), reads);
    for (const who of ['ana', 'eve']) assert.deepEqual(await read(who), { allow: true }, who);
    // Nothing the caller got can go back into the owner's bucket.
    assert.equal((await ask('ben', 'PutObject', 'media.csv')).reason, NOT_YOURS);
    store['sparcd-next-ana/media.csv'] = media + row('9'.repeat(64));
    lab.forget('sparcd-next-ana', 'media.csv');
    assert.match((await read('ben')).body, /^9{64},/m);
    tag('animal');
    // Ben's own Human tag leaves him the photo, to look at again and undo.
    store[`sparcd-next-ana/tags/${DEP}/ben.csv`] = `${TAGS_HEADER}b,${DEP},${F},human\n`;
    assert.deepEqual(await read('ben'), { allow: true });
    // A tags file that can't be read may tag any photo of its upload.
    store[cals] = 'x\n';
    clock.t += 30_000;
    assert.equal((await read('ben')).body.match(/true/g).length, 1);
    store['sparcd-next-ana/media.csv'] = `${media}"x`;
    lab.forget('sparcd-next-ana', 'media.csv');
    assert.equal(await read('ben'), null);
  });

  test('listings only inside tags/', async () => {
    const { allowed } = setup();
    const list = (prefix) => allowed('ben', 'ListObjectsV2', '', { query: prefix === null ? 'list-type=2' : `list-type=2&prefix=${encodeURIComponent(prefix)}` });
    for (const prefix of ['tags/', `tags/${DEP}/`]) assert.equal(await list(prefix), true, prefix);
    for (const prefix of [null, '', 't', 'tags', 'tagsx/', '/tags/', 'Media/', 'shared/', 'tags/../', 'tags/./']) assert.equal(await list(prefix), false, prefix);
  });

  test('a listing of tags/ is the gate’s, in one page, with no time, tag or size on anyone’s file but the caller’s', async () => {
    const { ask, allowed, lab } = setup({ [`sparcd-next-ana/tags/${DEP}/ben.csv`]: 'x', [`sparcd-next-ana/tags/${DEP}/cal.csv`]: `${TAGS_HEADER}c,${DEP},${A},animal\n` });
    const query = 'list-type=2&prefix=tags/';
    const verdict = await ask('ben', 'ListObjectsV2', '', { query });
    assert.deepEqual([verdict.allow, verdict.rebuilt, verdict.uploads, verdict.code], [true, 'tags/', undefined, 'ben']);
    const { body } = await lab.answer(verdict, 'sparcd-next-ana', 'tags/');
    assert.match(body, new RegExp(`<Key>tags/${DEP}/ben\\.csv</Key><LastModified>2026-12-01T00:00:00\\.000Z</LastModified><ETag>${tagOf('x')}</ETag><Size>9</Size>`));
    assert.match(body, new RegExp(`<Key>tags/${DEP}/cal\\.csv</Key><StorageClass>`));
    assert.equal(await allowed('ben', 'ListObjectsV2', '', { query: `${query}&delimiter=/` }), false);
    // An admin's goes upstream, as stored.
    assert.deepEqual(await ask('eve', 'ListObjectsV2', '', { query }), { allow: true });
  });

  test('off, absent, unparsable, not a boolean, out of range or unreadable lab.json refuses everything', async () => {
    for (const lab of ['{"labTagging":false}', '{}', 'nonsense', '', 'null', '[]', '{"labTagging":"true"}', '{"labTagging":1}',
      '{"labTagging":true,"sitePositionDecimals":6}', '{"labTagging":true}'.padEnd(1024 * 1024 + 1), undefined,
      () => new Response('', { status: 500 }), () => Promise.reject(new Error('down'))]) {
      const { allowed, put } = setup({ 'sparcd-next-settings/lab.json': lab });
      assert.equal(await allowed('ben', 'GetObject', 'observations.csv'), false, lab);
      assert.equal(await allowed('ben', 'GetObject', 'deployments.csv'), false, lab);
      assert.equal(await allowed('ben', 'GetObject', `Media/${A}/thumb.jpg`), false, lab);
      assert.equal((await put('ben', `tags/${DEP}/ben.csv`)).allow, false, lab);
    }
  });

  test('a lab.json that could not be read is read again by the next request', async () => {
    const { allowed, store } = setup({ 'sparcd-next-settings/lab.json': () => new Response('', { status: 503 }) });
    assert.equal(await allowed('ben', 'GetObject', 'observations.csv'), false);
    store['sparcd-next-settings/lab.json'] = ON;
    assert.equal(await allowed('ben', 'GetObject', 'observations.csv'), true);
  });

  test('a paused, unknown or reserved owner, the settings bucket and a paused caller are refused', async () => {
    const { allowed, reads } = setup();
    for (const bucket of ['sparcd-next-fay', 'sparcd-next-zed', 'sparcd-next-gate', 'sparcd-next-admin', 'sparcd-next-settings', 'sparcd-next-lab-x', 'other-ana']) {
      for (const key of ['observations.csv', `Media/${A}/thumb.jpg`]) {
        // The settings bucket's own rules answer for it.
        if (bucket !== 'sparcd-next-settings') assert.equal(await allowed('ben', 'GetObject', key, { bucket }), false, bucket);
      }
      if (bucket !== 'sparcd-next-fay') assert.equal(await allowed('eve', 'GetObject', 'access/people/ana.json', { bucket }), false, bucket);
    }
    assert.equal(await allowed('fay', 'GetObject', 'observations.csv'), false);
    assert.equal(reads.some((r) => r.includes('fay') || r.includes('zed')), false);
    assert.equal(bucketOwner('sparcd-next-ana'), 'ana');
    assert.equal(bucketOwner('sparcd-next-settings'), null);
  });

  test('turning lab tagging off, or a photo private, takes effect within 30 s, and at once when the gate saw the save', async () => {
    const { allowed, store, clock, lab } = setup();
    const photo = () => allowed('ben', 'GetObject', `Media/${A}/thumb.jpg`);
    assert.equal(await photo(), true);
    store['sparcd-next-ana/media.csv'] = MEDIA_HEADER + row(A, { open: 'false' });
    clock.t += 29_000;
    assert.equal(await photo(), true);
    clock.t += 1000;
    assert.equal(await photo(), false);
    store['sparcd-next-ana/media.csv'] = MEDIA;
    lab.forget('sparcd-next-ana', 'media.csv');
    assert.equal(await photo(), true);
    store['sparcd-next-settings/lab.json'] = '{"labTagging":false}';
    assert.equal(await photo(), true);
    lab.forgetLab();
    assert.equal(await photo(), false);
  });

  test('a burst of photos reads media.csv once', async () => {
    const { allowed, mediaReads } = setup();
    const got = await Promise.all(Array.from({ length: 500 }, () => allowed('ben', 'GetObject', `Media/${A}/thumb.jpg`)));
    assert.equal(got.every(Boolean), true);
    assert.equal(mediaReads(), 1);
  });

  test('a photo uploaded since is found by one more read; unknown ones cannot cause a storm', async () => {
    const { allowed, store, clock, mediaReads } = setup();
    const photo = (id) => allowed('ben', 'GetObject', `Media/${id}/thumb.jpg`);
    assert.equal(await photo(A), true);
    const F = 'f'.repeat(64);
    store['sparcd-next-ana/media.csv'] = MEDIA + row(F);
    clock.t += 1500;
    assert.equal(await photo(F), false);
    assert.equal(mediaReads(), 1);
    clock.t += 1500;
    assert.deepEqual(await Promise.all(Array.from({ length: 100 }, () => photo(F))), Array(100).fill(true));
    assert.equal(mediaReads(), 2);
    const unknown = () => Promise.all(Array.from({ length: 100 }, (_, i) => photo(i.toString(16).padStart(64, '0'))));
    await unknown();
    assert.equal(mediaReads(), 2);
    clock.t += 2500;
    await unknown();
    await unknown();
    assert.equal(mediaReads(), 3);
  });

  test('known photos keep being served from the copy while a newer one is read, and a failed read is not kept', async () => {
    const { allowed, store, clock } = setup();
    const photo = (id) => allowed('ben', 'GetObject', `Media/${id}/thumb.jpg`);
    await photo(A);
    clock.t += 3000;
    let finish;
    store['sparcd-next-ana/media.csv'] = () => new Promise((resolve) => { finish = resolve; });
    const waiting = photo('f'.repeat(64));
    assert.equal(await photo(A), true);
    finish(new Response('', { status: 503 }));
    await assert.rejects(waiting, /503/);
    store['sparcd-next-ana/media.csv'] = MEDIA + row('f'.repeat(64));
    assert.equal(await photo('f'.repeat(64)), true);
  });

  test('a media.csv that does not parse refuses every photo', async () => {
    for (const [name, text] of Object.entries({
      'an unclosed quote': `${MEDIA}"x`,
      'a repeated column': MEDIA.replace('timestamp', 'mediaID'),
      'a missing column': MEDIA.replace('filePublic', 'open'),
      'bytes that are not UTF-8': Buffer.concat([Buffer.from(MEDIA), Buffer.from([0xff])]),
      'a cut-off character': Buffer.concat([Buffer.from(MEDIA), Buffer.from([0xc3])]),
      'endless columns': MEDIA + ','.repeat(5000),
      'nothing at all': '',
    })) {
      const { allowed } = setup({ 'sparcd-next-ana/media.csv': text });
      assert.equal(await allowed('ben', 'GetObject', `Media/${A}/thumb.jpg`), false, name);
    }
    const { allowed } = setup({ 'sparcd-next-ana/media.csv': undefined });
    assert.equal(await allowed('ben', 'GetObject', `Media/${A}/thumb.jpg`), false);
  });

  test('a media.csv over the cap refuses every photo, and the read stops there', async () => {
    let sent = 0;
    const piece = Buffer.from(`${MEDIA_HEADER}${row(A)}`.padEnd(1 << 20, '\n'));
    const { allowed } = setup({
      'sparcd-next-ana/media.csv': () => new Response(new ReadableStream({
        pull(controller) {
          sent += piece.length;
          controller.enqueue(sent === piece.length ? piece : Buffer.alloc(1 << 20, 10));
        },
      })),
    });
    assert.equal(await allowed('ben', 'GetObject', `Media/${A}/thumb.jpg`), false);
    assert.ok(sent <= MEDIA_MAX_BYTES + 4 * (1 << 20), `${sent} bytes sent`);
  });
});

describe('lab tagging writes', () => {
  const key = `tags/${DEP}/ben.csv`;

  test("a person's own tags file, created or replaced", async () => {
    const { put } = setup({ [`sparcd-next-ana/${key}`]: TAGS_HEADER });
    assert.equal((await put('ben', key)).allow, true);
    assert.equal((await put('ben', key, { forwards: ['content-type', 'if-match'], ifNoneMatch: null, ifMatch: tagOf(TAGS_HEADER) })).allow, true);
    assert.equal((await put('eve', `tags/${DEP}/eve.csv`)).allow, true);
  });

  test('a replace is compared with the version its If-Match names, and another one stored is a 412', async () => {
    const stored = `${TAGS_HEADER}b9,${DEP},${E},animal\n`;
    const { put } = setup({ [`sparcd-next-ana/${key}`]: stored });
    const replace = (ifMatch, text = stored) => put('ben', key, { text, forwards: ['content-type', 'if-match'], ifNoneMatch: null, ifMatch });
    assert.equal((await replace(tagOf(stored))).allow, true);
    // As sent back through Caddy's compression.
    assert.equal((await replace(tagOf(stored).replace(/"$/, '-gzip"'))).allow, true);
    for (const tag of ['"abc123"', tagOf(TAGS_HEADER)]) assert.deepEqual(await replace(tag), { allow: false, reason: 'that tags file changed since it was read', status: 412 }, tag);
    assert.equal((await setup().put('ben', key, { forwards: ['content-type', 'if-match'], ifNoneMatch: null, ifMatch: '"abc123"' })).status, 412);
    // A create is compared with no rows at all, whatever is stored: upstream refuses it over a file that is there.
    assert.match((await put('ben', key, { text: stored })).reason, /a photo you may not tag/);
    assert.equal((await put('ben', key)).allow, true);
  });

  test('exactly one signed condition, naming one tag', async () => {
    const { put } = setup();
    for (const [ifMatch, ifNoneMatch] of [[null, null], ['"abc"', '*'], ['*', null], ['"*"', null], ['"a", "b"', null], ['""', null],
      ['', null], ['W/"a"', null], [null, '"abc"'], [null, '']]) {
      const got = await put('ben', key, { ifMatch, ifNoneMatch });
      assert.equal(got.allow, false, `${ifMatch} ${ifNoneMatch}`);
      assert.match(got.reason, /If-Match/);
    }
  });

  test("someone else's file, other keys and the limits of a tags file", async () => {
    const { put } = setup();
    for (const [path, extra, why] of [
      [`tags/${DEP}/cal.csv`, {}, /only your own tags/],
      [`tags/${DEP}/ana.csv`, {}, /only your own tags/],
      [`tags/${DEP}/x/ben.csv`, {}, /not your bucket/],
      [`tags/${DEP}/ben.json`, {}, /not your bucket/],
      [`tags/ben.csv`, {}, /not your bucket/],
      [`tags/../ben.csv`, {}, /not your bucket/],
      [`Media/${A}/thumb.jpg`, {}, /not your bucket/],
      ['observations.csv', {}, /not your bucket/],
      [key, { bytes: TAGS_MAX_BYTES + 1 }, /at most 20 MiB/],
      [key, { contentType: null }, /text\/csv/],
      [key, { contentType: 'text/plain' }, /text\/csv/],
      [key, { query: 'x-id=PutObject' }, /no query/],
      [key, { forwards: ['content-type', 'if-none-match', 'content-encoding'] }, /content-encoding/],
      [key, { forwards: ['content-type', 'if-none-match', 'x-amz-meta-a'] }, /x-amz-meta-a/],
      [key, { bucket: 'sparcd-next-fay' }, /no active person/],
      [key, { bucket: 'sparcd-next-zed' }, /no active person/],
      [key, { bucket: 'sparcd-next-settings' }, /read-only/],
    ]) {
      const got = await put('ben', path, extra);
      assert.equal(got.allow, false, path);
      assert.match(got.reason, why, path);
    }
  });

  test('only for a deployment with an authorized photo, with the same one more look', async () => {
    const { put, store, clock } = setup();
    const other = 'mesquite-tank_2026-11-19';
    for (const dep of [PRIVATE_DEP, other]) assert.match((await put('ben', `tags/${dep}/ben.csv`)).reason, /no photo of that upload is offered/, dep);
    store['sparcd-next-ana/media.csv'] = MEDIA + row('f'.repeat(64), { dep: other });
    clock.t += 2500;
    assert.equal((await put('ben', `tags/${other}/ben.csv`)).allow, true);
  });

  test('a save adds, changes or takes away rows only on photos offered to the one saving', async () => {
    // E is hidden by its second row: kept as it was, its row may stay.
    const mine = `${TAGS_HEADER}b1,${DEP},${A},animal\nb9,${DEP},${E},animal\n`;
    const { put } = setup({ [`sparcd-next-ana/${key}`]: mine });
    const save = (text) => put('ben', key, { text, ifNoneMatch: null, ifMatch: tagOf(mine), forwards: ['content-type', 'if-match'] });
    assert.equal((await save(`${TAGS_HEADER}b1,${DEP},${A},blank\nb9,${DEP},${E},animal\n`)).allow, true);
    // The same rows under columns in another order change nothing.
    assert.equal((await save(`mediaID,observationType,deploymentID,observationID\n${E},animal,${DEP},b9\n${A},animal,${DEP},b1\n`)).allow, true);
    for (const id of [B, C, D, E, 'f'.repeat(64)]) {
      assert.match((await save(`${mine}b2,${DEP},${id},animal\n`)).reason, /a photo you may not tag/, id);
    }
    assert.match((await save(`${TAGS_HEADER}b1,${DEP},${A},animal\n`)).reason, /a photo you may not tag/);
    assert.match((await save(`${TAGS_HEADER}b1,${DEP},${A},animal\nb9,${DEP},${E},blank\n`)).reason, /a photo you may not tag/);
    assert.match((await save(`${mine}b3,${PRIVATE_DEP},${A},animal\n`)).reason, /a photo you may not tag/);
    for (const text of ['nonsense', `observationID,mediaID\nb1,${A}\n`, `${TAGS_HEADER}b1,${DEP}\n`]) {
      assert.match((await save(text)).reason, /deploymentID and mediaID/, text);
    }
  });

  test('a declared length over the limit is refused early for both key shapes, in other buckets only', () => {
    const big = { method: 'PUT', length: TAGS_MAX_BYTES + 1 };
    const early = (extra) => dropTooLarge(PEOPLE.ben, { ...big, bucket: 'sparcd-next-ana', key, ...extra });
    assert.equal(early({}), true);
    const share = `shared/${'a'.repeat(26)}/tags/ben.csv`;
    assert.equal(early({ key: share, length: TAGS_MAX_BYTES + 1 }), true);
    assert.equal(early({ key: share, length: TAGS_MAX_BYTES }), false);
    assert.equal(early({ bucket: 'sparcd-next-ben' }), false);
    assert.equal(early({ length: TAGS_MAX_BYTES }), false);
    assert.equal(early({ key: 'media.csv' }), false);
    assert.equal(early({ key: null }), false);
  });

  test('a share drop box file still takes no condition', async () => {
    const id = 'a'.repeat(26);
    const { put } = setup({ 'sparcd-next-ana/shares.json': JSON.stringify({ shares: [{ id, expiresAt: '2099-01-01T00:00:00Z' }] }) });
    const drop = `shared/${id}/tags/ben.csv`;
    assert.match((await put('ben', drop)).reason, /no if-none-match header/);
    assert.equal((await put('ben', drop, { forwards: ['content-type'], ifNoneMatch: null })).allow, true);
  });
});

describe('an admin', () => {
  test("reads every known person's bucket as stored, and tags an active person's uploads, whatever lab tagging says, and writes nothing else there", async () => {
    const { ask, allowed, put } = setup({ 'sparcd-next-settings/lab.json': '{}' });
    for (const bucket of ['sparcd-next-ana', 'sparcd-next-fay']) {
      for (const key of ['shares.json', 'datapackage.json', 'deployments.csv', `Media/${B}/IMG_1.JPG`, 'shared/x/media.csv']) {
        for (const op of ['GetObject', 'HeadObject']) assert.deepEqual(await ask('eve', op, key, { bucket }), { allow: true }, key);
      }
      for (const op of ['ListObjectsV2', 'HeadBucket']) assert.equal(await allowed('eve', op, '', { bucket }), true, op);
      for (const op of ['GetBucketLocation', 'DeleteObject', 'CopyObject', null]) assert.equal(await allowed('eve', op, '', { bucket }), false, op);
      for (const key of ['media.csv', `Media/${A}/x.jpg`, `tags/${DEP}/ana.csv`, 'shares.json']) {
        assert.equal((await put('eve', key, { bucket })).allow, false, key);
      }
    }
    assert.equal((await put('eve', `tags/${DEP}/eve.csv`)).allow, true);
    assert.match((await put('eve', `tags/${DEP}/eve.csv`, { bucket: 'sparcd-next-fay' })).reason, /no active person/);
    assert.equal(await allowed('eve', 'GetObject', 'media.csv', { bucket: 'sparcd-next-zed' }), false);
    assert.equal(await allowed('eve', 'GetObject', 'access/people/ana.json', { bucket: 'sparcd-next-settings' }), false);
  });

  test('tags with lab tagging off, under the limits everyone has with it on', async () => {
    const { put } = setup({ 'sparcd-next-settings/lab.json': '{}' });
    const key = `tags/${DEP}/eve.csv`;
    assert.equal((await put('eve', key)).allow, true);
    assert.equal((await put('eve', key, { forwards: ['content-type', 'if-match'], ifNoneMatch: null, ifMatch: '"abc123"' })).status, 412);
    assert.equal((await put('ben', `tags/${DEP}/ben.csv`)).reason, NOT_YOURS);
    for (const [path, extra, why] of [
      [`tags/${DEP}/ben.csv`, {}, /only your own tags/],
      [`tags/${PRIVATE_DEP}/eve.csv`, {}, /no photo of that upload is offered/],
      [key, { bucket: 'sparcd-next-fay' }, /no active person/],
      [key, { ifNoneMatch: null }, /If-Match/],
      [key, { contentType: 'text/plain' }, /text\/csv/],
      [key, { bytes: TAGS_MAX_BYTES + 1 }, /at most 20 MiB/],
    ]) {
      const got = await put('eve', path, extra);
      assert.equal(got.allow, false, path);
      assert.match(got.reason, why, path);
    }
  });

  test('only the exact flag makes one', async () => {
    const { lab } = setup({ 'sparcd-next-settings/lab.json': '{"shareLinks":"admins"}' });
    for (const admin of [undefined, false, 'true', 1]) {
      const person = { code: 'ben', status: 'active', admin };
      const request = { op: 'GetObject', bucket: 'sparcd-next-ana', key: 'shares.json', query: new URLSearchParams() };
      assert.equal((await lab.decideLab(person, request)).allow, false);
      assert.equal(await lab.mayTag(person), false);
      assert.equal(await lab.mayShare(person), false);
    }
  });
});

describe('share links', () => {
  test('are for everyone unless lab.json keeps them to admins; one that cannot be used keeps them to admins', async () => {
    for (const [file, volunteers] of [
      [undefined, true], ['{}', true], ['{"shareLinks":"everyone"}', true], [ON, true],
      ['{"shareLinks":"admins"}', false], ['{"shareLinks":"nobody"}', false], ['{"shareLinks":null}', false], ['nonsense', false],
      [() => new Response('', { status: 500 }), false],
    ]) {
      const { lab } = setup({ 'sparcd-next-settings/lab.json': file });
      assert.equal(await lab.mayShare(PEOPLE.ben), volunteers, String(file));
      assert.equal(await lab.mayShare(PEOPLE.eve), true, String(file));
    }
  });

  test('follow a change within 30 s, and at once when the gate saw the save', async () => {
    const { lab, store, clock } = setup();
    assert.equal(await lab.mayShare(PEOPLE.ben), true);
    store['sparcd-next-settings/lab.json'] = '{"shareLinks":"admins"}';
    clock.t += 29_000;
    assert.equal(await lab.mayShare(PEOPLE.ben), true);
    clock.t += 1000;
    assert.equal(await lab.mayShare(PEOPLE.ben), false);
    store['sparcd-next-settings/lab.json'] = '{}';
    lab.forgetLab();
    assert.equal(await lab.mayShare(PEOPLE.ben), true);
  });

  test('are never made by a partner or a Tagger, unless an admin’s, and only a Tagger of the two tags', async () => {
    const { lab } = setup({ 'sparcd-next-settings/lab.json': '{"labTagging":true,"shareLinks":"admins"}' });
    for (const admin of [false, true]) {
      for (const areaAccess of ['view', 'tag']) {
        const login = { code: 'pat', status: 'active', admin, canUpload: false, areas: ['East'], areaAccess };
        const which = `${admin} ${areaAccess}`;
        assert.equal(await lab.mayShare(login), admin, which);
        assert.equal(await lab.mayTag(login), admin || areaAccess === 'tag', which);
        const own = { op: 'PutObject', bucket: 'sparcd-next-pat', key: 'media.csv', settingsBucket: 'sparcd-next-settings' };
        assert.equal(decide(login, own).allow, admin, which);
      }
    }
  });
});

describe('what the gate tells a person about the lab', () => {
  const answer = async (who, path, file = '{}') => {
    const { lab } = setup({ 'sparcd-next-settings/lab.json': file });
    const people = { all: () => Object.values(PEOPLE).map((p) => ({ ...p, name: p.code.toUpperCase() })) };
    const handle = makeApi({ settingsBucket: 'sparcd-next-settings', people, labTagging: lab, log: () => {} });
    return (await handle(apiRoute('GET', path), { ...PEOPLE[who], name: who }, {})).json;
  };

  test("/-/lab: whether this person may tag others' uploads, and whose they may read", async () => {
    assert.deepEqual(await answer('ben', '/-/lab'), { tagging: false, people: [] });
    const forAdmin = await answer('eve', '/-/lab');
    assert.equal(forAdmin.tagging, true);
    assert.deepEqual(forAdmin.people.map((p) => p.code), ['ana', 'ben', 'fay']);
    const on = await answer('ben', '/-/lab', ON);
    assert.equal(on.tagging, true);
    assert.deepEqual(on.people, [{ code: 'ana', name: 'ANA', bucket: 'sparcd-next-ana' }, { code: 'eve', name: 'EVE', bucket: 'sparcd-next-eve' }]);
  });

  test('/-/whoami: canShare', async () => {
    assert.equal((await answer('ben', '/-/whoami')).canShare, true);
    assert.equal((await answer('ben', '/-/whoami', '{"shareLinks":"admins"}')).canShare, false);
    assert.equal((await answer('eve', '/-/whoami', '{"shareLinks":"admins"}')).canShare, true);
  });
});

test('long presigns are for links into one’s own bucket', () => {
  assert.equal(presignLimit(`Media/${A}/thumb.jpg`, false), 7200);
  assert.equal(presignLimit('shared/x/media.csv', false), 7200);
  assert.equal(presignLimit(`Media/${A}/thumb.jpg`, true), 604800);
});

describe('the rebuilt deployments.csv', () => {
  const FILE = 'deploymentID,locationID,latitude,longitude,coordinateUncertainty,deploymentGroups,note\n'
    + 'a_2026-11-17,a,31.84213,-110.61942,,area:East,secret spot\n'
    + 'ana-creek_2026-11-17,ana-creek,31.5,-110.5,90000,,x\n'
    + 's-1,,31.8,-110.6,8000,area:East | share:kkkk,x\n'
    + 's-2,,31.8,-110.6,8000,share:kkkk,x\n'
    + 'b_2026-11-17,b,near 31.84,-110.6,,,x\n';
  const rebuilt = (decimals, text = FILE) => {
    const csv = rebuildDeployments(Buffer.from(text), decimals);
    const [header, ...rows] = csvRows(csv);
    return rows.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i]])));
  };

  test('share copies and unknown columns are dropped', () => {
    const rows = rebuilt(undefined);
    assert.deepEqual(rows.map((r) => r.deploymentID), ['a_2026-11-17', 'ana-creek_2026-11-17', 'b_2026-11-17']);
    assert.equal(rows[0].latitude, '31.84213');
    assert.equal('note' in rows[0], false);
    assert.equal(Object.keys(rows[0]).length, 24);
  });

  test('every position is rounded, its uncertainty never lowered, and what is no position is left out', () => {
    const rows = rebuilt(1).map((r) => [r.latitude, r.longitude, r.coordinateUncertainty]);
    assert.deepEqual(rows, [['31.8', '-110.6', '8000'], ['31.5', '-110.5', '90000'], ['', '', '']]);
  });

  test('a file that does not parse, or lacks a column it depends on, is unusable', () => {
    for (const text of [`${FILE}"x`, FILE.replace('deploymentGroups', 'groups'), FILE.replace('locationID', 'latitude'), '',
      `${FILE}c_2026-11-17,c\n`, FILE.replace('secret spot', 'secret "spot"')]) {
      assert.equal(rebuildDeployments(Buffer.from(text), 1), null);
    }
    assert.equal(rebuildDeployments(Buffer.from([0xff]), 1), null);
  });

  test('the tables kept stay within a byte budget, the owner read least recently going first', async () => {
    const codes = ['ana', 'ben', 'eve'];
    const { lab, reads } = setup(Object.fromEntries(codes.map((code) => [`sparcd-next-${code}/deployments.csv`, FILE])),
      { tableBytes: 2 * FILE.length + 10 });
    const read = (code) => lab.answer({ rebuilt: 'deployments.csv' }, `sparcd-next-${code}`, '');
    const count = () => codes.map((code) => reads.filter((r) => r === `sparcd-next-${code}/deployments.csv`).length);
    for (const code of ['ana', 'ben', 'ana']) await read(code);
    assert.deepEqual(count(), [1, 1, 0]);
    // A third owner is one too many, and Ben was read before Ana's second look.
    await read('eve');
    for (const code of ['ana', 'eve']) await read(code);
    assert.deepEqual(count(), [1, 1, 1]);
    await read('ben');
    assert.deepEqual(count(), [1, 2, 1]);
    for (const code of ['eve', 'ben']) await read(code);
    assert.deepEqual(count(), [1, 2, 1]);
    await read('ana');
    assert.deepEqual(count(), [2, 2, 1]);
  });

  test('it is read with a cap, and refused once lab tagging is off', async () => {
    const { lab, store } = setup({ 'sparcd-next-ana/deployments.csv': FILE, 'sparcd-next-settings/lab.json': '{"labTagging":true,"sitePositionDecimals":0}' });
    const deployments = async (bucket) => (await lab.answer({ rebuilt: 'deployments.csv' }, bucket, ''))?.body ?? null;
    assert.match(await deployments('sparcd-next-ana'), /^a_2026-11-17,a,,32,-111,80000,/m);
    assert.equal(await lab.answer({ rebuilt: 'deployments.csv' }, 'sparcd-next-ben', ''), undefined);
    store['sparcd-next-ana/deployments.csv'] = FILE.padEnd(8 * 1024 * 1024 + 1, '\n');
    lab.forget('sparcd-next-ana', 'deployments.csv');
    assert.equal(await deployments('sparcd-next-ana'), null);
    store['sparcd-next-ana/deployments.csv'] = FILE;
    lab.forget('sparcd-next-ana', 'deployments.csv');
    store['sparcd-next-settings/lab.json'] = '{}';
    lab.forgetLab();
    assert.equal(await deployments('sparcd-next-ana'), null);
  });
});

test('CSV in pieces reads as it does whole', () => {
  const text = 'a,"b ""x"", y",c\r\n\r\n"line\r\nbreak",,\r"é",1,2\n""\nlast';
  const whole = csvRows(text);
  assert.deepEqual(whole, [['a', 'b "x", y', 'c'], ['line\r\nbreak', '', ''], ['é', '1', '2'], ['last']]);
  for (let size = 1; size < 8; size += 1) {
    const rows = [];
    const parser = csvParser((cells) => rows.push(cells));
    for (let i = 0; i < text.length; i += size) parser.push(text.slice(i, i + size));
    parser.end();
    assert.deepEqual(rows, whole, `pieces of ${size}`);
  }
  assert.throws(() => csvRows('a,"b'), /unclosed quote/);
});

test('strict CSV refuses a row of another width and a quote anywhere but around a whole field, in pieces too', () => {
  const good = 'a,b\r\n"x,""1""",\n\n"",""\n';
  assert.deepEqual(csvRows(good, { strict: true }), [['a', 'b'], ['x,"1"', ''], ['', '']]);
  // A line of just "" is a row of one empty field, at the end of the text too, never a blank line.
  for (const text of ['a\n""\nb\n', 'a\n""\r\nb', 'a\nb\n""']) {
    assert.deepEqual(csvRows(text, { strict: true }).map(([cell]) => cell).sort(), ['', 'a', 'b'], JSON.stringify(text));
    assert.equal(csvRows(text).length, 2, JSON.stringify(text));
  }
  for (const [text, why] of [['a,b\n1\n', /number of fields/], ['a,b\n1,2,3\n', /number of fields/], ['a,b\n1,x"y"\n', /quote inside/],
    ['a,b\n"1"x,2\n', /after a closing quote/], ['a,b\n1,"2" \n', /after a closing quote/], ['a,b\n1,2\n""\n', /number of fields/],
    ['a,b\n1,2\n""', /number of fields/]]) {
    assert.doesNotThrow(() => csvRows(text), text);
    assert.throws(() => csvRows(text, { strict: true }), why, text);
    for (let size = 1; size < 5; size += 1) {
      const parser = csvParser(() => {}, { strict: true });
      assert.throws(() => {
        for (let i = 0; i < text.length; i += size) parser.push(text.slice(i, i + size));
        parser.end();
      }, why, `${text} in pieces of ${size}`);
    }
  }
});

test('one entity tag, or nothing', () => {
  assert.equal(entityTag('"abc-2"'), 'abc-2');
  assert.equal(entityTag('abc'), 'abc');
  for (const value of [null, undefined, '', '""', '*', '"*"', '"a","b"', 'a, b', 'W/"a"', '"a b"', '"a\r\nx"']) assert.equal(entityTag(value), null, value);
});

test('admin routes are exact', () => {
  assert.equal(apiRoute('GET', '/-/whoami').admin, undefined);
  assert.equal(apiRoute('GET', '/-/lab').admin, undefined);
  for (const [method, path] of [['GET', '/-/admin/people'], ['POST', '/-/admin/people'], ['POST', '/-/admin/people/ana'],
    ['POST', '/-/admin/people/ana/password'], ['GET', '/-/admin/settings/sites.csv'], ['PUT', '/-/admin/settings/lab.json'],
    ['POST', '/-/admin/uploads/ana/juniper-draw_2026-11-17']]) {
    assert.equal(apiRoute(method, path)?.admin, true, path);
  }
  for (const path of ['/-/admin/uploads/ana', '/-/admin/uploads/ana/Juniper_2026-11-17', '/-/admin/uploads/ana/juniper-draw_2026-11-17/x',
    '/-/admin/uploads/ana/../ben/juniper-draw_2026-11-17', '/-/admin/uploads/A/juniper-draw_2026-11-17']) {
    assert.equal(apiRoute('POST', path), null, path);
  }
  assert.equal(apiRoute('GET', '/-/admin/uploads/ana/juniper-draw_2026-11-17'), null);
  for (const [method, path] of [['DELETE', '/-/admin/people/ana'], ['PUT', '/-/admin/people/ana'], ['GET', '/-/admin/people/ana'], ['HEAD', '/-/whoami'],
    ['POST', '/-/whoami'], ['GET', '/-/admin/people/'], ['GET', '/-//admin/people'], ['POST', '/-/admin/people/Ana'], ['POST', '/-/admin/people/ana/x'],
    ['GET', '/-/admin/settings/access/people/ana.json'], ['GET', '/-/admin/settings/people'], ['PUT', '/-/admin/settings/access%2Fsites.csv'],
    ['GET', '/-/admin/settings/lab.json/'], ['PUT', '/-/admin/settings/labxjson']]) {
    assert.equal(apiRoute(method, path), null, `${method} ${path}`);
  }
});

describe('settings files', () => {
  const EXACT = 'locationID,locationName,latitude,longitude\njuniper-draw,Juniper Draw,31.84213,-110.61942\n';

  /** Settings over an in-memory bucket with tags and guards as S3 has them. */
  function bucket(initial = {}) {
    let n = 0;
    const store = new Map(Object.entries(initial).map(([key, text]) => [key, { text, etag: `"v${n += 1}"` }]));
    const puts = [];
    const upstream = {
      url: (_, key) => key,
      async send(key) {
        const got = store.get(key);
        return got ? new Response(got.text, { headers: { etag: got.etag } }) : new Response('', { status: 404 });
      },
      async put(_, key, body, { ifMatch, ifNoneMatch }) {
        const got = store.get(key);
        if (ifNoneMatch === '*' && got) return false;
        if (ifMatch && got?.etag !== `"${ifMatch}"`) return false;
        const etag = `"v${n += 1}"`;
        store.set(key, { text: body.toString(), etag });
        puts.push(key);
        return etag;
      },
    };
    const settings = makeSettings({ upstream, settingsBucket: 's' });
    const put = (name, text, guard) => settings.put(new Map([[name, Buffer.from(text)]]), guard && { [name]: guard });
    return { store, puts, settings, put, text: (key) => store.get(key)?.text, tag: (key) => store.get(key)?.etag.slice(1, -1) };
  }

  test('create, replace and 412, guarded by the stored file', async () => {
    const { put, text, tag, settings } = bucket();
    await put('species.json', '[]', { ifNoneMatch: '*' });
    await assert.rejects(put('species.json', '[]', { ifNoneMatch: '*' }), { status: 412 });
    const first = tag('species.json');
    const list = '[{"name":"Bobcat","scientificName":"Lynx rufus","keyBinding":null}]';
    assert.deepEqual(await put('species.json', list, { ifMatch: first }), { 'species.json': `"${tag('species.json')}"` });
    await assert.rejects(put('species.json', '[]', { ifMatch: first }), { status: 412 });
    assert.equal(text('species.json'), list);

    await put('sites.csv', EXACT, { ifNoneMatch: '*' });
    assert.equal((await settings.get('sites.csv')).etag, `"${tag('access/sites.csv')}"`);
    const published = text('sites.csv');
    await assert.rejects(put('sites.csv', EXACT.replace('31.8', '31.9'), { ifMatch: 'old' }), { status: 412 });
    assert.equal(text('sites.csv'), published);
  });

  test('a stale lab.json publishes nothing', async () => {
    const { put, puts, tag } = bucket({ 'lab.json': '{"sitePositionDecimals":1}', 'access/sites.csv': EXACT, 'sites.csv': 'rounded' });
    for (const guard of [{ ifMatch: 'old' }, { ifNoneMatch: '*' }]) await assert.rejects(put('lab.json', '{}', guard), { status: 412 });
    assert.deepEqual(puts, []);
  });

  test('whichever write fails, the published list is never closer than lab.json allows', async () => {
    const coarser = bucket({ 'lab.json': '{"sitePositionDecimals":1}', 'access/sites.csv': EXACT, 'sites.csv': 'rounded' });
    await coarser.put('lab.json', '{"sitePositionDecimals":0}', { ifMatch: coarser.tag('lab.json') });
    assert.deepEqual(coarser.puts, ['sites.csv', 'lab.json']);
    const finer = bucket({ 'lab.json': '{"sitePositionDecimals":1}', 'access/sites.csv': EXACT, 'sites.csv': 'rounded' });
    await finer.put('lab.json', '{}', { ifMatch: finer.tag('lab.json') });
    assert.deepEqual(finer.puts, ['lab.json', 'sites.csv']);
    assert.equal(finer.text('sites.csv'), EXACT);
  });

  test('a coarser lab.json stored while the exact list waits to be published is followed', async () => {
    const { store, put, text, tag } = bucket({ 'lab.json': '{"sitePositionDecimals":1}', 'access/sites.csv': EXACT, 'sites.csv': 'rounded' });
    const set = store.set.bind(store);
    store.set = (key, value) => {
      set(key, value);
      if (key === 'lab.json') set(key, { text: '{"sitePositionDecimals":0}', etag: '"cli"' });
    };
    await put('lab.json', '{}', { ifMatch: tag('lab.json') });
    assert.match(text('sites.csv'), /32,-111,80000/);
  });

  test('a lab.json saved elsewhere in between keeps the list in step with it', async () => {
    const { store, settings, put, text, tag } = bucket({ 'lab.json': '{"sitePositionDecimals":1}', 'access/sites.csv': EXACT });
    const guard = { ifMatch: tag('lab.json') };
    const saving = put('lab.json', '{"title":"New","sitePositionDecimals":1}', guard);
    const set = store.set.bind(store);
    // The CLI stores its own lab.json just as this save publishes the list.
    store.set = (key, value) => {
      set(key, value);
      if (key === 'sites.csv' && store.get('lab.json').etag === '"v1"') set('lab.json', { text: '{"sitePositionDecimals":0}', etag: '"cli"' });
    };
    await assert.rejects(saving, { status: 412 });
    assert.match(text('sites.csv'), /32,-111,80000/);
    assert.equal((await settings.get('lab.json')).etag, '"cli"');
  });

  test('saves at the same moment land one at a time, the list last', async () => {
    const { put, text, tag } = bucket({ 'lab.json': '{"sitePositionDecimals":1}', 'access/sites.csv': EXACT });
    const newer = EXACT.replace('31.84213', '33.5');
    await Promise.all([
      put('sites.csv', newer, { ifMatch: tag('access/sites.csv') }),
      put('lab.json', '{"sitePositionDecimals":0}', { ifMatch: tag('lab.json') }),
    ]);
    assert.equal(text('access/sites.csv'), newer);
    assert.match(text('sites.csv'), /^juniper-draw,Juniper Draw,(33|34),-111,80000$/m);
  });

  test('a list that predates access/sites.csv is served without a tag, and created', async () => {
    const { settings, put, text } = bucket({ 'sites.csv': EXACT, 'lab.json': '{}' });
    const got = await settings.get('sites.csv');
    assert.equal(got.bytes.toString(), EXACT);
    assert.equal(got.etag, null);
    await put('sites.csv', EXACT, { ifNoneMatch: '*' });
    assert.equal(text('access/sites.csv'), EXACT);
  });

  test('refused files, with a 400 and the reason, before anything is written', async () => {
    const { put, puts } = bucket({ 'access/sites.csv': EXACT });
    const species = (extra) => JSON.stringify([{ name: 'Bobcat', scientificName: 'Lynx rufus', keyBinding: null, ...extra }]);
    const two = (extra) => JSON.stringify([
      { name: 'Bobcat', scientificName: 'Lynx rufus', keyBinding: 'B' }, { name: 'Puma', scientificName: 'Puma concolor', keyBinding: null, ...extra },
    ]);
    for (const [name, text, why] of [
      ['lab.json', '{', /not JSON/],
      ['lab.json', 'null', /not an object/],
      ['lab.json', '[]', /not an object/],
      ['lab.json', '{"labTagging":"yes"}', /labTagging is true or false/],
      ['lab.json', '{"labTagging":null}', /labTagging is true or false/],
      ['lab.json', '{"shareLinks":"nobody"}', /shareLinks is "everyone" or "admins"/],
      ['lab.json', '{"shareLinks":"Admins"}', /shareLinks is "everyone" or "admins"/],
      ['lab.json', '{"shareLinks":true}', /shareLinks is "everyone" or "admins"/],
      ['lab.json', '{"shareLinks":null}', /shareLinks is "everyone" or "admins"/],
      ['species.json', '{}', /not a list/],
      ['species.json', '[null]', /not a list/],
      ['species.json', '["x"]', /not a list/],
      ['species.json', species({ name: ' ' }), /entry 1 has no name/],
      ['species.json', species({ scientificName: undefined }), /entry 1 has no scientificName/],
      ['species.json', species({ name: 7 }), /entry 1 has no name/],
      ['species.json', species({ keyBinding: 'AB' }), /keyBinding/],
      ['species.json', species({ keyBinding: 'shift' }), /keyBinding/],
      ['species.json', species({ keyBinding: '' }), /keyBinding/],
      ['species.json', species({ keyBinding: undefined }), /keyBinding/],
      ['species.json', species({ observationType: 'ghost' }), /observationType/],
      ['species.json', species({ observationType: null }), /observationType/],
      ['species.json', species({ expired: 'yes' }), /expired is true or false/],
      ['species.json', species({ expired: null }), /expired is true or false/],
      ['species.json', two({ name: ' Bobcat ' }), /entry 2: name "Bobcat"/],
      ['species.json', two({ scientificName: 'Lynx rufus' }), /entry 2: scientificName "Lynx rufus"/],
      ['sites.csv', EXACT.replace('juniper-draw', 'Juniper Draw'), /line 2: locationID "Juniper Draw"/],
      ['sites.csv', EXACT.replace('juniper-draw', ''), /line 2: locationID ""/],
      ['sites.csv', `${EXACT}juniper-draw,Again,31,-110\n`, /line 3: locationID "juniper-draw" is on an earlier line/],
      ['sites.csv', `${EXACT}"x`, /unclosed quote/],
      ['sites.csv', '', /no locationID column/],
    ]) {
      await assert.rejects(put(name, text), (err) => err.status === 400 && why.test(err.message), `${name} ${text}`);
    }
    assert.deepEqual(puts, []);
    await put('species.json', species({ keyBinding: 'Shift' }));
    await put('species.json', species({ keyBinding: null, expired: true }));
    assert.deepEqual(puts.splice(0), ['species.json', 'species.json']);
    for (const shareLinks of ['everyone', 'admins']) await put('lab.json', JSON.stringify({ shareLinks }));
    assert.equal(puts.filter((key) => key === 'lab.json').length, 2);
  });

  test("the repo's own files pass", async () => {
    const { settings, put, puts } = bucket();
    const file = (name) => [name, readFileSync(new URL(`../settings-example/${name}`, import.meta.url))];
    await settings.put(new Map(['lab.json', 'sites.csv', 'species.json'].map(file)));
    assert.deepEqual(puts, ['access/sites.csv', 'sites.csv', 'lab.json', 'species.json']);
    await put('species.json', readFileSync(new URL('../../../packages/camtrap/test/fixtures/java-v016/species.json', import.meta.url), 'utf8'));
  });
});
