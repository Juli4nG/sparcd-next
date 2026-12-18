// The gate in front of a throwaway MinIO (local/bin/minio, from local/bins.mjs).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AwsClient } from 'aws4fetch';
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

import { ensureBins, binPath } from '../local/bins.mjs';
import { createGate } from '../server.mjs';
import { openAdmin, openStorage } from '../cli.mjs';
import { makeBackups } from '../backup.mjs';
import { makeUpstream } from '../upstream.mjs';

const ROOT = { S3_ACCESS_KEY_ID: 'gatetestroot', S3_SECRET_ACCESS_KEY: 'gatetestrootsecret' };
const sha = (data) => createHash('sha256').update(data).digest('hex');

const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

let minio;
let dataDir;
let gate;
let origin;
let admin;
let backups;
let root;
const pw = {};

before(async () => {
  await ensureBins();
  dataDir = mkdtempSync(join(tmpdir(), 'gate-e2e-'));
  const s3Port = await freePort();
  minio = spawn(binPath('minio'), ['server', dataDir, '--address', `127.0.0.1:${s3Port}`, '--console-address', `127.0.0.1:${await freePort()}`], {
    env: { ...process.env, MINIO_ROOT_USER: ROOT.S3_ACCESS_KEY_ID, MINIO_ROOT_PASSWORD: ROOT.S3_SECRET_ACCESS_KEY },
    stdio: 'ignore',
  });
  const upstreamUrl = `http://127.0.0.1:${s3Port}`;
  for (let i = 0; ; i += 1) {
    try { if ((await fetch(`${upstreamUrl}/minio/health/ready`)).ok) break; } catch {}
    if (i > 60) throw new Error('MinIO did not start');
    await new Promise((r) => setTimeout(r, 500));
  }

  // MinIO over plain HTTP refuses customer keys, so this suite runs without one.
  const env = { ...ROOT, UPSTREAM: upstreamUrl, ACCESS_MASTER_KEY: Buffer.alloc(32, 9).toString('base64'), DATA_KEY: 'none' };
  admin = openAdmin(env);
  backups = makeBackups(openStorage(env));
  await admin.init();
  pw.ana = await admin.add('ana', 'Ana');
  pw.ben = await admin.add('ben', 'Ben');
  // A bucket outside the namespace, as real lab data would be.
  root = makeUpstream({ endpoint: upstreamUrl, accessKeyId: ROOT.S3_ACCESS_KEY_ID, secretAccessKey: ROOT.S3_SECRET_ACCESS_KEY, dataKey: null });
  await root.createBucket('lab-canary');
  await root.put('lab-canary', 'secret.txt', 'never read', { contentType: 'text/plain' });
  await root.put('sparcd-next-settings', 'lab.json', '{"title":"t"}');

  const port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  gate = await createGate({
    upstream: upstreamUrl, accessKeyId: ROOT.S3_ACCESS_KEY_ID, secretAccessKey: ROOT.S3_SECRET_ACCESS_KEY,
    masterKey: env.ACCESS_MASTER_KEY, dataKey: 'none', allowedHosts: `127.0.0.1:${port}`, log: () => {},
  });
  await gate.listen(port);
});

after(async () => {
  await gate?.close();
  minio?.kill();
  await new Promise((r) => setTimeout(r, 1000));
  rmSync(dataDir, { recursive: true, force: true });
});

const as = (login, password = pw[login]) =>
  new AwsClient({ accessKeyId: login, secretAccessKey: password, service: 's3', region: 'us-east-1' });

async function call(method, path, { body, headers = {}, who = 'ana', password } = {}) {
  const res = await as(who, password).fetch(`${origin}${path}`, {
    method, body, headers: { 'x-amz-content-sha256': sha(body ?? ''), ...headers }, aws: { allHeaders: true },
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

async function presigned(path, expires, who = 'ana') {
  const u = new URL(`${origin}${path}`);
  u.searchParams.set('X-Amz-Expires', String(expires));
  return (await fetch((await as(who).sign(u.toString(), { method: 'GET', aws: { signQuery: true } })).url)).status;
}

test('health, whoami, and nothing else under /-/', async () => {
  assert.equal((await fetch(`${origin}/-/health`)).status, 200);
  const who = await call('GET', '/-/whoami');
  assert.deepEqual(JSON.parse(who.text), {
    name: 'Ana', code: 'ana', bucket: 'sparcd-next-ana', settingsBucket: 'sparcd-next-settings', admin: false,
    canUpload: true, areas: [], sites: [], areaAccess: 'view', dataFrom: null, dataTo: null, canShare: true,
  });
  assert.equal((await call('GET', '/-/whoami', { password: `${pw.ana}x` })).status, 403);
  assert.equal((await call('GET', '/-/whoami', { who: 'zed', password: 'a-b-c-d' })).status, 403);
  assert.equal((await call('GET', '/-/admin/people')).status, 403);
  assert.equal((await call('GET', '/-/admin')).status, 404);
  assert.equal((await fetch(`${origin}/-/lab`)).status, 403);
});

test('the AWS SDK works against its own bucket and only there', async () => {
  const s3 = new S3Client({
    endpoint: origin, region: 'us-east-1', forcePathStyle: true,
    credentials: { accessKeyId: 'ana', secretAccessKey: pw.ana },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
  });
  await s3.send(new PutObjectCommand({ Bucket: 'sparcd-next-ana', Key: 'media.csv', Body: 'mediaID\n', ContentType: 'text/csv' }));
  const got = await s3.send(new GetObjectCommand({ Bucket: 'sparcd-next-ana', Key: 'media.csv' }));
  assert.equal(await got.Body.transformToString(), 'mediaID\n');
  assert.equal(got.CacheControl, 'no-store');
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: 'sparcd-next-ana' }));
  assert.deepEqual(listed.Contents.map((c) => c.Key), ['media.csv']);
  await assert.rejects(s3.send(new ListObjectsV2Command({ Bucket: 'sparcd-next-ben' })), { name: 'AccessDenied' });
});

