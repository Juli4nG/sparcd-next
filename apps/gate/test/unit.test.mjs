import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { AwsClient } from 'aws4fetch';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { verifySignature, canonicalQueryString, encodeRfc3986, sha256hex } from '../sigv4.mjs';
import {
  makeGuard, bucketFromPath, keyFromPath, safeKeySegments, safeRequestTarget,
  namesOtherBucket,
} from '../namespace.mjs';
import {
  classify, decide, presignLimit, cacheControl, settingsPrefixAllowed, VIEWER_SETTINGS,
} from '../rules.mjs';
import { afterTree, decodeListingToken, encodeListingToken, listNamed, listSettings } from '../listing.mjs';
import { loadMasterKey, wrapSecret, unwrapSecret, newPassword } from '../people.mjs';
import { WORDS } from '../words.mjs';
import { normalizeIfMatch, withoutEncoding, entityTag, bucketKeyHeaders, makeUpstream } from '../upstream.mjs';
import { createGate } from '../server.mjs';
import { openAdmin } from '../cli.mjs';
import { makeSettings } from '../settings.mjs';

const KEY = { accessKeyId: 'ana', secretAccessKey: 'maple-river-stone-cloud' };
const lookup = (id) => (id === KEY.accessKeyId ? KEY.secretAccessKey : null);
const aws = new AwsClient({ ...KEY, service: 's3', region: 'us-east-1' });

test('server and CLI reject settings buckets that a person could own or outside the prefix', async () => {
  for (const settingsBucket of ['sparcd-next-backups', 'lab-settings', 'sparcd-next-ana']) {
    await assert.rejects(createGate({ settingsBucket, allow: '*', dataKey: 'none' }), /SETTINGS_BUCKET/);
    assert.throws(() => openAdmin({ SETTINGS_BUCKET: settingsBucket, BUCKET_ALLOW: '*' }), /SETTINGS_BUCKET/);
  }
});

