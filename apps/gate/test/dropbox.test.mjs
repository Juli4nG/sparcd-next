import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';

import { loadMasterKey, wrapSecret } from '../people.mjs';
import { createGate } from '../server.mjs';
import { TAGS_MAX_BYTES } from '../dropbox.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const LIVE = 'a'.repeat(26);
const EXPIRED = 'b'.repeat(26);
const UNKNOWN = 'c'.repeat(26);
const DAY = 86_400_000;
const CSV = 'text/csv; charset=utf-8';
const MiB = 1024 * 1024;

test('a helper may drop their own tags file into a live share, and nothing else', async (t) => {
  const masterKey = Buffer.alloc(32, 9).toString('base64');
  const secrets = { ana: 'maple-river-stone-cloud', ben: 'oak-lake-fern-hill', kim: 'pine-moss-reed-dune' };
  const master = await loadMasterKey(masterKey);
  const live = (id = LIVE) => ({ id, expiresAt: new Date(Date.now() + DAY).toISOString() });
  const valid = JSON.stringify({ shares: [live(), { id: EXPIRED, expiresAt: new Date(Date.now() - DAY).toISOString() }] });
  // Owners other than Ana, each with a shares.json that must refuse every drop.
  const people = {
    ana: { status: 'active', wrappedSecret: await wrapSecret(master, secrets.ana) },
    ben: { status: 'active', wrappedSecret: await wrapSecret(master, secrets.ben) },
    kim: { status: 'active', admin: true, wrappedSecret: await wrapSecret(master, secrets.kim) },
    fay: { status: 'paused' },
    cal: { status: 'active' },
    ivy: { status: 'active' },
    dee: { status: 'active' },
    eve: { status: 'active' },
    gus: { status: 'active' },
    hal: { status: 'active' },
  };
  const sharesOf = {
    ana: valid,
    fay: valid,
    zed: valid,
    ivy: valid.padEnd(MiB + 1, ' '),
    dee: '{"shares": [',
    eve: JSON.stringify({ shares: [{ ...live(), expiresAt: 'next week' }] }),
    gus: JSON.stringify({ shares: live() }),
    hal: JSON.stringify({ shares: [live(), { ...live(), id: 7 }] }),
  };
  const stored = new Map();
  const reads = new Map();
  let lastPut = null;
  let endless = null;
  const upstream = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.searchParams.get('prefix') === 'access/people/') {
      return res.end(Object.keys(people).map((c) => `<Contents><Key>access/people/${c}.json</Key><ETag>${c}</ETag></Contents>`).join(''));
    }
    const person = /\/access\/people\/(\w+)\.json$/.exec(url.pathname)?.[1];
    if (person) return res.end(JSON.stringify(people[person]));
    // Share links are kept to admins throughout: helpers' tags still come back.
    if (url.pathname === '/sparcd-next-settings/lab.json') return res.end('{"title":"t","shareLinks":"admins"}');
    const owner = /^\/sparcd-next-(\w+)\/shares\.json$/.exec(url.pathname)?.[1];
    if (owner && req.method === 'GET') {
      reads.set(owner, (reads.get(owner) ?? 0) + 1);
      if (owner !== 'cal') return res.end(sharesOf[owner]);
      // Never ends: only the cap stops the read.
      endless = { sent: 0, closed: false };
      res.on('close', () => { endless.closed = true; });
      const more = () => {
        while (!res.destroyed && res.write(' '.repeat(64 * 1024))) endless.sent += 64 * 1024;
      };
      res.write('{"shares": [');
      res.on('drain', more);
      return more();
    }
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      return req.on('end', () => {
        stored.set(url.pathname, Buffer.concat(chunks).toString());
        lastPut = req.headers;
        res.end();
      });
    }
    res.writeHead(200, { 'content-type': 'text/csv' });
    return res.end('observationID\n');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    upstream.closeAllConnections();
    upstream.close(resolve);
  }));
  // fetch sends the Host it dials, so the gate has to know its port before it listens.
  const port = await new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  const gate = await createGate({
    accessKeyId: 'root', secretAccessKey: 'root-secret', masterKey, dataKey: 'none',
    upstream: `http://127.0.0.1:${upstream.address().port}`, allowedHosts: `127.0.0.1:${port}`, log: () => {},
  });
  t.after(() => gate.close());
  await gate.listen(port);

  const client = (who) => new AwsClient({ accessKeyId: who, secretAccessKey: secrets[who], service: 's3', region: 'us-east-1' });
  const call = async (who, method, path, { body, type = CSV, headers = {} } = {}) => {
    const res = await client(who).fetch(`${origin}${path}`, {
      method,
      body,
      headers: { 'x-amz-content-sha256': sha(body ?? ''), ...(body !== undefined && { 'content-type': type }), ...headers },
      // As the apps sign: the gate takes a content type only when it is signed.
      aws: { allHeaders: true },
    });
    return { status: res.status, text: await res.text() };
  };
  const BODY = 'observationID,mediaID\nx-ben-1,y\n';
  const put = (who, path, body = BODY, type, headers) => call(who, 'PUT', path, { body, type, headers });
  const drop = `/sparcd-next-ana/shared/${LIVE}/tags/ben.csv`;
  const dropInto = (owner) => `/sparcd-next-${owner}/shared/${LIVE}/tags/ben.csv`;

  await t.test('the helper writes, and writes again, their own file in a live share', async () => {
    assert.equal((await put('ben', drop)).status, 200);
    assert.equal((await put('ben', drop, 'observationID\n')).status, 200);
    assert.equal(stored.get(drop), 'observationID\n');
  });

  await t.test('a body of exactly 20 MiB passes; one byte more is refused, counted in bytes', async () => {
    assert.equal((await put('ben', drop, 'x'.repeat(TAGS_MAX_BYTES))).status, 200);
    const over = await put('ben', drop, 'é'.repeat(TAGS_MAX_BYTES / 2 + 1));
    assert.equal(over.status, 403);
    assert.match(over.text, /at most 20 MiB/);
  });

  await t.test('a declared length over 20 MiB is refused before the body is read', async () => {
    const signed = await client('ben').sign(`${origin}${drop}`, {
      method: 'PUT', headers: { 'x-amz-content-sha256': sha(''), 'content-type': CSV }, aws: { allHeaders: true },
    });
    const { status, text } = await new Promise((resolve, reject) => {
      const req = request(`${origin}${drop}`, {
        method: 'PUT',
        headers: { ...Object.fromEntries(signed.headers), 'content-length': String(TAGS_MAX_BYTES + 1) },
      }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          resolve({ status: res.statusCode, text: body });
          req.destroy();
        });
      });
      req.on('error', reject);
      // Headers only: no byte of the body is ever sent.
      req.flushHeaders();
    });
    assert.equal(status, 403);
    assert.match(text, /at most 20 MiB/);
  });

  await t.test('every other PUT into the owner bucket is refused', async () => {
    for (const [path, why, type] of [
      [`/sparcd-next-ana/shared/${EXPIRED}/tags/ben.csv`, /no live share/],
      [`/sparcd-next-ana/shared/${UNKNOWN}/tags/ben.csv`, /no live share/],
      [`/sparcd-next-ana/shared/${LIVE}/tags/ana.csv`, /only your own tags/],
      [drop, /text\/csv; charset=utf-8/, 'text/plain'],
      [`${drop}?x-id=PutObject`, /takes no query/],
      [`/sparcd-next-ana/shared/${LIVE}/tags/ben.json`, /not your bucket/],
      [`/sparcd-next-ana/shared/${LIVE}/tags/x/ben.csv`, /not your bucket/],
      [`/sparcd-next-ana/shared/${LIVE}/datapackage.json`, /not your bucket/],
      [`/sparcd-next-ana/shared/${LIVE}/observations.csv`, /not your bucket/],
      ['/sparcd-next-ana/observations.csv', /not your bucket/],
      [`/sparcd-next-gate/shared/${LIVE}/tags/ben.csv`, /not your bucket/],
      [`/sparcd-next-settings/shared/${LIVE}/tags/ben.csv`, /read-only/],
    ]) {
      const res = await put('ben', path, undefined, type);
      assert.equal(res.status, 403, path);
      assert.match(res.text, why, path);
    }
  });

  await t.test('a signed header that would change how the file is stored is refused', async () => {
    const before = stored.get(drop);
    for (const [name, value] of [
      ['content-encoding', 'gzip'],
      ['content-disposition', 'attachment; filename="x.html"'],
      ['content-language', 'en'],
      ['cache-control', 'max-age=31536000'],
      ['expires', 'Thu, 01 Jan 2099 00:00:00 GMT'],
      ['x-amz-meta-note', 'hi'],
      ['if-match', '"abc"'],
      ['if-none-match', '*'],
      ['x-amz-acl', 'public-read'],
      ['x-amz-storage-class', 'GLACIER'],
      ['x-amz-server-side-encryption', 'AES256'],
      ['x-amz-server-side-encryption-customer-algorithm', 'AES256'],
    ]) {
      const res = await put('ben', drop, 'observationID\nchanged\n', undefined, { [name]: value });
      assert.equal(res.status, 403, name);
      assert.match(res.text, new RegExp(name), name);
    }
    assert.equal(stored.get(drop), before);
  });

  await t.test("a browser's own unsigned headers pass, and only type, length and hash go upstream", async () => {
    const signed = await client('ben').sign(`${origin}${drop}`, {
      method: 'PUT', body: BODY, headers: { 'x-amz-content-sha256': sha(BODY), 'content-type': CSV }, aws: { allHeaders: true },
    });
    const headers = new Headers(signed.headers);
    for (const [name, value] of [['cache-control', 'no-cache'], ['content-encoding', 'gzip'], ['origin', origin], ['accept', '*/*']]) headers.set(name, value);
    const res = await fetch(signed.url, { method: 'PUT', headers, body: BODY });
    assert.equal(res.status, 200);
    assert.equal(lastPut['content-type'], CSV);
    assert.equal(lastPut['content-length'], String(BODY.length));
    assert.equal(lastPut['x-amz-content-sha256'], sha(BODY));
    for (const name of ['cache-control', 'content-encoding', 'origin']) assert.equal(lastPut[name], undefined, name);
  });

  await t.test('an unknown or paused owner is refused without reading their shares.json', async () => {
    for (const owner of ['zed', 'fay']) {
      const res = await put('ben', dropInto(owner));
      assert.equal(res.status, 403, owner);
      assert.match(res.text, /no active person has that bucket/, owner);
      assert.equal(reads.get(owner), undefined, owner);
    }
  });

  await t.test('a shares.json over 1 MiB, unparsable or of the wrong shape refuses every drop', async () => {
    for (const owner of ['cal', 'ivy', 'dee', 'eve', 'gus', 'hal']) {
      const res = await put('ben', dropInto(owner));
      assert.equal(res.status, 403, owner);
      assert.match(res.text, /shares\.json in that bucket is unusable/, owner);
    }
    // The endless file was cut off near the cap, not read to the end.
    for (let i = 0; i < 200 && !endless.closed; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(endless.closed);
    assert.ok(endless.sent < 16 * MiB, `${endless.sent} bytes sent`);
    // A refusal is cached like a good read.
    await put('ben', dropInto('dee'));
    assert.equal(reads.get('dee'), 1);
  });

  await t.test('the helper cannot read, check or list the drop box', async () => {
    for (const method of ['GET', 'HEAD']) assert.equal((await call('ben', method, drop)).status, 403, method);
    assert.equal((await call('ben', 'GET', '/sparcd-next-ana?list-type=2&prefix=shared%2F')).status, 403);
  });

  await t.test('with share links kept to admins, a volunteer writes no share files of their own, an admin does, and whoami says so', async () => {
    for (const path of ['/sparcd-next-ben/shares.json', `/sparcd-next-ben/shared/${LIVE}/datapackage.json`, `/sparcd-next-ben/shared/${LIVE}/tags/ben.csv`]) {
      const res = await put('ben', path);
      assert.equal(res.status, 403, path);
      assert.match(res.text, /only admins make share links/, path);
    }
    for (const path of ['/sparcd-next-ben/observations.csv', '/sparcd-next-ben/sharesxjson', '/sparcd-next-ben/notes/shared/x.csv']) {
      assert.equal((await put('ben', path)).status, 200, path);
    }
    for (const path of ['/sparcd-next-kim/shares.json', `/sparcd-next-kim/shared/${LIVE}/datapackage.json`]) {
      assert.equal((await put('kim', path)).status, 200, path);
    }
    const canShare = async (who) => JSON.parse((await call(who, 'GET', '/-/whoami')).text).canShare;
    assert.equal(await canShare('ben'), false);
    assert.equal(await canShare('kim'), true);
  });

  await t.test("the owner reads it through the own-bucket rules, and shares.json was read once", async () => {
    assert.equal((await call('ana', 'GET', drop)).status, 200);
    assert.equal(reads.get('ana'), 1);
  });
});