test('no delete, no other bucket, no ListBuckets, nothing outside the namespace', async () => {
  await call('PUT', '/sparcd-next-ana/keep.txt', { body: 'k' });
  assert.equal((await call('DELETE', '/sparcd-next-ana/keep.txt')).status, 403);
  assert.equal((await call('HEAD', '/sparcd-next-ana/keep.txt')).status, 200);
  assert.equal((await call('PUT', '/sparcd-next-ben/x.txt', { body: 'x' })).status, 403);
  assert.equal((await call('GET', '/sparcd-next-ben/x.txt')).status, 403);
  assert.equal((await call('GET', '/')).status, 403);
  const canary = await call('GET', '/lab-canary/secret.txt');
  assert.equal(canary.status, 403);
  assert.equal(canary.text.includes('never read'), false);
  assert.equal((await call('PUT', '/sparcd-next-ana/copy.txt', { headers: { 'x-amz-copy-source': '/lab-canary/secret.txt' } })).status, 403);
});

test('settings: readable, read-only, access/ hidden', async () => {
  assert.equal((await call('GET', '/sparcd-next-settings/lab.json')).status, 200);
  assert.equal((await call('PUT', '/sparcd-next-settings/lab.json', { body: '{}' })).status, 403);
  assert.equal((await call('GET', '/sparcd-next-settings/access/people/ana.json')).status, 403);
  assert.equal((await call('GET', '/sparcd-next-settings?list-type=2&prefix=access/')).status, 403);
  const root = await call('GET', '/sparcd-next-settings?list-type=2');
  assert.equal(root.status, 200);
  assert.match(root.text, /<Key>lab\.json<\/Key>/);
  assert.equal(root.text.includes('access'), false);
  const folders = await call('GET', '/sparcd-next-settings?list-type=2&delimiter=/');
  assert.equal(folders.text.includes('access'), false);
  // Grouped upstream, this would come back as the folder "acce".
  const grouped = await call('GET', '/sparcd-next-settings?list-type=2&delimiter=e');
  assert.deepEqual([grouped.status, grouped.text.includes('acc')], [200, false]);
});

test('Media/ is write-once and header-signed reads use no-store', async () => {
  const photo = Buffer.from('a photo');
  const key = `/sparcd-next-ana/Media/${sha(photo)}/thumb.jpg`;
  const headers = { 'content-type': 'image/jpeg' };
  assert.equal((await call('PUT', key, { body: photo, headers })).status, 403);
  assert.equal((await call('PUT', key, { body: photo, headers: { ...headers, 'if-none-match': '*' } })).status, 200);
  assert.equal((await call('PUT', key, { body: photo, headers: { ...headers, 'if-none-match': '*' } })).status, 412);
  const got = await call('GET', key);
  assert.equal(got.headers.get('cache-control'), 'no-store');
  assert.equal((await call('GET', key, { headers: { range: 'bytes=0-1' } })).status, 206);
});

test('presign limits depend on the key', async () => {
  const thumb = `/sparcd-next-ana/Media/${sha('a photo')}/thumb.jpg`;
  assert.equal(await presigned(thumb, 604800), 200);
  assert.equal(await presigned('/sparcd-next-ana/keep.txt', 7200), 200);
  assert.equal(await presigned('/sparcd-next-ana/keep.txt', 7201), 403);
  assert.equal(await presigned(`/sparcd-next-ana/Media/${sha('big')}/IMG_0001.JPG`, 604800), 403);
});

test('pause and a new password take effect on the next refresh', async () => {
  await admin.setStatus('ben', 'paused');
  await gate.people.refresh();
  assert.equal((await call('GET', '/-/whoami', { who: 'ben' })).status, 403);
  await admin.setStatus('ben', 'active');
  const old = pw.ben;
  pw.ben = await admin.password('ben');
  await gate.people.refresh();
  assert.equal((await call('GET', '/-/whoami', { who: 'ben', password: old })).status, 403);
  assert.equal((await call('GET', '/-/whoami', { who: 'ben' })).status, 200);
  assert.deepEqual((await admin.list()).map((p) => p.code).sort(), ['ana', 'ben']);
});

// Below, cal is an admin, dee owns photos and ben is the lab member who tags them.
const DEP = 'juniper-draw_2026-11-17';
const CSV = 'text/csv; charset=utf-8';
const JSON_HEADERS = { 'content-type': 'application/json' };
const photos = Object.fromEntries(['open', 'hidden', 'later'].map((name) => [name, { body: Buffer.from(`photo ${name}`), id: sha(`photo ${name}`) }]));
const mediaRow = ({ id }, filePublic, dep = DEP) => `${id},${dep},t,Media/${id}/IMG.JPG,${filePublic}\n`;
const MEDIA = `mediaID,deploymentID,timestamp,filePath,filePublic\n${mediaRow(photos.open, true)}${mediaRow(photos.hidden, false, 'owl-canyon_2026-11-18')}`;
const DEPLOYMENTS = 'deploymentID,locationID,latitude,longitude,coordinateUncertainty,deploymentGroups\n'
  + `${DEP},juniper-draw,31.84213,-110.61942,,area:East\n`
  + 's-1,,31.8,-110.6,8000,share:k\n';