test('object requests carry a key made for their bucket; listings carry none; plain http is refused', async (t) => {
  const dataKey = Buffer.alloc(32, 7);
  const md5 = (bucket) => bucketKeyHeaders(dataKey, bucket)['x-amz-server-side-encryption-customer-key-md5'];
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (req) => {
    const url = new URL(req.url);
    seen.push([req.method, url.pathname + url.search, req.headers.get('x-amz-server-side-encryption-customer-key-md5')]);
    return new Response('', { status: 200, headers: { etag: '"e"' } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const options = { endpoint: 'https://objects.example.org', accessKeyId: 'k', secretAccessKey: 's', dataKey };
  const up = makeUpstream(options);
  await up.send(up.url('sparcd-next-ana', 'Media/x/thumb.jpg'));
  await up.send(new URL('https://objects.example.org/sparcd-next-%61na/Media/x/view.jpg'), { method: 'PUT', body: [Buffer.from('x')] });
  await up.put('sparcd-next-settings', 'lab.json', '{}');
  await up.listPage('sparcd-next-ana', { prefix: 'Media/' });
  assert.deepEqual(seen.map(([, , m]) => m), [md5('sparcd-next-ana'), md5('sparcd-next-ana'), md5('sparcd-next-settings'), null]);
  assert.notEqual(md5('sparcd-next-ana'), md5('sparcd-next-ben'));
  assert.throws(() => makeUpstream({ ...options, endpoint: 'http://objects.example.org' }), /https/);
});

test('a body goes upstream as views into the buffers it arrived in, under their summed length', async (t) => {
  let sent;
  t.mock.method(globalThis, 'fetch', async (req) => {
    sent = { length: req.headers.get('content-length'), parts: [] };
    for await (const part of req.body) sent.parts.push(part);
    return new Response('');
  });
  const up = makeUpstream({ endpoint: 'https://objects.example.org', accessKeyId: 'k', secretAccessKey: 's', dataKey: null });
  const body = [Buffer.alloc(3, 1), Buffer.alloc(0), Buffer.alloc((1 << 20) + 5, 2)];
  await up.send(up.url('sparcd-next-ana', 'a.bin'), { method: 'PUT', body, headers: { 'x-amz-content-sha256': 'f'.repeat(64) } });
  assert.equal(sent.length, String(3 + (1 << 20) + 5));
  assert.deepEqual(
    sent.parts.map((p) => [body.findIndex((b) => b.buffer === p.buffer), p.byteOffset, p.length]),
    [[0, body[0].byteOffset, 3], [2, body[2].byteOffset, 1 << 20], [2, body[2].byteOffset + (1 << 20), 5]],
  );
});

test('gate HTTP requests and responses', async (t) => {
  const masterKey = Buffer.alloc(32, 9).toString('base64');
  const wrappedSecret = await wrapSecret(await loadMasterKey(masterKey), KEY.secretAccessKey);
  const VIDEO = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
  const puts = [];
  const putHeaders = [];
  let onSlowPut = () => {};
  let onSlowObject = () => {};
  let slowObjects = 0;
  const upstream = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'PUT' && url.pathname.endsWith('/slow')) {
      req.resume();
      return onSlowPut(res);
    }
    if (req.method === 'PUT') {
      putHeaders.push(req.headers);
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      return req.on('end', () => {
        puts.push(Buffer.concat(chunks));
        res.writeHead(200, { etag: '"e"' }).end();
      });
    }
    if (url.pathname.endsWith('/video.mp4')) {
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
      res.writeHead(206, { 'content-range': `bytes ${from}-${to}/${VIDEO.length}`, 'content-length': to - from + 1 });
      return res.end(VIDEO.subarray(Number(from), Number(to) + 1));
    }
    if (url.searchParams.get('prefix') === 'access/people/') {
      return res.end(['ana', 'tia'].map((code) => `<Contents><Key>access/people/${code}.json</Key><ETag>person</ETag></Contents>`).join(''));
    }
    if (url.pathname.endsWith('/tia.json')) {
      return res.end(JSON.stringify({ status: 'active', wrappedSecret, canUpload: false, areaAccess: 'tag', areas: ['East'] }));
    }
    if (url.pathname.endsWith('/ana.json')) return res.end(JSON.stringify({ status: 'active', wrappedSecret }));
    if (url.pathname.endsWith('/slow')) return;
    if (url.pathname.endsWith('/slow-object')) {
      slowObjects += 1;
      onSlowObject(res);
      return res.write('partial object');
    }
    if (url.pathname.endsWith('/trickle/media.csv')) {
      let n = 0;
      const timer = setInterval(() => (n += 1) === 8 ? (clearInterval(timer), res.end('end')) : res.write('row\n'), 100);
      return undefined;
    }
    if (url.pathname.endsWith('/big/media.csv')) return res.end(Buffer.alloc(64 << 20, 'a'));
    if (url.pathname.endsWith('/slow-error')) {
      res.writeHead(404, { 'content-type': 'application/xml' });
      return res.write('<Error>');
    }
    if (url.pathname.endsWith('/missing') || url.pathname.endsWith('/invalid-code')) {
      res.writeHead(404, { 'content-type': 'application/xml' });
      const code = url.pathname.endsWith('/missing') ? 'NoSuchKey' : 'Invalid-123';
      return res.end(`<Error><Code>${code}</Code><Message>private upstream detail</Message></Error>`);
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<script>alert(1)</script>');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    upstream.closeAllConnections();
    upstream.close(resolve);
  }));
  const gateConfig = {
    ...KEY, masterKey, dataKey: 'none', upstream: `http://127.0.0.1:${upstream.address().port}`,
    allowedHosts: 'gate.test', log: () => {},
  };
  const gate = await createGate(gateConfig);
  t.after(() => gate.close());
  const port = await gate.listen(0);
  const bucket = '/sparcd-next-ana';
  const media = `${bucket}/Media/test.html`;
  const call = async (path, { method = 'GET', presigned = false, body, signBody = false, chunked = false, headers = {}, sign = true, to = port } = {}) => {
    const target = new URL(path, 'http://gate.test');
    if (presigned) target.searchParams.set('X-Amz-Expires', '7200');
    if (sign) {
      const req = presigned ? await aws.sign(target, { method, aws: { signQuery: true } })
        : await signed(target, { method, body: signBody ? body : undefined, headers });
      target.search = new URL(req.url).search;
      headers = { ...Object.fromEntries(req.headers), ...headers };
    }
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port: to, method, path: target.pathname + target.search,
        headers: { host: 'gate.test', ...headers },
      }, (res) => {
        res.setEncoding('utf8');
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      req.on('error', reject);
      // A write before end() sends the body chunked, with no Content-Length.
      if (chunked) req.write(body);
      req.end(chunked ? undefined : body);
    });
  };

  await t.test('a client cannot send a storage key of its own', async () => {
    const sent = await call(media, { headers: { 'x-amz-server-side-encryption-customer-algorithm': 'AES256' } });
    assert.equal(sent.status, 403);
  });

  await t.test('removed operations and a plain bucket GET return 403', async () => {
    for (const [method, path] of [
      ['DELETE', `${media}?uploadId=`], ['PUT', `${media}?partNumber=1&uploadId=x`], ['GET', bucket],
    ]) {
      const res = await call(path, { method });
      assert.equal(res.status, 403);
      assert.match(res.text, /unknown operation/);
    }
  });

  await t.test('duplicate names and GET or HEAD bodies are refused before signature verification', async () => {
    const duplicate = await call(`${bucket}?prefix=a&%70refix=b`, { sign: false });
    assert.equal(duplicate.status, 403);
    assert.match(duplicate.text, /duplicate query parameter/);
    assert.equal((await call(media, { headers: { 'content-length': '1' }, body: 'x', sign: false })).status, 400);
    assert.equal((await call(media, { method: 'HEAD', headers: { 'transfer-encoding': 'chunked' }, sign: false })).status, 400);
  });

  await t.test('a person may hold one whole body in flight even when that is more than a quarter of the buffer', async () => {
    const small = await createGate({
      ...KEY, masterKey, dataKey: 'none', upstream: `http://127.0.0.1:${upstream.address().port}`,
      allowedHosts: 'gate.test', log: () => {}, maxBodyBytes: 100, maxBufferedBytes: 200,
    });
    try {
      const to = await small.listen(0);
      // 80 bytes is past a quarter (50): the budget lets it through, and only the unsigned body hash is refused.
      const within = await call(media, { method: 'PUT', body: 'x'.repeat(80), to });
      assert.equal(within.status, 403);
      assert.match(within.text, /does not match|SignatureDoesNotMatch|XAmzContentSHA256Mismatch/);
      assert.equal((await call(media, { method: 'PUT', body: 'x'.repeat(120), to })).status, 413);
    } finally {
      await small.close();
    }
  });

  await t.test('a body arrives whole, with or without a declared length', async () => {
    const body = Buffer.from(Array.from({ length: 3_000_000 }, (_, i) => (i * 7) % 256));
    for (const chunked of [false, true]) {
      puts.length = 0;
      putHeaders.length = 0;
      const res = await call(`${bucket}/body.bin`, { method: 'PUT', body, signBody: true, chunked });
      assert.equal(res.status, 200);
      assert.deepEqual(puts, [body]);
      // Upstream gets a Content-Length, never chunked, and the real body hash.
      assert.equal(putHeaders[0]['content-length'], String(body.length));
      assert.equal(putHeaders[0]['transfer-encoding'], undefined);
      assert.equal(putHeaders[0]['x-amz-content-sha256'], await sha256hex(body));
      assert.match(putHeaders[0].authorization, /SignedHeaders=[^,]*x-amz-content-sha256/);
    }
  });

  await t.test('a bad or missing signature is refused before a declared body is read', async () => {
    const raw = (head) => new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => socket.write(head));
      let text = '';
      socket.on('data', (d) => {
        text += d;
        if (!text.includes('</Error>')) return;
        socket.destroy();
        resolve(text);
      });
      socket.on('error', reject);
    });
    const req = await signed(new URL(`http://gate.test${bucket}/big.bin`), { method: 'PUT', body: 'x' });
    const forged = [...req.headers].map(([k, v]) => `${k}: ${k === 'authorization' ? `${v.slice(0, -4)}dead` : v}`);
    puts.length = 0;
    for (const [lines, pattern] of [
      [forged, /<Code>SignatureDoesNotMatch<\/Code><Message>signature mismatch</],
      [[], /<Code>InvalidAccessKeyId<\/Code><Message>unknown login</],
    ]) {
      // 200 MB declared, none of it sent: the answer cannot have waited on the body.
      const head = [`PUT ${bucket}/big.bin HTTP/1.1`, 'host: gate.test', 'content-length: 200000000',
        ...lines, '', ''].join('\r\n');
      const text = await raw(head);
      assert.match(text, /^HTTP\/1.1 403 /);
      assert.match(text, pattern);
    }
    assert.deepEqual(puts, []);
  });

  await t.test('a body that does not match its signed hash is refused and never forwarded', async () => {
    puts.length = 0;
    // Signed as an empty body.
    const res = await call(`${bucket}/body.bin`, { method: 'PUT', body: 'hello' });
    assert.equal(res.status, 403);
    assert.match(res.text, /<Code>SignatureDoesNotMatch<\/Code><Message>body does not match x-amz-content-sha256</);
    assert.deepEqual(puts, []);
  });

  /** Sends `head` and four bytes of body, then a byte every 100 ms; what came back, and whether the gate hung up within 2 s. */
  const dripInto = (to, head) => new Promise((resolve) => {
    const socket = connect(to, '127.0.0.1', () => socket.write(`${head}0123`));
    const drip = setInterval(() => socket.writable && socket.write('x'), 100);
    let gaveUp = false;
    const limit = setTimeout(() => { gaveUp = true; socket.destroy(); }, 2000);
    let text = '';
    socket.on('data', (d) => { text += d; });
    // On Linux the hang-up is a reset when a dripped byte reaches the gate as it closes; 'close' follows either way.
    socket.on('error', () => {});
    socket.on('close', () => {
      clearInterval(drip);
      clearTimeout(limit);
      resolve({ hungUp: !gaveUp, text });
    });
  });

  await t.test('a refusal made before the body is read waits a moment for the body, not for all of it', async () => {
    const quick = await createGate({ ...gateConfig, lingerMs: 300 });
    try {
      const to = await quick.listen(0);
      // 200 MB declared and no login, then a byte every 100 ms: draining it all would let anyone hold the connection.
      const head = [`PUT ${bucket}/big.bin HTTP/1.1`, 'host: gate.test', 'content-length: 200000000', '', ''].join('\r\n');
      const { hungUp, text } = await dripInto(to, head);
      assert.equal(hungUp, true);
      assert.match(text, /^HTTP\/1.1 403 /);
    } finally {
      await quick.close();
    }
  });

  await t.test('a request the gate fails on before reading its body is cut off like a refusal', async () => {
    // Under another master key ana's secret won't unwrap, so checking her signature throws.
    const broken = await createGate({ ...gateConfig, masterKey: Buffer.alloc(32, 7).toString('base64'), lingerMs: 300 });
    try {
      const to = await broken.listen(0);
      const req = await signed(new URL(`http://gate.test${bucket}/notes.txt`), { method: 'PUT', body: '0123456789' });
      const head = [`PUT ${bucket}/notes.txt HTTP/1.1`, 'host: gate.test', 'content-length: 100000', ...[...req.headers].map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
      const { hungUp, text } = await dripInto(to, head);
      assert.equal(hungUp, true);
      assert.match(text, /^HTTP\/1.1 500 /);
    } finally {
      await broken.close();
    }
  });

  await t.test("a body must arrive in time, and only a file of one's own gets as long as the apps give it", async () => {
    const said = [];
    const quick = await createGate({ ...gateConfig, receiveMs: 300, log: (line) => said.push(line) });
    try {
      const to = await quick.listen(0);
      /** Sends four bytes, then six more 600 ms later; the status line, or null when the gate hangs up first. */
      const trickle = async (key, headers = {}, chunked = false) => {
        const req = await signed(new URL(`http://gate.test${bucket}/${key}`), { method: 'PUT', body: '0123456789', headers });
        const length = chunked ? 'transfer-encoding: chunked' : 'content-length: 10';
        const [first, then] = chunked ? ['4\r\n0123\r\n', '6\r\n456789\r\n0\r\n\r\n'] : ['0123', '456789'];
        const head = [`PUT ${bucket}/${key} HTTP/1.1`, 'host: gate.test', length, ...[...req.headers].map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
        return new Promise((resolve) => {
          const socket = connect(to, '127.0.0.1', () => socket.write(`${head}${first}`));
          const rest = setTimeout(() => socket.write(then), 600);
          let text = '';
          socket.on('data', (d) => {
            text += d;
            if (!text.includes('\r\n')) return;
            clearTimeout(rest);
            socket.destroy();
            resolve(text.slice(0, text.indexOf('\r\n')));
          });
          socket.on('error', () => {});
          socket.on('close', () => {
            clearTimeout(rest);
            resolve(null);
          });
        });
      };
      puts.length = 0;
      // A list gets its time like a photo: with many photos it's megabytes.
      assert.equal(await trickle('media.csv'), 'HTTP/1.1 200 OK');
      assert.deepEqual(puts.map(String), ['0123456789']);
      assert.deepEqual(said, []);
      puts.length = 0;
      // Without If-None-Match: * it is no photo upload, which the rules would refuse anyway.
      assert.equal(await trickle('Media/slow.jpg'), null);
      // Nor is a request the rules would refuse for its operation, nor one with no length to give it time for.
      assert.deepEqual(said, ['ana PUT a photo: body aborted after 0 s, 4 of 10 bytes']);
      assert.equal(await trickle('Media/slow.jpg?tagging', { 'if-none-match': '*' }), null);
      assert.equal(await trickle('Media/slow.jpg', { 'if-none-match': '*' }, true), null);
      assert.equal(await trickle('Media/slow.jpg', { 'if-none-match': '*' }), 'HTTP/1.1 200 OK');
      assert.deepEqual(puts.map(String), ['0123456789']);
    } finally {
      await quick.close();
    }
  });

  await t.test('a Tagger, who uploads nothing, saves its keys', async () => {
    const path = '/sparcd-next-tia/tagger-keys.json';
    const body = '{"numbers":[],"letters":{}}';
    const tia = new AwsClient({ ...KEY, accessKeyId: 'tia', service: 's3', region: 'us-east-1' });
    const { headers } = await tia.sign(`http://gate.test${path}`, {
      method: 'PUT', body, aws: { allHeaders: true },
      headers: { 'content-type': 'application/json', 'if-none-match': '*', 'x-amz-content-sha256': createHash('sha256').update(body).digest('hex') },
    });
    assert.equal((await call(path, { method: 'PUT', body, sign: false, headers: Object.fromEntries(headers) })).status, 200);
  });

  await t.test('a body shorter than its declared length stalls into 408; bytes past it are not body', async () => {
    const said = [];
    const quick = await createGate({
      ...KEY, masterKey, dataKey: 'none', upstream: `http://127.0.0.1:${upstream.address().port}`,
      allowedHosts: 'gate.test', log: (line) => said.push(line), bodyIdleMs: 200,
    });
    try {
      const to = await quick.listen(0);
      /** The first response's status line; the socket stays open, as a client waiting on more would. */
      const raw = (bytes) => new Promise((resolve, reject) => {
        const socket = connect(to, '127.0.0.1', () => socket.write(bytes));
        let text = '';
        socket.on('data', (d) => {
          text += d;
          if (text.includes('\r\n')) {
            socket.destroy();
            resolve(text.slice(0, text.indexOf('\r\n')));
          }
        });
        socket.on('error', reject);
      });
      const req = await signed(new URL(`http://gate.test${bucket}/body.bin`), { method: 'PUT', body: '0123456789' });
      const head = [`PUT ${bucket}/body.bin HTTP/1.1`, 'host: gate.test', 'content-length: 10', ...[...req.headers].map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
      assert.equal(await raw(`${head}0123`), 'HTTP/1.1 408 Request Timeout');
      assert.deepEqual(said, ['ana PUT another file: body idle after 0 s, 4 of 10 bytes']);
      puts.length = 0;
      // What follows the ten bytes is the start of a next request, which never finishes.
      assert.equal(await raw(`${head}0123456789GET / HTTP/1.1\r\n`), 'HTTP/1.1 200 OK');
      assert.deepEqual(puts.map(String), ['0123456789']);
    } finally {
      await quick.close();
    }
  });

  await t.test('a presigned GET passes Range through and answers 206', async () => {
    const res = await call(`${bucket}/Media/video.mp4`, { presigned: true, headers: { range: 'bytes=100-199' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers['content-range'], 'bytes 100-199/1000');
    assert.equal(res.headers['content-length'], '100');
    assert.equal(res.headers['cache-control'], 'private, max-age=7200, immutable');
  });

  await t.test('object responses are sandboxed and only presigned Media GETs are cached', async () => {
    for (const [method, presigned] of [['GET', false], ['GET', true], ['HEAD', false]]) {
      const res = await call(media, { method, presigned });
      assert.equal(res.status, 200);
      assert.equal(res.headers['content-security-policy'], "sandbox; default-src 'none'");
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['cache-control'], presigned ? 'private, max-age=7200, immutable' : 'no-store');
    }
  });

  await t.test('upstream errors only keep a valid S3 code', async () => {
    for (const [key, code] of [['missing', 'NoSuchKey'], ['invalid-code', 'InternalError']]) {
      const res = await call(`${bucket}/${key}`);
      assert.equal(res.status, 404);
      assert.equal(res.headers['content-type'], 'application/xml');
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.match(res.text, new RegExp(`<Error><Code>${code}</Code><Message>Not Found</Message></Error>$`));
    }
  });

  await t.test('a quoted "*" in If-Match or If-None-Match is refused; a plain tag goes up bare', async () => {
    puts.length = 0;
    for (const headers of [{ 'if-match': '"*"' }, { 'if-none-match': 'W/"*"' }, { 'if-match': '"abc", "*"' }, { 'if-match': '" * "' }, { 'if-none-match': 'W/" *"' }]) {
      const res = await call(`${bucket}/body.bin`, { method: 'PUT', headers });
      assert.equal(res.status, 400);
      assert.match(res.text, /<Code>InvalidArgument<\/Code>/);
    }
    assert.deepEqual(puts, []);
    putHeaders.length = 0;
    assert.equal((await call(`${bucket}/body.bin`, { method: 'PUT', headers: { 'if-match': '"abc"' } })).status, 200);
    assert.equal(putHeaders[0]['if-match'], 'abc');
  });

  await t.test('a client that leaves stops the upstream PUT, which held its share of the buffer until then', async () => {
    const small = await createGate({
      ...KEY, masterKey, dataKey: 'none', upstream: `http://127.0.0.1:${upstream.address().port}`,
      allowedHosts: 'gate.test', log: () => {}, maxBodyBytes: 100, maxBufferedBytes: 100,
    });
    try {
      const to = await small.listen(0);
      const body = 'x'.repeat(80);
      const req = await signed(new URL(`http://gate.test${bucket}/slow`), { method: 'PUT', body });
      const head = [`PUT ${bucket}/slow HTTP/1.1`, 'host: gate.test', `content-length: ${body.length}`,
        ...[...req.headers].map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
      const arrived = new Promise((resolve) => { onSlowPut = resolve; });
      const socket = connect(to, '127.0.0.1', () => socket.write(head + body));
      const upstreamRes = await arrived;
      // Still in flight upstream, so its 80 bytes still count.
      const second = { method: 'PUT', body: 'y'.repeat(80), signBody: true, to };
      assert.equal((await call(`${bucket}/body.bin`, second)).status, 503);
      const stopped = new Promise((resolve) => { upstreamRes.on('close', resolve); });
      socket.destroy();
      await stopped;
      assert.equal((await call(`${bucket}/body.bin`, second)).status, 200);
    } finally {
      onSlowPut = () => {};
      await small.close();
    }
  });

  await t.test('stalled upstream requests time out with S3 XML, after a garbage collection', { timeout: 10_000 }, async (subtest) => {
    // undici's Request follows its signal through a weak reference, and the
    // timer holds a timeout signal weakly: only the gate holding both keeps
    // the deadline once a collection runs (with --expose-gc).
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    subtest.mock.method(AbortSignal, 'timeout', (ms) => {
      assert.equal(ms, 60_000);
      setTimeout(() => globalThis.gc?.(), 100);
      return timeout(300);
    });
    for (const [key, method] of [['slow', 'GET'], ['slow-error', 'GET'], ['slow', 'PUT']]) {
      const res = await call(`${bucket}/${key}`, { method, body: method === 'PUT' ? 'x' : undefined, signBody: true });
      assert.equal(res.status, 504);
      assert.match(res.text, /<Error><Code>GatewayTimeout<\/Code><Message>/);
    }
  });

  await t.test('a client leaving during verification cannot crash the gate at the upstream deadline', { timeout: 5000 }, async (subtest) => {
    const upstreamTimeoutMs = 200;
    const quick = await createGate({ ...gateConfig, upstreamTimeoutMs });
    subtest.after(() => quick.close());
    const to = await quick.listen(0);
    const { promise: verifying, resolve: started } = Promise.withResolvers();
    const { promise: disconnected, resolve: left } = Promise.withResolvers();
    const secret = quick.people.secret;
    subtest.mock.method(quick.people, 'secret', async (code) => {
      started();
      await disconnected;
      return secret(code);
    });
    quick.server.prependOnceListener('request', (_req, res) => res.once('close', left));
    const path = `${bucket}/slow-object`;
    const signedRequest = await signed(new URL(`http://gate.test${path}`));
    const head = [`GET ${path} HTTP/1.1`, 'host: gate.test',
      ...[...signedRequest.headers].map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n');
    const socket = connect(to, '127.0.0.1', () => socket.write(head));
    subtest.after(() => socket.destroy());
    const before = slowObjects;
    await verifying;
    socket.destroy();
    await disconnected;
    await delay(2 * upstreamTimeoutMs);
    assert.equal((await call('/-/health', { sign: false, to })).status, 200);
    assert.equal(slowObjects, before);
  });

  await t.test('a download takes as long as it takes, and only one that stops is cut off, with whose it was in the log', { timeout: 10_000 }, async (subtest) => {
    const said = [];
    const quick = await createGate({ ...gateConfig, upstreamTimeoutMs: 300, stallMs: 300, log: (line, err) => said.push(`${line}: ${err?.message}`) });
    subtest.after(() => quick.close());
    const to = await quick.listen(0);
    // 700 ms of it, past the 300 ms an answer has to begin in.
    assert.equal((await call(`${bucket}/trickle/media.csv`, { to })).text, `${'row\n'.repeat(7)}end`);
    assert.deepEqual(said, []);
    await assert.rejects(call(`${bucket}/slow-object`, { to }), /aborted|hang up/);
    assert.equal(said.length, 1);
    assert.match(said[0], /^ana GET another file in sparcd-next-ana: cut off after \d s: nothing sent for 0 s$/);
  });

  await t.test('a client that stops reading is let go, even when storage has sent everything', { timeout: 10_000 }, async (subtest) => {
    const { promise: cut, resolve: said } = Promise.withResolvers();
    const quick = await createGate({ ...gateConfig, stallMs: 300, log: (line, err) => said(`${line}: ${err?.message}`) });
    subtest.after(() => quick.close());
    const to = await quick.listen(0);
    const path = `${bucket}/big/media.csv`;
    const { headers } = await signed(new URL(`http://gate.test${path}`));
    const client = connect(to, '127.0.0.1');
    subtest.after(() => client.destroy());
    client.on('error', () => {});
    client.pause();
    client.write([`GET ${path} HTTP/1.1`, 'host: gate.test', ...[...headers].map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n'));
    assert.match(await cut, /^ana GET another file in sparcd-next-ana: cut off after \d s: nothing sent for 0 s$/);
    const open = () => new Promise((resolve) => quick.server.getConnections((_err, n) => resolve(n)));
    for (let i = 0; i < 20 && (await open()) > 0; i += 1) await delay(50);
    assert.equal(await open(), 0);
  });

  await t.test('a list sent compressed is stored as the file it is, and nothing else is unpacked', async () => {
    const list = `mediaID,deploymentID\n${'a,b\n'.repeat(50_000)}`;
    const zipped = gzipSync(list);
    const put = async (path, body, headers = { 'x-amz-sparcd-list-encoding': 'gzip' }) => {
      puts.length = 0;
      putHeaders.length = 0;
      return call(path, { method: 'PUT', body, signBody: true, headers });
    };
    for (const name of ['deployments.csv', 'media.csv', 'observations.csv']) {
      const res = await put(`${bucket}/${name}`, zipped);
      assert.equal(res.status, 200);
      assert.equal(res.headers.etag, '"e"');
      assert.equal(puts[0].toString(), list);
      const [sent] = putHeaders;
      assert.equal(sent['x-amz-sparcd-list-encoding'], undefined);
      assert.equal(sent['content-length'], String(list.length));
      assert.equal(sent['x-amz-content-sha256'], createHash('sha256').update(list).digest('hex'));
    }
    assert.equal((await put(`${bucket}/media.csv`, 'mediaID\n', {})).status, 200);
    assert.equal(puts[0].toString(), 'mediaID\n');
    for (const broken of ['mediaID\n', zipped.subarray(0, 200)]) {
      const res = await put(`${bucket}/media.csv`, broken);
      assert.equal(res.status, 400);
      assert.match(res.text, /not gzip/);
      assert.equal(puts.length, 0);
    }
    for (const path of [`${bucket}/notes.csv`, `${bucket}/Media/x.jpg`, '/sparcd-next-ben/media.csv']) {
      const res = await put(path, zipped);
      assert.equal(res.status, 403);
      assert.match(res.text, /header not accepted/);
    }
    assert.equal((await put(`${bucket}/media.csv`, zipped, { 'x-amz-sparcd-list-encoding': 'br' })).status, 403);
    assert.equal(puts.length, 0);
  });

  await t.test('a compressed list counts at its full size', async () => {
    const small = await createGate({ ...gateConfig, maxBodyBytes: 50_000, maxBufferedBytes: 60_000 });
    try {
      const to = await small.listen(0);
      const put = (n) => call(`${bucket}/media.csv`, { method: 'PUT', body: gzipSync('x'.repeat(n)), signBody: true, headers: { 'x-amz-sparcd-list-encoding': 'gzip' }, to });
      puts.length = 0;
      assert.equal((await put(50_001)).status, 413);
      assert.equal(puts.length, 0);
      for (let i = 0; i < 3; i += 1) assert.equal((await put(40_000)).status, 200);
    } finally {
      await small.close();
    }
  });

  await t.test('a client leaving mid-object closes the stalled upstream response', { timeout: 5000 }, async (subtest) => {
    const stopped = new Promise((resolve) => {
      onSlowObject = (res) => res.once('close', resolve);
    });
    subtest.after(() => { onSlowObject = () => {}; });
    const path = `${bucket}/slow-object`;
    const { headers } = await signed(new URL(`http://gate.test${path}`));
    const client = request({
      hostname: '127.0.0.1', port, path, headers: { host: 'gate.test', ...Object.fromEntries(headers) },
    });
    subtest.after(() => client.destroy());
    client.end();
    const [response] = await once(client, 'response');
    const [chunk] = await once(response, 'data');
    assert.equal(chunk.toString(), 'partial object');
    response.destroy();
    await stopped;
  });
});

async function signed(url, init = {}) {
  const body = init.body;
  const req = await aws.sign(url, {
    ...init,
    headers: { 'x-amz-content-sha256': await sha256hex(body ?? ''), ...init.headers },
  });
  return {
    method: req.method,
    url: new URL(req.url),
    headers: req.headers,
    body: body === undefined ? undefined : Buffer.from(body),
    lookupSecret: lookup,
  };
}

describe('sigv4 header form', () => {
  test('a well-formed signature verifies', async () => {
    const out = await verifySignature(await signed('https://server.example.org/sparcd-next-ana/x.json'));
    assert.equal(out.error, undefined);
    assert.equal(out.accessKeyId, 'ana');
    assert.equal(out.presigned, false);
  });

  test('a tampered signature is rejected', async () => {
    const input = await signed('https://server.example.org/b/k');
    input.headers.set('authorization', `${input.headers.get('authorization').slice(0, -4)}dead`);
    assert.equal((await verifySignature(input)).error, 'signature mismatch');
  });

  test('a wrong password is rejected', async () => {
    const input = await signed('https://server.example.org/b/k');
    input.lookupSecret = () => 'maple-river-stone-clouds';
    assert.equal((await verifySignature(input)).error, 'signature mismatch');
  });

  test('a changed password refuses the old one, and more scopes than are kept still verify', async () => {
    const input = await signed('https://server.example.org/b/k');
    for (let i = 0; i < 2; i += 1) assert.equal((await verifySignature(input)).error, undefined);
    assert.equal((await verifySignature({ ...input, lookupSecret: () => 'new-river-stone-cloud' })).error, 'signature mismatch');
    for (let i = 0; i < 600; i += 1) {
      const other = await signed('https://server.example.org/b/k', { aws: { region: `r-${i}` } });
      assert.equal((await verifySignature(other)).error, undefined);
    }
    assert.equal((await verifySignature(input)).error, undefined);
  });

  test('an unsigned x-amz header is rejected', async () => {
    const input = await signed('https://server.example.org/b/k');
    input.headers.set('x-amz-acl', 'public-read');
    assert.match((await verifySignature(input)).error, /unsigned x-amz header: x-amz-acl/);
  });

  test('a stale date is rejected', async () => {
    const input = await signed('https://server.example.org/b/k');
    const result = await verifySignature({ ...input, now: Date.now() + 20 * 60 * 1000 });
    assert.equal(result.error, 'x-amz-date outside the window');
  });

  test('the declared body hash comes back for the caller to check against the body', async () => {
    const input = await signed('https://server.example.org/b/k', { method: 'PUT', body: 'hello' });
    const out = await verifySignature(input);
    assert.equal(out.error, undefined);
    assert.equal(out.payloadHash, await sha256hex('hello'));
  });

  test('UNSIGNED-PAYLOAD is refused', async () => {
    const input = await signed('https://server.example.org/b/k', {
      method: 'PUT', body: 'blob', headers: { 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
    });
    assert.equal((await verifySignature(input)).error, 'UNSIGNED-PAYLOAD is not accepted');
  });

  test('a streaming payload hash is refused', async () => {
    const input = await signed('https://server.example.org/b/k', {
      method: 'PUT', body: 'x', headers: { 'x-amz-content-sha256': 'STREAMING-AWS4-HMAC-SHA256-PAYLOAD' },
    });
    assert.match((await verifySignature(input)).error, /^unsupported x-amz-content-sha256/);
  });
});

describe('sigv4 presigned form', () => {
  const presign = async (url, expires, method = 'GET') => {
    const u = new URL(url);
    u.searchParams.set('X-Amz-Expires', String(expires));
    const req = await aws.sign(u.toString(), { method, aws: { signQuery: true } });
    return { method, url: new URL(req.url), headers: new Headers(), lookupSecret: lookup, allowPresigned: true };
  };

  test('verifies and reports its expiry', async () => {
    const out = await verifySignature(await presign('https://server.example.org/b/a.jpg', 7200));
    assert.equal(out.error, undefined);
    assert.equal(out.presigned, true);
    assert.equal(out.expires, 7200);
  });

  test('more than seven days is refused outright', async () => {
    const input = await presign('https://server.example.org/b/a.jpg', 604801);
    assert.equal((await verifySignature(input)).error, 'X-Amz-Expires exceeds seven days');
  });

  test('an expired URL is refused', async () => {
    const input = await presign('https://server.example.org/b/a.jpg', 60);
    assert.equal((await verifySignature({ ...input, now: Date.now() + 120000 })).error, 'presigned URL has expired');
  });

  test('a presigned PUT is refused', async () => {
    const input = await presign('https://server.example.org/b/a.jpg', 60, 'PUT');
    assert.equal((await verifySignature(input)).error, 'presigned URLs are read-only');
  });

  test('off unless opted in, as for /-/whoami', async () => {
    const input = await presign('https://server.example.org/-/whoami', 60);
    assert.equal(
      (await verifySignature({ ...input, allowPresigned: false })).error,
      'missing or unparseable Authorization header',
    );
  });

  test('a URL from the AWS SDK presigner verifies and classifies', async () => {
    const client = new S3Client({
      endpoint: 'https://server.example.org', region: 'us-east-1', forcePathStyle: true,
      credentials: KEY,
      requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    });
    const url = new URL(await getSignedUrl(
      client, new GetObjectCommand({ Bucket: 'sparcd-next-ana', Key: 'Media/x/thumb.jpg' }), { expiresIn: 7200 },
    ));
    const headers = new Headers();
    const out = await verifySignature({ method: 'GET', url, headers, lookupSecret: lookup, allowPresigned: true });
    assert.equal(out.error, undefined);
    assert.equal(
      classify({ method: 'GET', bucket: 'sparcd-next-ana', key: 'Media/x/thumb.jpg', query: url.searchParams, headers }),
      'GetObject',
    );
  });
});

describe('canonical query string', () => {
  test('duplicate values sort after the key', () => {
    assert.equal(canonicalQueryString(new URL('https://h/p?partNumber=2&partNumber=1&a=z')), 'a=z&partNumber=1&partNumber=2');
  });
  test("!'()* are percent-encoded", () => {
    assert.equal(encodeRfc3986("a!'()*b"), 'a%21%27%28%29%2Ab');
  });
});

describe('namespace guard', () => {
  const inNamespace = makeGuard('sparcd-next-*');

  test('only sparcd-next-* buckets pass', () => {
    assert.equal(inNamespace('sparcd-next-ana'), true);
    assert.equal(inNamespace('sparcd-next-settings'), true);
    for (const name of ['sparcd-other', 'lab-encrypted-data', 'sparcd-next', 'xsparcd-next-ana', 'SPARCD-NEXT-ANA']) {
      assert.equal(inNamespace(name), false, name);
      assert.equal(makeGuard('*')(name), false, name);
    }
  });

  test('crafted bucket segments never become an allowed bucket', () => {
    for (const path of ['/../etc/passwd', '/sparcd-next-a%2F..%2Fother/k', '//k', '/sparcd-next-..x/k', '/sparcd-next-/k']) {
      const bucket = bucketFromPath(path);
      assert.equal(bucket === null || !inNamespace(bucket), true, path);
    }
  });

  test('keys keep their slashes and decode per segment', () => {
    assert.equal(keyFromPath('/b/Media/a%20b/c.jpg'), 'Media/a b/c.jpg');
    assert.equal(keyFromPath('/b'), '');
  });

  test('traversal, backslashes, NUL and leading slashes are refused', () => {
    for (const key of ['Media/../x', 'Media/./x', 'a\\b', 'a\u0000b', '/x', '..']) assert.equal(safeKeySegments(key), false, key);
    for (const key of ['Media/abc/IMG 0001.JPG', 'shared/x/ñ.csv', '']) assert.equal(safeKeySegments(key), true, key);
  });

  test('a backslash or authority in the target is refused before parsing', () => {
    for (const target of ['/\\evil/x', '//evil/x', 'http://evil/x']) assert.equal(safeRequestTarget(target), false, target);
    assert.equal(safeRequestTarget('/sparcd-next-ana/x'), true);
  });

  test('responses are checked for other buckets', () => {
    assert.equal(namesOtherBucket('<ListBucketResult><Name>sparcd-next-ana</Name></ListBucketResult>', 'sparcd-next-ana'), false);
    assert.equal(namesOtherBucket('<Error><BucketName>lab-private</BucketName></Error>', 'sparcd-next-ana'), true);
  });
});

describe('classify', () => {
  const call = (method, bucket, key, query = '', headers = new Headers()) =>
    classify({ method, bucket, key, query: new URLSearchParams(query), headers });

  test('the operations we know', () => {
    assert.equal(call('GET', null, ''), 'ListBuckets');
    assert.equal(call('GET', 'b', '', 'list-type=2&prefix=x'), 'ListObjectsV2');
    assert.equal(call('GET', 'b', '', 'location='), 'GetBucketLocation');
    assert.equal(call('HEAD', 'b', ''), 'HeadBucket');
    assert.equal(call('GET', 'b', 'k'), 'GetObject');
    assert.equal(call('HEAD', 'b', 'k'), 'HeadObject');
    assert.equal(call('PUT', 'b', 'k'), 'PutObject');
    assert.equal(call('DELETE', 'b', 'k'), 'DeleteObject');
    assert.equal(call('PUT', 'b', 'k', '', new Headers({ 'x-amz-copy-source': '/o/k' })), 'CopyObject');
  });

  test('unknown parameters and bucket-level writes are unclassifiable', () => {
    for (const query of ['acl=', 'policy=', 'versioning=', 'tagging=', 'cors=', 'versions=',
      'uploads=', 'uploadId=', 'partNumber=1', 'max-parts=1', 'part-number-marker=1',
      'response-content-type=text/html']) {
      assert.equal(call('GET', 'b', '', query), null, query);
      assert.equal(call('PUT', 'b', 'k', query), null, query);
    }
    assert.equal(call('PUT', 'b', ''), null, 'CreateBucket');
    assert.equal(call('DELETE', 'b', ''), null, 'DeleteBucket');
    assert.equal(call('POST', 'b', '', 'delete='), null, 'DeleteObjects');
    assert.equal(call('HEAD', 'b', '', 'x-id=HeadBucket'), null);
    assert.equal(call('GET', 'b', '', 'list-type=1'), null);
  });
});

describe('the rules', () => {
  const ana = { code: 'ana', status: 'active' };
  const allow = (op, bucket, key = '', extra = {}) =>
    decide(ana, { op, bucket, key, settingsBucket: 'sparcd-next-settings', ifNoneMatch: null, ...extra }).allow;

  test('own bucket: read, list, write, never delete', () => {
    for (const op of ['GetObject', 'HeadObject', 'ListObjectsV2', 'HeadBucket', 'GetBucketLocation', 'PutObject']) {
      assert.equal(allow(op, 'sparcd-next-ana', 'media.csv'), true, op);
    }
    for (const op of ['DeleteObject', 'CopyObject', 'ListBuckets', null]) {
      assert.equal(allow(op, 'sparcd-next-ana', 'media.csv'), false, op);
    }
  });

  test('only the own bucket', () => {
    assert.equal(allow('GetObject', 'sparcd-next-ben', 'media.csv'), false);
    assert.equal(allow('ListObjectsV2', 'sparcd-next-ben'), false);
    assert.equal(allow('GetObject', 'sparcd-next-anab', 'media.csv'), false);
  });

  test('settings: read-only, and access/ belongs to the gate', () => {
    assert.equal(allow('GetObject', 'sparcd-next-settings', 'lab.json'), true);
    assert.equal(allow('ListObjectsV2', 'sparcd-next-settings'), true);
    assert.equal(allow('PutObject', 'sparcd-next-settings', 'lab.json'), false);
    assert.equal(allow('GetObject', 'sparcd-next-settings', 'access/people/ana.json'), false);
    assert.equal(allow('HeadObject', 'sparcd-next-settings', 'access/people/ana.json'), false);
    assert.equal(settingsPrefixAllowed(''), true);
    assert.equal(settingsPrefixAllowed('lab'), true);
    assert.equal(settingsPrefixAllowed('access/'), false);
    assert.equal(settingsPrefixAllowed('acc'), false);
  });

  test('settings: a login that only views reads lab.json, species.json and its sites, and lists', () => {
    const partner = { ...ana, canUpload: false, areas: ['Area 1'] };
    const ask = (person, op, key) => decide(person, { op, bucket: 'sparcd-next-settings', key, settingsBucket: 'sparcd-next-settings', ifNoneMatch: null });
    for (const op of ['GetObject', 'HeadObject']) {
      for (const key of ['lab.json', 'species.json']) assert.deepEqual(ask(partner, op, key), { allow: true }, `${op} ${key}`);
      assert.deepEqual(ask(partner, op, 'sites.csv'), { allow: true, rebuilt: 'sites.csv', areas: ['Area 1'], sites: [] }, op);
      assert.deepEqual(ask({ ...partner, sites: ['north-wash'] }, op, 'sites.csv'), { allow: true, rebuilt: 'sites.csv', areas: ['Area 1'], sites: ['north-wash'] }, op);
      for (const key of ['notes/a.txt', 'lab.json.bak', 'Lab.json', 'sites.csv/x']) {
        assert.equal(ask(partner, op, key).allow, false, `${op} ${key}`);
        assert.equal(ask(ana, op, key).allow, true, `${op} ${key}`);
      }
      assert.equal(ask({ ...partner, admin: true }, op, 'notes/a.txt').allow, true, op);
    }
    assert.equal(ask(partner, 'ListObjectsV2', '').allow, true);
  });

  test('Media/ PUTs need a signed If-None-Match: *', () => {
    assert.equal(allow('PutObject', 'sparcd-next-ana', 'Media/abc/IMG_1.JPG'), false);
    assert.equal(allow('PutObject', 'sparcd-next-ana', 'Media/abc/IMG_1.JPG', { ifNoneMatch: '"x"' }), false);
    assert.equal(allow('PutObject', 'sparcd-next-ana', 'Media/abc/IMG_1.JPG', { ifNoneMatch: '*' }), true);
    assert.equal(allow('PutObject', 'sparcd-next-ana', 'observations.csv'), true);
  });

  test("an owner can't write a helper's tags file in their own bucket; a share's drop box stays", () => {
    assert.equal(allow('PutObject', 'sparcd-next-ana', 'tags/owl-canyon_2026-01-01/ben.csv'), false);
    assert.equal(allow('PutObject', 'sparcd-next-ana', 'tags/owl-canyon_2026-01-01/ana.csv'), false);
    assert.equal(decide({ ...ana, admin: true }, { op: 'PutObject', bucket: 'sparcd-next-ana', key: 'tags/x/ben.csv', settingsBucket: 'sparcd-next-settings', ifNoneMatch: null }).allow, false);
    assert.equal(allow('GetObject', 'sparcd-next-ana', 'tags/owl-canyon_2026-01-01/ben.csv'), true);
    assert.equal(allow('PutObject', 'sparcd-next-ana', 'shared/abc/tags/ben.csv'), true);
  });

  test('a paused person gets nothing', () => {
    const paused = { code: 'ana', status: 'paused' };
    assert.equal(decide(paused, { op: 'GetObject', bucket: 'sparcd-next-ana', key: 'x', settingsBucket: 's' }).allow, false);
  });

  test('long presigns only for thumbs, views and shared/', () => {
    const sha = 'a'.repeat(64);
    assert.equal(presignLimit(`Media/${sha}/thumb.jpg`), 604800);
    assert.equal(presignLimit(`Media/${sha}/view.jpg`), 604800);
    assert.equal(presignLimit('shared/k3x/media.csv'), 604800);
    assert.equal(presignLimit(`Media/${sha}/IMG_0001.JPG`), 7200);
    assert.equal(presignLimit(`Media/${sha}/thumb.jpg.bak`), 7200);
    assert.equal(presignLimit('Media/ABC/thumb.jpg'), 7200);
    assert.equal(presignLimit('observations.csv'), 7200);
  });

  test('only successful presigned Media/ GETs are cached', () => {
    assert.equal(cacheControl('GetObject', 'Media/x/view.jpg', 206, true), 'private, max-age=7200, immutable');
    assert.equal(cacheControl('GetObject', 'Media/x/view.jpg', 404, true), 'no-store');
    assert.equal(cacheControl('HeadObject', 'Media/x/view.jpg', 200, true), 'no-store');
    assert.equal(cacheControl('GetObject', 'media.csv', 200, true), 'no-store');
  });
});

describe('settings listings show only what the caller may read', () => {
  const page = (keys, nextToken = null) => ({ keys: keys.map((key) => ({ key, size: 1, etag: '"e"' })), commonPrefixes: [], nextToken });
  const STORED = ['access/people/ana.json', 'access/sites.csv', 'lab.json', 'notes/a.txt', 'notes/b.txt', 'sites.csv', 'species.json'];
  /** A bucket of `STORED`, in pages of `size`, that never groups by a delimiter. */
  const upstream = (size = 1000, calls = []) => ({
    async listPage(bucket, { prefix, delimiter, startAfter, maxKeys }) {
      calls.push({ prefix, delimiter, startAfter, maxKeys });
      const after = STORED.filter((key) => key.startsWith(prefix) && (startAfter === undefined || key > startAfter));
      return page(after.slice(0, size), after.length > size ? 'more' : null);
    },
  });
  const list = (options = {}) => listSettings({ upstream: upstream(), bucket: 's', prefix: '', delimiter: '', maxKeys: 1000, ...options });
  const names = ({ keys, commonPrefixes }) => [...keys.map((k) => k.key), ...commonPrefixes];

  test('access/ never comes back, and the walk jumps the tree in one move', async () => {
    const calls = [];
    const got = await list({ upstream: upstream(2, calls) });
    assert.deepEqual(names(got), ['lab.json', 'notes/a.txt', 'notes/b.txt', 'sites.csv', 'species.json']);
    assert.deepEqual(calls.map((c) => c.startAfter), [undefined, afterTree('access/'), 'notes/a.txt', 'sites.csv']);
    assert.equal(calls.every((c) => c.delimiter === undefined), true);
  });

  test('folders are grouped from the keys outside access/ alone, whatever the delimiter', async () => {
    assert.deepEqual(names(await list({ delimiter: '/' })), ['lab.json', 'sites.csv', 'species.json', 'notes/']);
    // Grouped upstream, "acce" would show that access/ is there.
    assert.deepEqual(names(await list({ delimiter: 'e' })), ['lab.json', 'note', 'site', 'spe']);
  });

  test('a page ends at max-keys and the next starts after it, a folder listed once', async () => {
    const first = await list({ delimiter: '/', maxKeys: 2 });
    assert.deepEqual([names(first), first.truncated, first.nextToken], [['lab.json', 'notes/'], true, 'notes/b.txt']);
    const next = await list({ delimiter: '/', maxKeys: 2, after: first.nextToken });
    assert.deepEqual([names(next), next.truncated], [['sites.csv', 'species.json'], false]);
    // A page that ended inside a folder doesn't list it again.
    assert.deepEqual(names(await list({ delimiter: '/', after: 'notes/a.txt' })), ['sites.csv', 'species.json']);
  });

  test('start-after holds for keys and folders alike: a folder at or before it is not listed', async () => {
    assert.deepEqual(names(await list({ delimiter: '/', after: 'm' })), ['sites.csv', 'species.json', 'notes/']);
    assert.deepEqual(names(await list({ delimiter: '/', after: 'notes/' })), ['sites.csv', 'species.json']);
    assert.deepEqual(names(await list({ delimiter: 'e', after: 'site' })), ['spe']);
  });

  describe('for a login that reads only lab.json, species.json and sites.csv', () => {
    const named = (options = {}, calls = []) => listNamed({
      upstream: upstream(1000, calls), bucket: 's', names: [...VIEWER_SETTINGS], prefix: '', delimiter: '', maxKeys: 1000, ...options,
    });

    test('each is looked up by name, with its time, tag and size, and the bucket is never walked', async () => {
      const calls = [];
      const got = await named({}, calls);
      assert.deepEqual([names(got), got.truncated, got.nextToken], [['lab.json', 'sites.csv', 'species.json'], false, null]);
      assert.deepEqual(got.keys[0], { key: 'lab.json', size: 1, etag: '"e"' });
      assert.deepEqual(calls.map((c) => [c.prefix, c.maxKeys, c.startAfter]).sort(),
        [['lab.json', 1, undefined], ['sites.csv', 1, undefined], ['species.json', 1, undefined]]);
      // Only the names under the prefix are looked up, and a name is listed only when it is a key.
      const under = [];
      assert.deepEqual(names(await named({ prefix: 'sp' }, under)), ['species.json']);
      assert.deepEqual(under.map((c) => c.prefix), ['species.json']);
      assert.deepEqual(names(await named({ names: ['lab', 'notes/'] })), []);
    });

    test('one page, from start-after, at most max-keys long, with no continuation token', async () => {
      const first = await named({ maxKeys: 1 });
      assert.deepEqual([names(first), first.truncated, first.nextToken], [['lab.json'], true, null]);
      const next = await named({ startAfter: 'lab.json', maxKeys: 1 });
      assert.deepEqual([names(next), next.truncated, next.nextToken], [['sites.csv'], true, null]);
      assert.deepEqual([names(await named({ startAfter: 'sites.csv' })), names(await named({ startAfter: 'species.json' }))], [['species.json'], []]);
    });

    test('grouped by the delimiter as any listing is, start-after included', async () => {
      assert.deepEqual(names(await named({ delimiter: '/' })), ['lab.json', 'sites.csv', 'species.json']);
      assert.deepEqual(names(await named({ delimiter: 'e' })), ['lab.json', 'site', 'spe']);
      assert.deepEqual(names(await named({ delimiter: 'e', startAfter: 'site' })), ['spe']);
    });
  });

  test('the continuation token is ours and round-trips', () => {
    assert.equal(decodeListingToken(encodeListingToken('sites.csv')), 'sites.csv');
    assert.equal(decodeListingToken('not base64url!'), null);
  });
});

describe('passwords', () => {
  test('the word list is unique, plain and at least 2^10 long', () => {
    assert.equal(new Set(WORDS).size, WORDS.length);
    assert.ok(WORDS.length >= 1024, `${WORDS.length} words`);
    for (const word of WORDS) assert.match(word, /^[a-z]{3,7}$/);
  });

  test('four words joined by hyphens', () => {
    assert.match(newPassword(), /^[a-z]+-[a-z]+-[a-z]+-[a-z]+$/);
  });

  test('a wrapped password round-trips and only under its master key', async () => {
    const key = await loadMasterKey(Buffer.alloc(32, 7).toString('base64'));
    const other = await loadMasterKey(Buffer.alloc(32, 8).toString('base64'));
    const wrapped = await wrapSecret(key, 'maple-river-stone-cloud');
    assert.match(wrapped, /^v1\.[\w-]+\.[\w-]+$/);
    assert.equal(await unwrapSecret(key, wrapped), 'maple-river-stone-cloud');
    await assert.rejects(unwrapSecret(other, wrapped));
    assert.throws(() => loadMasterKey('c2hvcnQ='), /32 bytes/);
  });
});

test('If-Match loses its quotes on the way to RGW, and * survives', () => {
  assert.equal(normalizeIfMatch('"abc"'), 'abc');
  assert.equal(normalizeIfMatch('*'), '*');
  // Caddy's compression adds -gzip/-zstd to the tag a client reads and echoes back.
  assert.equal(normalizeIfMatch('"abc-gzip"'), 'abc');
  assert.equal(normalizeIfMatch('"abc-3"'), 'abc-3');
  assert.equal(withoutEncoding('"abc-zstd"'), '"abc"');
  assert.equal(entityTag('"abc-br"'), 'abc');
});

describe('settings put', () => {
  const EXACT = 'locationID,locationName,latitude,longitude,deploymentGroups\r\n'
    + 'juniper-draw,"Juniper Draw, upper",31.84213,-110.61942,area:East Range\r\n'
    + 'cholla-flat,Cholla Flat,31.75,-110.6,\r\n';

  /** The CLI against an in-memory settings bucket; `files` are written to a folder and put in that order. */
  async function setup(t, stored = {}) {
    const store = new Map(Object.entries(stored));
    const puts = [];
    t.mock.method(globalThis, 'fetch', async (req) => {
      const key = decodeURIComponent(new URL(req.url).pathname).replace('/sparcd-next-settings/', '');
      if (req.method === 'PUT') {
        const body = Buffer.from(await req.arrayBuffer()).toString('utf8');
        store.set(key, body);
        puts.push(key);
        return new Response('', { headers: { etag: '"e"' } });
      }
      return store.has(key) ? new Response(store.get(key), { headers: { etag: '"e"' } }) : new Response('', { status: 404 });
    });
    const dir = mkdtempSync(join(tmpdir(), 'gate-settings-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const admin = openAdmin({ UPSTREAM: 'https://objects.example.org', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's', DATA_KEY: 'none' });
    const put = (files) => admin.putSettings(Object.entries(files).map(([name, text]) => {
      writeFileSync(join(dir, name), text);
      return join(dir, name);
    }));
    return { store, puts, put };
  }

  test('without sitePositionDecimals people read the sites as given', async (t) => {
    const { store, put } = await setup(t);
    await put({ 'lab.json': '{"title":"t"}', 'sites.csv': EXACT });
    assert.equal(store.get('sites.csv'), EXACT);
    assert.equal(store.get('access/sites.csv'), EXACT);
  });

  test('with sitePositionDecimals the exact list stays in access/ and people read it rounded', async (t) => {
    const { store, put } = await setup(t, { 'lab.json': '{"title":"t","sitePositionDecimals":2}' });
    await put({ 'sites.csv': EXACT });
    assert.equal(store.get('access/sites.csv'), EXACT);
    assert.equal(store.get('sites.csv'), 'locationID,locationName,latitude,longitude,coordinateUncertainty,deploymentGroups\n'
      + 'juniper-draw,"Juniper Draw, upper",31.84,-110.62,800,area:East Range\n'
      + 'cholla-flat,Cholla Flat,31.75,-110.60,800,\n');

    await put({ 'lab.json': '{"title":"t","sitePositionDecimals":1}', 'sites.csv': EXACT });
    assert.match(store.get('sites.csv'), /^juniper-draw,"Juniper Draw, upper",31\.8,-110\.6,8000,/m);
  });

  test('a new lab.json re-publishes the sites from access/', async (t) => {
    const { store, put } = await setup(t, { 'access/sites.csv': EXACT, 'sites.csv': 'stale' });
    await put({ 'lab.json': '{"title":"t","sitePositionDecimals":0}' });
    assert.match(store.get('sites.csv'), /^juniper-draw,"Juniper Draw, upper",32,-111,80000,/m);
    await put({ 'lab.json': '{"title":"t"}' });
    assert.equal(store.get('sites.csv'), EXACT);
    assert.equal(store.get('lab.json'), '{"title":"t"}');
  });

  test('a lab whose sites predate access/sites.csv keeps them exact there when it starts rounding', async (t) => {
    const { store, put } = await setup(t, { 'sites.csv': EXACT });
    await put({ 'lab.json': '{"title":"t","sitePositionDecimals":3}' });
    assert.equal(store.get('access/sites.csv'), EXACT);
    assert.match(store.get('sites.csv'), /^juniper-draw,"Juniper Draw, upper",31\.842,-110\.619,80,/m);
  });

  test('bad positions or settings are refused before anything is written', async (t) => {
    const { puts, put } = await setup(t, { 'lab.json': '{"title":"t","sitePositionDecimals":1}' });
    const bad = (from, to) => EXACT.replace(from, to);
    await assert.rejects(put({ 'species.json': '[]', 'sites.csv': bad('31.75', '95') }), /line 3: latitude "95"/);
    await assert.rejects(put({ 'sites.csv': bad('-110.61942', 'west') }), /line 2: longitude "west"/);
    await assert.rejects(put({ 'sites.csv': bad('31.75', '') }), /latitude ""/);
    await assert.rejects(put({ 'lab.json': '{"sitePositionDecimals":6}', 'sites.csv': EXACT }), /sitePositionDecimals/);
    await assert.rejects(put({ 'lab.json': '{"sitePositionDecimals":1.5}' }), /sitePositionDecimals/);
    await assert.rejects(put({ 'lab.json': '{"volunteerSites":"no"}' }), /volunteerSites/);
    assert.deepEqual(puts, []);
  });

  test('a list the Uploader could not read, or a stored lab.json out of range, is refused before anything is written', async (t) => {
    const { puts, put } = await setup(t, { 'lab.json': '{"title":"t","sitePositionDecimals":6}' });
    await assert.rejects(put({ 'sites.csv': EXACT }), /sitePositionDecimals/);
    await assert.rejects(put({ 'sites.csv': EXACT.replace('locationName', 'name') }), /no locationName column/);
    await assert.rejects(put({ 'sites.csv': EXACT.replace('deploymentGroups', 'latitude') }), /repeats a column/);
    const withUncertainty = 'locationID,locationName,latitude,longitude,coordinateUncertainty\nowl,Owl,31.8,-110.6,about 10 km\n';
    await assert.rejects(put({ 'sites.csv': withUncertainty }), /coordinateUncertainty "about 10 km"/);
    assert.deepEqual(puts, []);
  });

  test('a write storage refuses stops the command, so the public list never runs ahead of access/', async (t) => {
    const { store, put } = await setup(t);
    globalThis.fetch.mock.mockImplementation(async (req) => (req.method === 'PUT'
      ? new Response('', { status: 409 })
      : new Response('', { status: 404 })));
    await assert.rejects(put({ 'sites.csv': EXACT }), /refused access\/sites\.csv/);
    assert.equal(store.has('sites.csv'), false);
  });

  test('a site list whose published copy failed is published when the same save is sent again', async () => {
    const store = new Map([['access/sites.csv', { text: EXACT, etag: '"1"' }], ['sites.csv', { text: EXACT, etag: '"1"' }]]);
    let fails = 1;
    const settings = makeSettings({
      settingsBucket: 'sparcd-next-settings',
      upstream: {
        url: (_, key) => key,
        async send(key) {
          const got = store.get(key);
          return got ? new Response(got.text, { headers: { etag: got.etag } }) : new Response('', { status: 404 });
        },
        async put(_, key, bytes, { ifMatch }) {
          if (key === 'sites.csv' && fails-- > 0) throw new Error('storage hung up');
          if (ifMatch && store.get(key)?.etag !== ifMatch) return false;
          const etag = `"${bytes.length}"`;
          store.set(key, { text: bytes.toString(), etag });
          return etag;
        },
      },
    });
    const save = (text) => settings.put(new Map([['sites.csv', Buffer.from(text)]]), { 'sites.csv': { ifMatch: '"1"' } });
    const changed = `${EXACT}agave-tank,Agave Tank,31.7,-110.5,\r\n`;
    await assert.rejects(save(changed), /hung up/);
    assert.deepEqual(await save(changed), { 'sites.csv': store.get('access/sites.csv').etag });
    assert.equal(store.get('sites.csv').text, changed);
    // Anything else sent with the old tag is still someone overwriting a list they haven't seen.
    await assert.rejects(save(EXACT.replace('Cholla', 'Choya')), { status: 412 });
    assert.equal(store.get('access/sites.csv').text, changed);
  });
});
