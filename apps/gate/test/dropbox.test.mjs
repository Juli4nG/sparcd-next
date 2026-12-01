import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { AwsClient } from 'aws4fetch';

import { loadMasterKey, wrapSecret } from '../people.mjs';
import { createGate } from '../server.mjs';
import { DROP_MAX_BYTES } from '../dropbox.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const LIVE = 'a'.repeat(26);
const EXPIRED = 'b'.repeat(26);
const UNKNOWN = 'c'.repeat(26);
const DAY = 86_400_000;
const CSV = 'text/csv; charset=utf-8';

test('a helper may drop their own tags file into a live share, and nothing else', async (t) => {
  const masterKey = Buffer.alloc(32, 9).toString('base64');
  const secrets = { ana: 'maple-river-stone-cloud', ben: 'oak-lake-fern-hill' };
  const master = await loadMasterKey(masterKey);
  const wrapped = { ana: await wrapSecret(master, secrets.ana), ben: await wrapSecret(master, secrets.ben) };
  const shares = {
    shares: [
      { id: LIVE, expiresAt: new Date(Date.now() + DAY).toISOString() },
      { id: EXPIRED, expiresAt: new Date(Date.now() - DAY).toISOString() },
    ],
  };
  const stored = new Map();
  let sharesReads = 0;
  const upstream = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.searchParams.get('prefix') === 'access/people/') {
      return res.end(['ana', 'ben'].map((c) => `<Contents><Key>access/people/${c}.json</Key><ETag>${c}</ETag></Contents>`).join(''));
    }
    const person = /\/access\/people\/(\w+)\.json$/.exec(url.pathname)?.[1];
    if (person) return res.end(JSON.stringify({ status: 'active', wrappedSecret: wrapped[person] }));
    if (url.pathname === '/sparcd-next-ana/shares.json') {
      sharesReads += 1;
      return res.end(JSON.stringify(shares));
    }
    if (req.method === 'PUT') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      return req.on('end', () => {
        stored.set(url.pathname, Buffer.concat(chunks).toString());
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

  const call = async (who, method, path, { body, type = CSV } = {}) => {
    const aws = new AwsClient({ accessKeyId: who, secretAccessKey: secrets[who], service: 's3', region: 'us-east-1' });
    const res = await aws.fetch(`${origin}${path}`, {
      method, body, headers: { 'x-amz-content-sha256': sha(body ?? ''), ...(body !== undefined && { 'content-type': type }) },
      // As the apps sign: the gate takes a content type only when it is signed.
      aws: { allHeaders: true },
    });
    return { status: res.status, text: await res.text() };
  };
  const put = (who, path, body = 'observationID,mediaID\nx-ben-1,y\n', type) => call(who, 'PUT', path, { body, type });
  const drop = `/sparcd-next-ana/shared/${LIVE}/tags/ben.csv`;

  await t.test('the helper writes, and writes again, their own file in a live share', async () => {
    assert.equal((await put('ben', drop)).status, 200);
    assert.equal((await put('ben', drop, 'observationID\n')).status, 200);
    assert.equal(stored.get(drop), 'observationID\n');
  });

  await t.test('a body of exactly 5 MiB passes; one byte more is refused, counted in bytes', async () => {
    assert.equal((await put('ben', drop, 'x'.repeat(DROP_MAX_BYTES))).status, 200);
    const over = await put('ben', drop, 'é'.repeat(DROP_MAX_BYTES / 2 + 1));
    assert.equal(over.status, 403);
    assert.match(over.text, /at most 5 MiB/);
  });

  await t.test('every other PUT into the owner bucket is refused', async () => {
    for (const [path, why, type] of [
      [`/sparcd-next-ana/shared/${EXPIRED}/tags/ben.csv`, /no live share/],
      [`/sparcd-next-ana/shared/${UNKNOWN}/tags/ben.csv`, /no live share/],
      [`/sparcd-next-ana/shared/${LIVE}/tags/ana.csv`, /only your own tags/],
      [drop, /text\/csv; charset=utf-8/, 'text/plain'],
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

  await t.test('the helper cannot read, check or list the drop box', async () => {
    for (const method of ['GET', 'HEAD']) assert.equal((await call('ben', method, drop)).status, 403, method);
    assert.equal((await call('ben', 'GET', '/sparcd-next-ana?list-type=2&prefix=shared%2F')).status, 403);
  });

  await t.test("the owner reads it through the own-bucket rules, and shares.json was read once", async () => {
    assert.equal((await call('ana', 'GET', drop)).status, 200);
    assert.equal(sharesReads, 1);
  });
});