const json = async (...args) => {
  const res = await call(...args);
  return { status: res.status, value: JSON.parse(res.text), headers: res.headers };
};
const asAdmin = (method, path, value, headers = {}) =>
  json(method, path, { who: 'cal', ...(value !== undefined && { body: JSON.stringify(value) }), headers: { ...(value !== undefined && JSON_HEADERS), ...headers } });
const TAGS = 'observationID,deploymentID,mediaID\n';
/** A tags file with one row, on the public photo. */
const tagsRow = (id) => `${TAGS}${id},${DEP},${photos.open.id}\n`;
const putTags = (who, key, guard, body = TAGS, bucket = 'sparcd-next-dee') =>
  call('PUT', `/${bucket}/${key}`, { who, body, headers: { 'content-type': CSV, ...guard } });

test('the CLI makes an admin, and only one who is may manage people', async () => {
  pw.cal = await admin.add('cal', 'Cal');
  await admin.setAdmin('cal', true);
  await gate.people.refresh();
  assert.equal((await asAdmin('GET', '/-/whoami')).value.admin, true);
  for (const [method, path] of [['GET', '/-/admin/people'], ['POST', '/-/admin/people'], ['POST', '/-/admin/people/ana'],
    ['POST', '/-/admin/people/ana/password'], ['GET', '/-/admin/settings/lab.json'], ['PUT', '/-/admin/settings/lab.json']]) {
    const res = await json(method, path, { body: method === 'GET' ? undefined : '{}' });
    assert.equal(res.status, 403, path);
    assert.match(res.value.error, /not an admin/);
  }
  assert.equal((await call('GET', '/-/admin/people', { who: 'cal', password: 'a-b-c-d' })).status, 403);
  assert.deepEqual((await admin.list()).map((p) => [p.code, p.admin]), [['ana', false], ['ben', false], ['cal', true]]);
});

test('an admin adds, lists, renames, pauses and resumes people, at once', async () => {
  const added = await asAdmin('POST', '/-/admin/people', { code: 'dee', name: ' Dee ' });
  assert.equal(added.status, 200);
  pw.dee = added.value.password;
  assert.equal((await call('GET', '/-/whoami', { who: 'dee' })).status, 200);
  assert.equal((await asAdmin('POST', '/-/admin/people', { code: 'dee', name: 'Dee' })).status, 409);
  for (const body of [{ code: 'x', name: 'X' }, { code: 'gate', name: 'G' }, { code: 'fay' }, { code: 'fay', name: '' }, { code: 'fay', name: 7 },
    { code: ['fay'], name: 'F' }, { code: 'fay', name: 'F', admin: true }, [], null, 'x']) {
    assert.equal((await asAdmin('POST', '/-/admin/people', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await json('POST', '/-/admin/people', { who: 'cal', body: '{' })).status, 400);

  const people = (await asAdmin('GET', '/-/admin/people')).value;
  assert.deepEqual(people.map((p) => p.code), ['ana', 'ben', 'cal', 'dee']);
  const { createdAt, ...dee } = people[3];
  const none = { areas: [], sites: [], areaAccess: 'view', dataFrom: null, dataTo: null };
  assert.deepEqual(dee, { code: 'dee', name: 'Dee', status: 'active', admin: false, canUpload: true, ...none });
  assert.ok(Date.parse(createdAt));

  const paused = await asAdmin('POST', '/-/admin/people/dee', { name: 'Dee D', status: 'paused' });
  assert.deepEqual(paused.value, { code: 'dee', name: 'Dee D', status: 'paused', admin: false, canUpload: true, ...none, createdAt });
  assert.equal((await call('GET', '/-/whoami', { who: 'dee' })).status, 403);
  await asAdmin('POST', '/-/admin/people/dee', { status: 'active' });
  assert.equal((await call('GET', '/-/whoami', { who: 'dee' })).status, 200);

  const old = pw.dee;
  pw.dee = (await asAdmin('POST', '/-/admin/people/dee/password')).value.password;
  assert.equal((await call('GET', '/-/whoami', { who: 'dee', password: old })).status, 403);
  assert.equal((await call('GET', '/-/whoami', { who: 'dee' })).status, 200);

  for (const [path, body, status] of [
    ['dee', { status: 'gone' }, 400], ['dee', { name: ' ' }, 400], ['dee', { admin: true }, 400], ['dee', { wrappedSecret: 'x' }, 400],
    ['dee/password', { password: 'x' }, 400], ['zed', { name: 'Z' }, 404], ['zed/password', {}, 404], ['admin', { name: 'Z' }, 400],
  ]) assert.equal((await asAdmin('POST', `/-/admin/people/${path}`, body)).status, status, path);
  const huge = await asAdmin('POST', '/-/admin/people/dee', { name: 'x'.repeat(64 * 1024) });
  assert.equal(huge.status, 413);
});

test('an admin changes their own name and password, not their status, and no other admin', async () => {
  assert.equal((await asAdmin('POST', '/-/admin/people/cal', { status: 'paused' })).status, 400);
  assert.equal((await asAdmin('POST', '/-/admin/people/cal', { name: 'Cal C' })).value.name, 'Cal C');
  pw.cal = (await asAdmin('POST', '/-/admin/people/cal/password')).value.password;
  assert.equal((await asAdmin('GET', '/-/whoami')).value.name, 'Cal C');

  pw.eve = await admin.add('eve', 'Eve');
  await admin.setAdmin('eve', true);
  // The stored record decides, whether or not the gate has seen the change yet.
  for (const body of [{ name: 'E' }, { status: 'paused' }, {}]) assert.equal((await asAdmin('POST', '/-/admin/people/eve', body)).status, 403);
  assert.equal((await asAdmin('POST', '/-/admin/people/eve/password')).status, 403);
  await gate.people.refresh();
  assert.equal((await call('GET', '/-/whoami', { who: 'eve' })).status, 200);
  await admin.setAdmin('eve', false);
  assert.equal((await asAdmin('POST', '/-/admin/people/eve', { status: 'paused' })).status, 200);
});

test('add refuses a bucket that is there already, unless the CLI adopts it', async () => {
  await root.createBucket('sparcd-next-fay');
  const refused = await asAdmin('POST', '/-/admin/people', { code: 'fay', name: 'Fay' });
  assert.equal(refused.status, 409);
  assert.match(refused.value.error, /already exists/);
  await assert.rejects(admin.add('fay', 'Fay'), /adopt-bucket/);
  assert.equal((await admin.list()).some((p) => p.code === 'fay'), false);
  assert.match(await admin.add('fay', 'Fay', { adoptBucket: true }), /-/);
  await assert.rejects(admin.add('fay', 'Fay', { adoptBucket: true }), /fay already exists/);
  // The CLI wrote behind the gate's back; later tests count Fay in.
  await gate.people.refresh();
});

test('an admin reads and saves settings as the CLI does, guarded by the stored file', async () => {
  const path = (name) => `/-/admin/settings/${name}`;
  const put = (name, body, headers) => json('PUT', path(name), { who: 'cal', body, headers: { 'content-type': 'application/json', ...headers } });
  const SITES = 'locationID,locationName,latitude,longitude,deploymentGroups\njuniper-draw,Juniper Draw,31.84213,-110.61942,\n';

  assert.equal((await asAdmin('GET', path('sites.csv'))).status, 404);
  for (const headers of [{}, { 'if-match': '*' }, { 'if-match': '"*"' }, { 'if-match': '"a", "b"' }, { 'if-match': '"a"', 'if-none-match': '*' }, { 'if-none-match': '"a"' }]) {
    assert.equal((await put('sites.csv', SITES, headers)).status, 400, JSON.stringify(headers));
  }
  const created = await put('sites.csv', SITES, { 'if-none-match': '*' });
  assert.equal(created.status, 200);
  assert.equal((await put('sites.csv', SITES, { 'if-none-match': '*' })).status, 412);
  const got = await call('GET', path('sites.csv'), { who: 'cal' });
  assert.equal(got.text, SITES);
  assert.equal(got.headers.get('content-type'), CSV);
  assert.equal(got.headers.get('etag'), created.headers.get('etag'));

  const lab = await call('GET', path('lab.json'), { who: 'cal' });
  const tag = lab.headers.get('etag');
  assert.equal((await put('lab.json', '{"labTagging":"yes"}', { 'if-match': tag })).status, 400);
  assert.equal((await put('lab.json', '{"title":"t","sitePositionDecimals":1}', { 'if-match': '"0123456789abcdef0123456789abcdef"' })).status, 412);
  const saved = await put('lab.json', '{"title":"t","sitePositionDecimals":1}', { 'if-match': tag });
  assert.equal(saved.status, 200);
  assert.equal((await put('lab.json', '{"title":"t"}', { 'if-match': tag })).status, 412);
  // People read the rounded list; the exact one stays with admins.
  assert.match((await call('GET', '/sparcd-next-settings/sites.csv')).text, /juniper-draw,Juniper Draw,31\.8,-110\.6,8000,/);
  assert.equal((await call('GET', path('sites.csv'), { who: 'cal' })).headers.get('etag'), created.headers.get('etag'));
  assert.equal((await call('GET', '/sparcd-next-settings/access/sites.csv', { who: 'cal' })).status, 403);
  assert.equal((await put('lab.json', ' '.repeat(1024 * 1024 + 1), { 'if-match': tag })).status, 413);
  assert.equal((await put('access%2Fpeople%2Fana.json', '{}', { 'if-none-match': '*' })).status, 404);
});

test('with lab tagging off, only an admin reads another bucket, as stored, and tags there', async () => {
  for (const { id, body } of Object.values(photos)) {
    for (const name of ['thumb.jpg', 'view.jpg', 'IMG.JPG']) {
      await call('PUT', `/sparcd-next-dee/Media/${id}/${name}`, { who: 'dee', body, headers: { 'content-type': 'image/jpeg', 'if-none-match': '*' } });
    }
  }
  for (const [key, body] of [['media.csv', MEDIA], ['deployments.csv', DEPLOYMENTS], ['observations.csv', 'observationID,deploymentID,mediaID\n'], ['shares.json', '{"shares":[]}']]) {
    assert.equal((await call('PUT', `/sparcd-next-dee/${key}`, { who: 'dee', body, headers: { 'content-type': CSV } })).status, 200);
  }
  assert.deepEqual((await json('GET', '/-/lab', { who: 'ben' })).value, { tagging: false, people: [] });
  const forAdmin = (await asAdmin('GET', '/-/lab')).value;
  assert.equal(forAdmin.tagging, true);
  // Paused ones too, by name, without the admin's own.
  assert.deepEqual(forAdmin.people.map((p) => p.name), ['Ana', 'Ben', 'Dee D', 'Eve', 'Fay']);
  assert.deepEqual(forAdmin.people[2], { code: 'dee', name: 'Dee D', bucket: 'sparcd-next-dee' });

  for (const key of ['media.csv', 'deployments.csv', 'shares.json', `Media/${photos.hidden.id}/IMG.JPG`]) {
    assert.equal((await call('GET', `/sparcd-next-dee/${key}`, { who: 'cal' })).status, 200, key);
    assert.equal((await call('GET', `/sparcd-next-dee/${key}`, { who: 'ben' })).status, 403, key);
  }
  assert.equal((await call('GET', '/sparcd-next-dee/deployments.csv', { who: 'cal' })).text, DEPLOYMENTS);
  assert.equal((await call('GET', '/sparcd-next-dee?list-type=2', { who: 'cal' })).status, 200);
  assert.equal((await call('HEAD', '/sparcd-next-dee', { who: 'cal' })).status, 200);
  assert.equal((await call('GET', '/lab-canary?list-type=2', { who: 'cal' })).status, 403);
  assert.equal((await call('GET', '/sparcd-next-zed?list-type=2', { who: 'cal' })).status, 403);
  for (const key of ['media.csv', 'x.txt']) assert.equal((await call('PUT', `/sparcd-next-dee/${key}`, { who: 'cal', body: 'x' })).status, 403, key);
  assert.equal((await call('DELETE', '/sparcd-next-dee/media.csv', { who: 'cal' })).status, 403);
  const thumb = `/sparcd-next-dee/Media/${photos.open.id}/thumb.jpg`;
  assert.equal(await presigned(thumb, 7200, 'cal'), 200);
  assert.equal(await presigned(thumb, 7201, 'cal'), 403);
  assert.equal((await putTags('ben', `tags/${DEP}/ben.csv`, { 'if-none-match': '*' })).status, 403);
  assert.equal((await putTags('cal', `tags/${DEP}/cal.csv`, { 'if-none-match': '*' })).status, 200);
  assert.equal((await putTags('cal', `tags/${DEP}/ben.csv`, { 'if-none-match': '*' })).status, 403);
});

test('with lab tagging on, a lab member reads what is theirs to tag, and nothing else', async () => {
  const lab = await call('GET', '/-/admin/settings/lab.json', { who: 'cal' });
  const on = await json('PUT', '/-/admin/settings/lab.json', {
    who: 'cal', body: '{"title":"t","sitePositionDecimals":1,"labTagging":true}', headers: { ...JSON_HEADERS, 'if-match': lab.headers.get('etag') },
  });
  assert.equal(on.status, 200);
  const seen = (await json('GET', '/-/lab', { who: 'ben' })).value;
  assert.equal(seen.tagging, true);
  assert.deepEqual(seen.people.map((p) => p.code), ['ana', 'cal', 'dee', 'fay']);

  const get = (key, method = 'GET') => call(method, `/sparcd-next-dee/${key}`, { who: 'ben' });
  for (const key of ['media.csv', 'observations.csv']) assert.equal((await get(key)).status, 200, key);
  assert.equal((await get('media.csv', 'HEAD')).status, 200);
  const deployments = await get('deployments.csv');
  assert.equal(deployments.status, 200);
  assert.match(deployments.headers.get('etag'), /^"[0-9a-f]{32}"$/);
  assert.equal(deployments.headers.get('cache-control'), 'no-store');
  assert.match(deployments.text, new RegExp(`^${DEP},juniper-draw,,31\\.8,-110\\.6,8000,`, 'm'));
  assert.equal(/31\.84213|share:/.test(deployments.text), false);
  assert.equal((await get('deployments.csv', 'HEAD')).status, 403);
  assert.equal(await presigned('/sparcd-next-dee/deployments.csv', 60, 'ben'), 403);

  for (const name of ['thumb.jpg', 'view.jpg', 'IMG.JPG']) {
    const photo = `/sparcd-next-dee/Media/${photos.open.id}/${name}`;
    assert.equal((await get(`Media/${photos.open.id}/${name}`)).status, 200, name);
    assert.equal(await presigned(photo, 7200, 'ben'), 200, name);
    assert.equal(await presigned(photo, 604800, 'ben'), 403, name);
    for (const { id } of [photos.hidden, photos.later]) assert.equal((await get(`Media/${id}/${name}`)).status, 403, name);
  }
  for (const key of ['shares.json', 'datapackage.json', `Media/${photos.open.id}/other.jpg`, 'shared%2Fx', `Media/${photos.open.id}/..%2F${photos.hidden.id}/thumb.jpg`,
    `Media/${photos.open.id}%2F..%2F${photos.hidden.id}%2Fthumb.jpg`, `tags%2F..%2Fshares.json`, '%73hares.json', `Media/${photos.open.id}/%252e%252e/x`]) {
    assert.equal((await get(key)).status, 403, key);
  }
  for (const prefix of ['tags/', `tags/${DEP}/`]) assert.equal((await call('GET', `/sparcd-next-dee?list-type=2&prefix=${prefix}`, { who: 'ben' })).status, 200);
  for (const query of ['list-type=2', 'list-type=2&prefix=', 'list-type=2&prefix=tags', 'list-type=2&prefix=Media/', 'list-type=2&prefix=tags/&location=', 'location=', 'list-type=2&prefix=tags/&prefix=']) {
    assert.equal((await call('GET', `/sparcd-next-dee?${query}`, { who: 'ben' })).status, 403, query);
  }
  assert.equal((await call('HEAD', '/sparcd-next-dee', { who: 'ben' })).status, 403);
  // Eve is paused: her bucket is out, and so is she.
  assert.equal((await call('GET', '/sparcd-next-eve/media.csv', { who: 'ben' })).status, 403);
  assert.equal((await call('GET', '/sparcd-next-dee/media.csv', { who: 'eve' })).status, 403);
  assert.equal((await call('GET', '/sparcd-next-settings/access/people/ana.json', { who: 'ben' })).status, 403);
});

test('a photo uploaded a moment ago is there for others at once, and one tagged Human is gone', async () => {
  const thumb = (photo) => call('GET', `/sparcd-next-dee/Media/${photo.id}/thumb.jpg`, { who: 'ben' });
  const save = (body) => call('PUT', '/sparcd-next-dee/media.csv', { who: 'dee', body, headers: { 'content-type': CSV } });
  assert.equal((await thumb(photos.later)).status, 403);
  await save(MEDIA + mediaRow(photos.later, true));
  assert.equal((await thumb(photos.later)).status, 200);
  await save(MEDIA + mediaRow(photos.later, false));
  assert.equal((await thumb(photos.later)).status, 403);
});

test("a lab member's own tags file, and a lost update is a 412", async () => {
  const key = `tags/${DEP}/ben.csv`;
  for (const guard of [{}, { 'if-match': '"a"', 'if-none-match': '*' }]) assert.equal((await putTags('ben', key, guard)).status, 403);
  assert.equal((await putTags('ben', key, { 'if-match': '*' })).status, 403);
  assert.equal((await putTags('ben', key, { 'if-none-match': '*' })).status, 200);
  assert.equal((await putTags('ben', key, { 'if-none-match': '*' })).status, 412);
  const first = (await call('GET', `/sparcd-next-dee/${key}`, { who: 'ben' })).headers.get('etag');
  assert.equal((await putTags('ben', key, { 'if-match': first }, tagsRow('x'))).status, 200);
  assert.equal((await putTags('ben', key, { 'if-match': first }, tagsRow('y'))).status, 412);
  assert.equal((await call('GET', `/sparcd-next-dee/${key}`, { who: 'dee' })).text, tagsRow('x'));
  // Listed as stored to its writer; to anyone else, who is served it filtered, a key alone.
  assert.match((await call('GET', '/sparcd-next-dee?list-type=2&prefix=tags/', { who: 'ben' })).text, new RegExp(`<Key>${key}</Key><LastModified>`));
  assert.match((await call('GET', '/sparcd-next-dee?list-type=2&prefix=tags/', { who: 'ana' })).text, new RegExp(`<Key>${key}</Key><StorageClass>`));
  assert.equal((await call('GET', '/sparcd-next-dee?list-type=2&prefix=tags/&delimiter=/', { who: 'ana' })).status, 403);

  for (const [who, path] of [['ben', `tags/${DEP}/ana.csv`], ['ben', 'tags/owl-canyon_2026-11-18/ben.csv'], ['ben', 'tags/nowhere_2026-11-18/ben.csv'],
    ['ben', 'observations.csv'], ['ben', `tags/${DEP}%2F..%2F..%2Fben.csv`], ['cal', `tags/${DEP}/ben.csv`]]) {
    assert.equal((await putTags(who, path, { 'if-none-match': '*' })).status, 403, `${who} ${path}`);
  }
  assert.equal((await putTags('ben', `tags/${DEP}/ben.csv`, { 'if-none-match': '*' }, 'x', 'sparcd-next-eve')).status, 403);
  assert.equal((await putTags('ben', `tags/${DEP}/ben.csv`, { 'if-none-match': '*' }, 'x', 'sparcd-next-settings')).status, 403);
  assert.equal((await call('PUT', `/sparcd-next-dee/tags/${DEP}/ben.csv`, { who: 'ben', body: 'x', headers: { 'content-type': 'text/plain', 'if-none-match': '*' } })).status, 403);
});

test('turned off, lab tagging ends at once', async () => {
  const lab = await call('GET', '/-/admin/settings/lab.json', { who: 'cal' });
  await json('PUT', '/-/admin/settings/lab.json', { who: 'cal', body: '{"title":"t"}', headers: { ...JSON_HEADERS, 'if-match': lab.headers.get('etag') } });
  assert.equal((await call('GET', '/sparcd-next-dee/observations.csv', { who: 'ben' })).status, 403);
  assert.deepEqual((await json('GET', '/-/lab', { who: 'ben' })).value, { tagging: false, people: [] });
});

test('with share links kept to admins, a volunteer makes none, links made before still take tags back', async () => {
  const id = 'k'.repeat(26);
  await root.put('sparcd-next-dee', 'shares.json', JSON.stringify({ shares: [{ id, expiresAt: '2099-01-01T00:00:00Z' }] }), { contentType: 'application/json' });
  const saveLab = async (body) => {
    const lab = await call('GET', '/-/admin/settings/lab.json', { who: 'cal' });
    return json('PUT', '/-/admin/settings/lab.json', { who: 'cal', body, headers: { ...JSON_HEADERS, 'if-match': lab.headers.get('etag') } });
  };
  assert.equal((await saveLab('{"title":"t","shareLinks":"admins"}')).status, 200);
  assert.equal((await json('GET', '/-/whoami', { who: 'dee' })).value.canShare, false);
  assert.equal((await asAdmin('GET', '/-/whoami')).value.canShare, true);
  for (const key of ['shares.json', `shared/${id}/datapackage.json`]) {
    assert.equal((await call('PUT', `/sparcd-next-dee/${key}`, { who: 'dee', body: '{}', headers: JSON_HEADERS })).status, 403, key);
    assert.equal((await call('PUT', `/sparcd-next-cal/${key}`, { who: 'cal', body: '{}', headers: JSON_HEADERS })).status, 200, key);
  }
  assert.equal((await putTags('ben', `shared/${id}/tags/ben.csv`, {})).status, 200);
  assert.equal((await call('GET', `/sparcd-next-dee/shared/${id}/tags/ben.csv`, { who: 'dee' })).text, TAGS);
  assert.equal((await saveLab('{"title":"t"}')).status, 200);
});

test('with lab tagging off, a person with an area reads and tags only that area, with ETags and 304', async () => {
  const sites = await call('GET', '/-/admin/settings/sites.csv', { who: 'cal' });
  const EAST = 'locationID,locationName,latitude,longitude,deploymentGroups\njuniper-draw,Juniper Draw,31.84213,-110.61942,area:East\n';
  const SITES = `${EAST}test-hollow,Test Hollow,10.5,-20.5,area:North\n`;
  assert.equal((await json('PUT', '/-/admin/settings/sites.csv', { who: 'cal', body: SITES, headers: { 'content-type': CSV, 'if-match': sites.headers.get('etag') } })).status, 200);
  assert.equal((await asAdmin('POST', '/-/admin/people/ben', { areas: ['West'] })).status, 400);
  const set = await asAdmin('POST', '/-/admin/people/ben', { areas: ['East'], areaAccess: 'tag' });
  assert.deepEqual([set.status, set.value.areas, set.value.areaAccess, set.value.canUpload], [200, ['East'], 'tag', true]);
  const who = (await json('GET', '/-/whoami', { who: 'ben' })).value;
  assert.deepEqual([who.canUpload, who.areas, who.areaAccess], [true, ['East'], 'tag']);
  assert.deepEqual((await json('GET', '/-/lab', { who: 'ben' })).value, { tagging: true, people: [{ code: 'dee', name: 'Dee D', bucket: 'sparcd-next-dee' }] });

  for (const key of ['media.csv', 'deployments.csv', 'observations.csv']) {
    const got = await call('GET', `/sparcd-next-dee/${key}`, { who: 'ben' });
    assert.equal(got.status, 200, key);
    const etag = got.headers.get('etag');
    assert.match(etag, /^"[0-9a-f]{32}"$/, key);
    const again = await call('GET', `/sparcd-next-dee/${key}`, { who: 'ben', headers: { 'if-none-match': etag } });
    assert.deepEqual([again.status, again.headers.get('etag'), again.text], [304, etag, ''], key);
    // The tag as read through Caddy's compression.
    const gzip = await call('GET', `/sparcd-next-dee/${key}`, { who: 'ben', headers: { 'if-none-match': etag.replace(/"$/, '-gzip"') } });
    assert.deepEqual([gzip.status, gzip.headers.get('etag')], [304, etag], key);
    assert.equal((await call('GET', `/sparcd-next-dee/${key}`, { who: 'ben', headers: { 'if-none-match': '"0123"' } })).status, 200, key);
    if (key === 'deployments.csv') continue;
    const head = await call('HEAD', `/sparcd-next-dee/${key}`, { who: 'ben' });
    assert.deepEqual([head.status, head.headers.get('etag'), head.headers.get('content-length')], [200, etag, String(Buffer.byteLength(got.text))], key);
    assert.equal((await call('HEAD', `/sparcd-next-dee/${key}`, { who: 'ben', headers: { 'if-none-match': etag } })).status, 304, key);
  }
  const media = (await call('GET', '/sparcd-next-dee/media.csv', { who: 'ben' })).text;
  assert.equal(media, `mediaID,deploymentID,timestamp,filePath,filePublic\n${mediaRow(photos.open, true)}`);
  assert.equal((await call('HEAD', '/sparcd-next-dee/media.csv', { who: 'ben' })).status, 200);
  assert.match((await call('GET', '/sparcd-next-dee/deployments.csv', { who: 'ben' })).text, new RegExp(`^${DEP},juniper-draw,,31.84213,`, 'm'));
  assert.equal((await call('GET', `/sparcd-next-dee/Media/${photos.open.id}/thumb.jpg`, { who: 'ben' })).status, 200);
  assert.match((await call('GET', '/sparcd-next-dee?list-type=2&prefix=tags/', { who: 'ben' })).text, new RegExp(`<Key>tags/${DEP}/ben.csv</Key>`));
  const tags = (await call('GET', `/sparcd-next-dee/tags/${DEP}/ben.csv`, { who: 'ben' })).headers.get('etag');
  assert.equal((await putTags('ben', `tags/${DEP}/ben.csv`, { 'if-match': tags }, tagsRow('z'))).status, 200);

  // Out of view, then back: the same uploads in view are the same file.
  const before = (await call('GET', '/sparcd-next-dee/media.csv', { who: 'ben' })).headers.get('etag');
  await asAdmin('POST', '/-/admin/people/ben', { areas: [], areaAccess: 'view' });
  assert.equal((await call('GET', '/sparcd-next-dee/media.csv', { who: 'ben' })).status, 403);
  assert.deepEqual((await json('GET', '/-/lab', { who: 'ben' })).value, { tagging: false, people: [] });
  await asAdmin('POST', '/-/admin/people/ben', { areas: ['East'], canUpload: false });
  assert.equal((await call('GET', '/sparcd-next-dee/media.csv', { who: 'ben', headers: { 'if-none-match': before } })).status, 304);
  assert.equal((await putTags('ben', `tags/${DEP}/ben.csv`, { 'if-none-match': '*' })).status, 403);
  assert.equal((await call('PUT', '/sparcd-next-ben/media.csv', { who: 'ben', body: 'x', headers: { 'content-type': CSV } })).status, 403);
  assert.equal((await json('GET', '/-/whoami', { who: 'ben' })).value.canUpload, false);
  // A login that only views reads the sites of its areas, and lists sites.csv without the whole list's size or tag.
  const viewed = await call('GET', '/sparcd-next-settings/sites.csv', { who: 'ben' });
  assert.deepEqual([viewed.status, viewed.text], [200, EAST]);
  assert.match(viewed.headers.get('etag'), /^"[0-9a-f]{32}"$/);
  assert.equal((await call('GET', '/sparcd-next-settings/sites.csv', { who: 'ben', headers: { 'if-none-match': viewed.headers.get('etag') } })).status, 304);
  assert.equal((await call('GET', '/sparcd-next-settings/sites.csv', { who: 'dee' })).text, SITES);
  assert.match((await call('GET', '/sparcd-next-settings?list-type=2', { who: 'ben' })).text, /<Key>sites\.csv<\/Key><StorageClass>/);
  assert.match((await call('GET', '/sparcd-next-settings?list-type=2', { who: 'dee' })).text, /<Key>sites\.csv<\/Key><LastModified>/);
  // Of the rest of the settings bucket it reads lab.json and species.json, and nothing else, listed or not.
  await root.put('sparcd-next-settings', 'notes/readme.txt', 'lab notes', { contentType: 'text/plain' });
  assert.equal((await call('GET', '/sparcd-next-settings/lab.json', { who: 'ben' })).status, 200);
  assert.equal((await call('HEAD', '/sparcd-next-settings/notes/readme.txt', { who: 'ben' })).status, 403);
  assert.equal((await call('GET', '/sparcd-next-settings/notes/readme.txt', { who: 'dee' })).status, 200);
  assert.equal((await call('GET', '/sparcd-next-settings?list-type=2&delimiter=/', { who: 'ben' })).text.includes('notes'), false);
  assert.match((await call('GET', '/sparcd-next-settings?list-type=2&delimiter=/', { who: 'dee' })).text, /<Prefix>notes\/<\/Prefix>/);
  // Its listings are one page each, with no continuation token, which could stand for a key it can't read.
  const listed = async (query, who = 'ben') => {
    const { text } = await call('GET', `/sparcd-next-settings?list-type=2${query}`, { who });
    return [[...text.matchAll(/<(?:Key|Prefix)>([^<]+)</g)].map((m) => m[1]), /<IsTruncated>true/.test(text),
      text.includes('ContinuationToken'), Number(/<MaxKeys>(\d+)/.exec(text)[1])];
  };
  assert.deepEqual(await listed('&max-keys=1'), [['lab.json'], true, false, 1]);
  assert.deepEqual(await listed('&start-after=lab.json'), [['sites.csv'], false, false, 1000]);
  assert.deepEqual(await listed('&max-keys=0'), [[], false, false, 0]);
  // Everyone else's: start-after holds for keys and folders alike, and MaxKeys is the limit the page used.
  assert.deepEqual(await listed('&delimiter=/&start-after=lab.json', 'dee'), [['sites.csv', 'notes/'], false, false, 1000]);
  assert.deepEqual(await listed('&delimiter=/&start-after=notes/', 'dee'), [['sites.csv'], false, false, 1000]);
  assert.deepEqual(await listed('&max-keys=1', 'dee'), [['lab.json'], true, true, 1]);
  assert.deepEqual(await listed('&max-keys=0', 'dee'), [[], false, false, 0]);
  assert.deepEqual(await listed('&max-keys=5000', 'dee'), [['lab.json', 'notes/readme.txt', 'sites.csv'], false, false, 1000]);
  // Share links are open to everyone again, and still not to a login that can't upload.
  assert.equal((await json('GET', '/-/whoami', { who: 'ben' })).value.canShare, false);
  assert.equal((await json('GET', '/-/whoami', { who: 'dee' })).value.canShare, true);
  assert.equal((await call('PUT', '/sparcd-next-ben/shares.json', { who: 'ben', body: '{}', headers: JSON_HEADERS })).status, 403);
});

test('a person wiped from storage comes back from the hourly copy, which no login can read', async () => {
  pw.gus = await admin.add('gus', 'Gus');
  const files = {
    'deployments.csv': `deploymentID,locationID\n${DEP},juniper-draw\n`,
    'media.csv': `mediaID,deploymentID\nm1,${DEP}\n`,
    'observations.csv': `observationID,deploymentID,mediaID\no1,${DEP},m1\n`,
    'datapackage.json': '{"name":"gus"}',
    [`tags/${DEP}/ben.csv`]: 'observationID\n',
  };
  for (const [key, text] of Object.entries(files)) await root.put('sparcd-next-gus', key, text, { contentType: CSV });
  await root.put('sparcd-next-gus', 'Media/aa/IMG_1.JPG', 'photo', { contentType: 'image/jpeg' });
  const said = [];
  const run = async () => {
    said.length = 0;
    await backups.run((line) => said.push(line));
    return said.filter((line) => /^(PROBLEM: )?gus\b/.test(line));
  };
  const [copied, ...more] = await run();
  assert.match(copied, /^gus\t\S+\t5 files\t1 photo\t1 tag row$/);
  assert.deepEqual(more, []);
  assert.deepEqual(await run(), [], 'nothing changed');

  const copies = await root.listAll('sparcd-next-backups', 'sets/gus/');
  assert.equal(copies.length, 1);
  const at = copies[0].key.slice('sets/gus/'.length, -'.json'.length);
  for (const who of ['gus', 'cal']) {
    assert.equal((await call('GET', `/sparcd-next-backups/${copies[0].key}`, { who })).status, 403, who);
    assert.equal((await call('GET', '/sparcd-next-backups?list-type=2', { who })).status, 403, who);
  }

  for (const { key } of await root.listAll('sparcd-next-gus', '')) await root.send(root.url('sparcd-next-gus', key), { method: 'DELETE' });
  await root.send(root.url('sparcd-next-gus'), { method: 'DELETE' });
  await root.send(root.url('sparcd-next-settings', 'access/people/gus.json'), { method: 'DELETE' });
  await gate.people.refresh();
  assert.equal((await call('GET', '/-/whoami', { who: 'gus' })).status, 403);

  await backups.restore('gus', at, backups.stored, (line) => said.push(line));
  await gate.people.refresh();
  for (const [key, text] of Object.entries(files)) {
    const got = await call('GET', `/sparcd-next-gus/${key}`, { who: 'gus' });
    assert.deepEqual([got.status, got.text, got.headers.get('content-type')], [200, text, CSV], key);
  }
});
