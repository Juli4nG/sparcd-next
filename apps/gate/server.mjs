// The gate. One project key upstream, one login per person.
//
// Every request arrives signed with the person's password. The gate verifies
// it, checks it against rules.mjs, then signs it again with the project key,
// which never leaves this process. Caddy fronts it on the same origin as the
// apps and passes Host through unchanged, because Host is what the caller signed.

import { createHash } from 'node:crypto';
import { createServer, STATUS_CODES } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import {
  verifySignature, peekAccessKeyId, escapeXml, DROP_FROM_CLIENT, EMPTY_SHA256,
} from './sigv4.mjs';
import {
  makeGuard, bucketFromPath, keyFromPath, namesOtherBucket,
  safeKeySegments, safeRequestTarget,
} from './namespace.mjs';
import {
  classify, decide, mayUpload, ownBucket, presignLimit, cacheControl, settingsPrefixAllowed,
  BACKUPS_BUCKET, BUCKET_PREFIX, NOT_YOURS, PERSON_CODE, RESERVED_CODES, SITES, VIEWER_SETTINGS,
} from './rules.mjs';
import { dropTooLarge, makeDropbox, TOO_LARGE } from './dropbox.mjs';
import { makeLabTagging } from './labtagging.mjs';
import { buildListing, decodeListingToken, listNamed, listSettings } from './listing.mjs';
import { makePeople, makeRegistry, loadMasterKey, wrapSecret } from './people.mjs';
import { makeRemovals } from './removals.mjs';
import { makeSettings } from './settings.mjs';
import { apiRoute, makeApi } from './admin.mjs';
import { makeUpstream, normalizeIfMatch, withoutEncoding, loadDataKey, discardBody, entityTag } from './upstream.mjs';

// Ordinary headers that may travel upstream, and only when the caller signed
// them. `range` on a GET is the one exception, in proxyFetch.
const FORWARD_HEADERS = new Set([
  'content-type', 'content-md5', 'cache-control', 'content-disposition',
  'content-encoding', 'content-language', 'expires',
  'range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since',
]);

// The `x-amz-*` allowlist. Anything else is refused rather than stripped, so a
// client that grows a new header fails visibly.
const AMZ_FORWARD_PREFIXES = ['x-amz-meta-', 'x-amz-checksum-'];
const AMZ_FORWARD_EXACT = new Set(['x-amz-sdk-checksum-algorithm']);
const AMZ_ACCEPT_AND_DROP = new Set([...DROP_FROM_CLIENT, 'x-amz-user-agent']);
const forwardableAmz = (name) =>
  AMZ_FORWARD_EXACT.has(name) || AMZ_FORWARD_PREFIXES.some((p) => name.startsWith(p));

// What may come back. `Server`, `x-amz-id-2` and the like hint at the storage
// behind this; `content-encoding` is absent because fetch has decoded the body.
const RESPONSE_HEADERS = new Set([
  'content-type', 'content-length', 'etag', 'last-modified', 'content-range',
  'accept-ranges', 'content-disposition', 'x-amz-request-id', 'x-amz-version-id',
]);
const OBJECT_CSP = "sandbox; default-src 'none'";
/** The lists an app may send compressed, and the header that says one is (GATE.md, Compressed lists). */
const LISTS = /^(deployments|media|observations)\.csv$/;
const LIST_ENCODING = 'x-amz-sparcd-list-encoding';
const RESPONSE_PREFIXES = ['x-amz-meta-', 'x-amz-checksum-'];

export function configFromEnv(env = process.env) {
  return {
    upstream: env.UPSTREAM,
    region: env.S3_REGION,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    masterKey: env.ACCESS_MASTER_KEY,
    dataKey: env.DATA_KEY,
    settingsBucket: env.SETTINGS_BUCKET,
    allow: env.BUCKET_ALLOW,
    allowedHosts: env.ALLOWED_HOSTS,
    port: env.PORT && Number(env.PORT),
    maxBodyBytes: env.MAX_BODY_BYTES && Number(env.MAX_BODY_BYTES),
    maxBufferedBytes: env.MAX_BUFFERED_BYTES && Number(env.MAX_BUFFERED_BYTES),
    tableCacheBytes: env.TABLE_CACHE_BYTES && Number(env.TABLE_CACHE_BYTES),
  };
}

export function withDefaults(input) {
  const config = {
    region: 'us-east-1',
    settingsBucket: 'sparcd-next-settings',
    allow: 'sparcd-next-*',
    port: 8787,
    maxBodyBytes: 268435456,
    maxBufferedBytes: 536870912,
    bodyIdleMs: 10000,
    stallMs: 60000,
    receiveMs: 300000,
    lingerMs: 5000,
    pollMs: 5000,
    staleMs: 30000,
    ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== '')),
  };
  const suffix = config.settingsBucket.slice(BUCKET_PREFIX.length);
  if (!config.settingsBucket.startsWith(BUCKET_PREFIX) || config.settingsBucket === BACKUPS_BUCKET
      || (PERSON_CODE.test(suffix) && !RESERVED_CODES.has(suffix))) {
    throw new Error('SETTINGS_BUCKET must start with sparcd-next- and cannot be a person\'s bucket or the backups');
  }
  return config;
}

export async function createGate(input) {
  const config = withDefaults(input);
  const allowedHosts = new Set(
    String(config.allowedHosts ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  );
  if (allowedHosts.size === 0) {
    throw new Error('ALLOWED_HOSTS is required: SigV4 binds a signature to the Host dialled');
  }
  const inNamespace = makeGuard(config.allow);
  if (!inNamespace(config.settingsBucket)) throw new Error('SETTINGS_BUCKET is outside BUCKET_ALLOW');

  const log = config.log ?? ((message, err) => {
    process.stderr.write(`[gate] ${message}${err ? `: ${err?.message ?? err}` : ''}\n`);
  });

  const upstream = makeUpstream({
    endpoint: config.upstream,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    dataKey: loadDataKey(config.dataKey),
    timeoutMs: config.upstreamTimeoutMs,
  });
  const { settingsBucket } = config;
  const masterKey = await loadMasterKey(config.masterKey);
  const people = makePeople({
    upstream,
    settingsBucket,
    masterKey,
    pollMs: config.pollMs,
    staleMs: config.staleMs,
  });
  await people.refresh();
  const decideDrop = makeDropbox({ upstream, people });
  const labTagging = makeLabTagging({ upstream, people, settingsBucket, log, tableBytes: config.tableCacheBytes });
  const api = makeApi({
    settingsBucket,
    people,
    registry: makeRegistry({
      upstream, settingsBucket, inNamespace, wrap: (password) => wrapSecret(masterKey, password),
    }),
    settings: makeSettings({ upstream, settingsBucket }),
    labTagging,
    removals: makeRemovals({ upstream, people, labTagging, inNamespace }),
    log,
  });

  // The ceiling on request bodies held in memory at once, charged as bytes
  // arrive rather than against a declared Content-Length, which costs the
  // sender nothing. Each person gets at most a quarter, or one whole body
  // when that is bigger, so a single video at the body limit still fits.
  const budget = makeBudget(config.maxBufferedBytes);
  const perKeyCap = Math.max(config.maxBodyBytes, Math.floor(config.maxBufferedBytes / 4));
  let settingsListings = 0;

  const server = createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    handle(req, res).catch((err) => {
      // The client left and took its upstream request with it.
      if (res.destroyed || err.name === 'AbortError') return res.destroy();
      // The detail goes to the operator, never to the caller.
      log('request failed', err);
      if (res.headersSent) return res.destroy();
      cutOffAfter(req, res, config.lingerMs);
      const [status, code, message] = err.name === 'TimeoutError'
        ? [504, 'GatewayTimeout', 'upstream request timed out']
        : [500, 'InternalError', 'the request could not be completed'];
      return req.url.startsWith('/-/') ? respondJson(res, status, { error: message }) : respondXml(res, status, code, message);
    });
  });
  server.on('clientError', (err, socket) => socket.destroy());
  // Node's one deadline for every request would have to be as long as the biggest upload. Each
  // request with a body gets its own instead, in handle.
  server.requestTimeout = 0;

  async function handle(req, res) {
    const unread = Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined;
    const deadline = unread ? receiveBy(req, config.receiveMs) : () => {};
    const closeAfter = () => unread && cutOffAfter(req, res, config.lingerMs);

    // origin-form only, judged on the raw bytes: an absolute-form or `//host`
    // target would change the Host the signature is checked against.
    if (!safeRequestTarget(req.url)) {
      closeAfter();
      return respondXml(res, 400, 'InvalidURI', 'request target must be origin-form');
    }
    const host = String(req.headers.host ?? '').toLowerCase();
    if (!allowedHosts.has(host)) {
      closeAfter();
      return respondXml(res, 403, 'AccessDenied', 'unknown host');
    }
    const url = new URL(req.url, `http://${host}`);
    if (url.host !== host) {
      closeAfter();
      return respondXml(res, 400, 'InvalidURI', 'request target must be origin-form');
    }

    const isApi = url.pathname.startsWith('/-/');
    const refuse = (status, code, message) => {
      closeAfter();
      return isApi ? respondJson(res, status, { error: message }) : respondXml(res, status, code, message);
    };
    if (new Set(url.searchParams.keys()).size !== url.searchParams.size) {
      return refuse(403, 'AccessDenied', 'duplicate query parameter');
    }
    const bodyless = req.method === 'GET' || req.method === 'HEAD';
    if (bodyless && (Number(req.headers['content-length'] ?? 0) !== 0
        || req.headers['transfer-encoding'] !== undefined)) {
      return refuse(400, 'InvalidRequest', 'GET and HEAD cannot carry a request body');
    }
    if (isApi && url.pathname === '/-/health' && req.method === 'GET') {
      return respondJson(res, 200, { ok: true });
    }
    const route = isApi ? apiRoute(req.method, url.pathname) : null;
    if (isApi && !route) return refuse(404, 'NotFound', 'not found');

    if (!people.fresh()) return refuse(503, 'ServiceUnavailable', 'access data could not be refreshed');

    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) headers.set(name, value.join(','));
      else if (value !== undefined) headers.set(name, value);
    }

    // Resolve the person before reading a byte of body: an unknown or paused
    // login costs a map lookup, not a buffered upload.
    const claimed = peekAccessKeyId({ headers, url });
    const claimedPerson = claimed ? people.get(claimed) : null;
    if (!claimedPerson) return refuse(403, 'InvalidAccessKeyId', 'unknown login');
    if (claimedPerson.status !== 'active') return refuse(403, 'AccessDenied', `login is ${claimedPerson.status}`);

    const maxBody = route?.maxBody ?? config.maxBodyBytes;
    const tooLarge = route ? `the body is over ${maxBody} bytes` : 'request body exceeds MAX_BODY_BYTES';
    if (!bodyless && Number(req.headers['content-length'] ?? 0) > maxBody) {
      return refuse(413, 'EntityTooLarge', tooLarge);
    }
    if (dropTooLarge(claimedPerson, {
      method: req.method,
      bucket: bucketFromPath(url.pathname),
      key: keyFromPath(url.pathname),
      length: Number(req.headers['content-length'] ?? 0),
    })) return refuse(403, 'AccessDenied', TOO_LARGE);
    // The signature is checked before the body is read, so a login name alone
    // never gets memory held for it.
    const verified = await verifySignature({
      method: req.method, url, headers,
      lookupSecret: (id) => people.secret(id),
      allowPresigned: !isApi,
    });
    // Verification can yield while the socket closes, before we can watch it.
    if (res.destroyed) return;
    if (verified.error) return refuse(403, 'SignatureDoesNotMatch', verified.error);
    const person = people.get(verified.accessKeyId);
    if (person?.status !== 'active') return refuse(403, 'AccessDenied', 'login is not active');
    if (route?.admin && person.admin !== true) return refuse(403, 'AccessDenied', 'this login is not an admin');
    // An unsigned header is one someone else added to a captured request.
    const signedHeader = (name) => (verified.signedHeaders.has(name) ? headers.get(name) : null);
    // A file of one's own that the rules let through gets at least as long as the Uploader gives a photo of its declared
    // length (primaryPutMs in apps/uploader/src/send/shards.ts). That goes for the lists too, megabytes for someone with
    // many photos. A body that stops arriving is still the 408's.
    if (req.headers['content-length'] !== undefined) {
      const bucket = bucketFromPath(url.pathname);
      const key = keyFromPath(url.pathname);
      const op = classify({ method: req.method, bucket, key, query: url.searchParams, headers });
      if (op === 'PutObject' && bucket === ownBucket(person.code) && mayUpload(person) && inNamespace(bucket) && safeKeySegments(key)
          && decide(person, { op, bucket, key, settingsBucket: config.settingsBucket, ifNoneMatch: signedHeader('if-none-match') }).allow) {
        deadline(Math.max(config.receiveMs, 60_000 + Math.ceil(Number(req.headers['content-length']) / 8)));
      }
    }

    // A client that leaves stops the upstream request, which may still be
    // sending its body; the body's charge is released once that has settled.
    const left = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) left.abort();
    });
    let account = null;
    const startedAt = Date.now();
    try {
      let body;
      let bodyHash = EMPTY_SHA256;
      if (!bodyless) {
        account = budget.open(verified.accessKeyId, perKeyCap);
        const read = await readBody(req, maxBody, account, config.bodyIdleMs);
        // Nothing else says why an upload stopped or a list wasn't saved.
        if (read.error) {
          log(`${person.code} ${req.method} ${isApi ? url.pathname : fileKind(keyFromPath(url.pathname))}: body ${read.error} after `
            + `${Math.round((Date.now() - startedAt) / 1000)} s, ${read.size} of ${req.headers['content-length'] ?? '?'} bytes`);
        }
        const refuseBody = (status, code, message) => {
          res.setHeader('Connection', 'close');
          res.on('finish', () => req.destroy());
          return isApi ? respondJson(res, status, { error: message }) : respondXml(res, status, code, message);
        };
        if (read.error === 'too-large') return refuseBody(413, 'EntityTooLarge', tooLarge);
        if (read.error === 'busy') return refuseBody(503, 'SlowDown', 'too much request body in flight');
        if (read.error === 'idle') return refuseBody(408, 'RequestTimeout', 'the request body stalled');
        if (read.error) return undefined;
        ({ body, hash: bodyHash } = read);
      }
      // The signature covers the declared hash, not the bytes. Checking the
      // declaration against the body stops a captured PUT being replayed inside
      // the window with different contents.
      if (!verified.presigned && bodyHash !== verified.payloadHash) {
        return refuse(403, 'SignatureDoesNotMatch', 'body does not match x-amz-content-sha256');
      }

      if (route) {
        const out = await api(route, person, {
          body: Buffer.concat(body ?? []),
          ifMatch: signedHeader('if-match'),
          ifNoneMatch: signedHeader('if-none-match'),
        });
        return respond(res, out.status, out.contentType ?? 'application/json', out.bytes ?? JSON.stringify(out.json), out.headers);
      }
      return await handleS3({ req, res, url, headers, signedHeader, body, account, person, verified, left });
    } finally {
      account?.release();
    }
  }

  async function handleS3({ req, res, url, headers, signedHeader, body, account, person, verified, left }) {
    const { signal } = left;
    const bucket = bucketFromPath(url.pathname);
    const key = keyFromPath(url.pathname);
    const denied = (reason) => {
      log(`denied ${person.code} ${req.method} ${bucket ?? '-'}: ${reason}`);
      return respondXml(res, 403, 'AccessDenied', reason);
    };

    if (!bucket) return denied(url.pathname === '/' ? 'ListBuckets is not served' : 'invalid bucket name');
    if (!inNamespace(bucket)) return denied('bucket is outside the namespace');
    if (key === null || !safeKeySegments(key)) return denied('unusable object key');
    const zipped = req.method === 'PUT' && bucket === ownBucket(person.code) && LISTS.test(key) && headers.get(LIST_ENCODING) === 'gzip';
    for (const [name] of headers) {
      if (!name.startsWith('x-amz-') || (zipped && name === LIST_ENCODING)) continue;
      if (AMZ_ACCEPT_AND_DROP.has(name) || forwardableAmz(name)) continue;
      return denied(`header not accepted: ${name}`);
    }
    // RGW compares bare tags, so their quotes come off on the way up; a quoted
    // "*" would arrive as the wildcard, a different condition from the one signed.
    for (const name of ['if-match', 'if-none-match']) {
      const tags = (headers.get(name) ?? '').split(',').map((tag) => tag.trim());
      if (tags.some((tag) => tag !== '*' && normalizeIfMatch(tag).trim() === '*')) {
        return respondXml(res, 400, 'InvalidArgument', `${name} cannot carry the entity tag "*"`);
      }
    }
    const longest = presignLimit(key, bucket === ownBucket(person.code));
    if (verified.presigned && verified.expires > longest) {
      return denied(`X-Amz-Expires exceeds ${longest} s for this key`);
    }

    const op = classify({ method: req.method, bucket, key, query: url.searchParams, headers });
    const request = {
      op, bucket, key,
      presigned: verified.presigned,
      query: url.searchParams,
      // Unsigned ones never go upstream, and a browser adds some itself,
      // such as Cache-Control on a no-store fetch.
      forwards: [...headers.keys()].filter((name) => verified.signedHeaders.has(name)
        && (FORWARD_HEADERS.has(name) || forwardableAmz(name))),
      bytes: body?.reduce((n, part) => n + part.length, 0) ?? 0,
      body,
      contentType: signedHeader('content-type'),
      ifMatch: signedHeader('if-match'),
      ifNoneMatch: signedHeader('if-none-match'),
    };
    let verdict = decide(person, { ...request, settingsBucket: config.settingsBucket });
    // A share link is the share's files in the owner's own bucket; a helper's tags back are dropbox.mjs's.
    if (verdict.allow && op === 'PutObject' && bucket === ownBucket(person.code)
        && (key === 'shares.json' || key.startsWith('shared/')) && !(await labTagging.mayShare(person))) {
      return denied('in this lab only admins make share links');
    }
    if (verdict.reason === NOT_YOURS) {
      verdict = await labTagging.decideLab(person, request);
      if (verdict.reason === NOT_YOURS) verdict = await decideDrop(person, request);
    }
    if (verdict.status === 412) return respondXml(res, 412, 'PreconditionFailed', verdict.reason);
    if (!verdict.allow) return denied(verdict.reason);

    if (op === 'ListObjectsV2' && bucket === config.settingsBucket) {
      return handleSettingsListing({ res, url, bucket, person, denied, signal });
    }

    if (verdict.rebuilt) {
      const got = await labTagging.answer(verdict, bucket, url.searchParams.get('prefix') ?? '');
      if (got === undefined) return respondXml(res, 404, 'NoSuchKey', 'Not Found');
      if (got === null) return denied(`${verdict.rebuilt} in that bucket is unusable`);
      if (!got.etag) return respond(res, 200, got.contentType, got.body);
      const tagged = { etag: got.etag, 'content-security-policy': OBJECT_CSP };
      if (entityTag(headers.get('if-none-match')) === entityTag(got.etag)) {
        res.writeHead(304, { ...tagged, 'cache-control': 'no-store' });
        return res.end();
      }
      return respond(res, 200, got.contentType, got.body, tagged);
    }

    // Only the query changes on the way upstream; the path goes as signed, and
    // the equality check is the traversal guard.
    const target = new URL(upstream.origin);
    target.pathname = url.pathname;
    if (target.pathname !== url.pathname) return denied('request path is not canonical');
    for (const [k, v] of url.searchParams) {
      // RGW answers 501 for parameters it does not know, and the AWS SDK adds
      // `?x-id=<Operation>` to everything.
      if (k === 'x-id' || k.startsWith('X-Amz-')) continue;
      target.searchParams.append(k, v);
    }
    const out = new Headers();
    for (const [name, value] of headers) {
      if (AMZ_ACCEPT_AND_DROP.has(name)) continue;
      // An unsigned header is one someone else added to a captured request.
      // `range` on a GET only narrows a read the signature already allows,
      // and a presigned URL signs nothing but `host`.
      if (!verified.signedHeaders.has(name) && !(name === 'range' && req.method === 'GET')) continue;
      if (!(FORWARD_HEADERS.has(name) || forwardableAmz(name))) continue;
      out.set(name, name === 'if-match' ? normalizeIfMatch(value) : name === 'if-none-match' ? withoutEncoding(value) : value);
    }
    if (body) out.set('x-amz-content-sha256', verified.payloadHash);
    if (zipped) {
      const list = await unzip(body, config.maxBodyBytes, account);
      if (list.error === 'too-large') return respondXml(res, 413, 'EntityTooLarge', 'the list is over MAX_BODY_BYTES');
      if (list.error === 'busy') return respondXml(res, 503, 'SlowDown', 'too much request body in flight');
      if (list.error) return respondXml(res, 400, 'InvalidRequest', 'the body is not gzip');
      out.set('x-amz-content-sha256', list.hash);
      body = list.body;
    }
    const upstreamRes = await upstream.send(target, { method: req.method, headers: out, body, signal, streamed: op === 'GetObject' })
      .finally(() => {
        // So others see new photos and rows, and lose ones just tagged Human, at once.
        if (op === 'PutObject') labTagging.forget(bucket, key);
      });

    try {
      if (res.destroyed) return;
      if (!upstreamRes.ok && upstreamRes.status !== 304) return await respondUpstreamError(res, upstreamRes);

      const responseHeaders = pickHeaders(upstreamRes);
      responseHeaders['cache-control'] = cacheControl(op, key, upstreamRes.status, verified.presigned);
      if (op === 'GetObject' || op === 'HeadObject') {
        responseHeaders['content-security-policy'] = OBJECT_CSP;
      }

      // Object bytes stream straight through. Everything else that has a body
      // is small XML, and the only thing that can name another bucket.
      const objectBody = op === 'GetObject' && upstreamRes.ok;
      if (req.method !== 'HEAD' && upstreamRes.status !== 304 && !objectBody) {
        const xml = await upstreamRes.text();
        if (namesOtherBucket(xml, bucket)) {
          log(`upstream response for ${bucket} named another bucket`);
          return respondXml(res, 502, 'InternalError', 'the upstream answer was unusable');
        }
        responseHeaders['content-length'] = Buffer.byteLength(xml);
        res.writeHead(upstreamRes.status, responseHeaders);
        return res.end(xml);
      }
      res.writeHead(upstreamRes.status, responseHeaders);
      if (!upstreamRes.body) return res.end();
      // Let pipeline take the body directly so a failed setup cannot orphan a
      // Node adapter whose reader can still be aborted.
      const startedAt = Date.now();
      const unwatch = watchSending(res, config.stallMs, () => left.abort(new Error(`nothing sent for ${Math.round(config.stallMs / 1000)} s`)));
      // The signal ends the wait for a client that stopped reading too, which aborting the fetch alone doesn't.
      await pipeline(upstreamRes.body, res, { signal }).catch((err) => {
        log(`${person.code} GET ${fileKind(key)} in ${bucket}: cut off after ${Math.round((Date.now() - startedAt) / 1000)} s`, signal.reason ?? err);
        res.destroy();
      }).finally(unwatch);
    } finally {
      await discardBody(upstreamRes);
    }
  }

  async function handleSettingsListing({ res, url, bucket, person, denied, signal }) {
    const prefix = url.searchParams.get('prefix') ?? '';
    if (!settingsPrefixAllowed(prefix)) return denied('access/ belongs to the gate');
    if (settingsListings >= 4) return respondXml(res, 503, 'SlowDown', 'too many listings in flight');
    settingsListings += 1;
    try {
      const delimiter = url.searchParams.get('delimiter') ?? '';
      const startAfter = url.searchParams.get('start-after') ?? '';
      const requested = url.searchParams.get('max-keys') ?? '';
      const maxKeys = /^\d+$/.test(requested) ? Math.min(Number(requested), 1000) : 1000;
      // As S3 answers max-keys=0: no entries, and not truncated.
      const page = maxKeys === 0 ? { keys: [], commonPrefixes: [] }
        : mayUpload(person)
          ? await listSettings({
            upstream, bucket, prefix, delimiter, maxKeys, signal,
            after: decodeListingToken(url.searchParams.get('continuation-token')) ?? startAfter,
          })
          : await listNamed({ upstream, bucket, prefix, delimiter, maxKeys, startAfter, signal, names: [...VIEWER_SETTINGS] });
      // The stored list's size and tag are the whole list's, which a login that can't upload doesn't read.
      if (!mayUpload(person)) page.keys = page.keys.map((entry) => (entry.key === SITES ? { key: SITES } : entry));
      const xml = buildListing({ bucket, prefix, delimiter, maxKeys, ...page });
      res.writeHead(200, {
        'content-type': 'application/xml',
        'content-length': Buffer.byteLength(xml),
        'cache-control': 'no-store',
      });
      return res.end(xml);
    } catch (err) {
      if (err.cause instanceof Response) return await respondUpstreamError(res, err.cause);
      if (signal.aborted || err.name === 'TimeoutError') throw err;
      log('settings listing failed', err);
      return respondXml(res, 502, 'InternalError', 'the upstream answer was unusable');
    } finally {
      settingsListings -= 1;
    }
  }

  return {
    server,
    people,
    listen(port = config.port) {
      people.start(log);
      return new Promise((resolve, reject) => {
        const onError = (err) => { people.stop(); reject(err); };
        server.once('error', onError);
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', onError);
          resolve(server.address().port);
        });
      });
    },
    async close() {
      people.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function pickHeaders(upstreamRes) {
  const out = {};
  for (const [name, value] of upstreamRes.headers) {
    if (RESPONSE_HEADERS.has(name) || RESPONSE_PREFIXES.some((p) => name.startsWith(p))) {
      out[name] = value;
    }
  }
  return out;
}

function respondXml(res, status, code, message) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code>`
    + `<Message>${escapeXml(message)}</Message></Error>`;
  res.writeHead(status, {
    'content-type': 'application/xml',
    'content-length': Buffer.byteLength(xml),
    'cache-control': 'no-store',
  });
  res.end(xml);
}

async function respondUpstreamError(res, upstreamRes) {
  if (res.destroyed) return discardBody(upstreamRes);
  const xml = await upstreamRes.text();
  const code = /<Code>([A-Za-z]{1,64})<\/Code>/.exec(xml)?.[1] ?? 'InternalError';
  return respondXml(res, upstreamRes.status, code, STATUS_CODES[upstreamRes.status] ?? 'Upstream error');
}

function respondJson(res, status, value) {
  respond(res, status, 'application/json', JSON.stringify(value));
}

function respond(res, status, contentType, content, headers = {}) {
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(content),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(content);
}

/**
 * Destroys a request whose body hasn't all arrived `ms` after it began, as Node's requestTimeout
 * would. The function it returns moves the deadline to another time after the start.
 */
function receiveBy(req, ms) {
  const start = Date.now();
  let timer;
  const set = (limit) => {
    clearTimeout(timer);
    timer = setTimeout(() => req.complete || req.destroy(), Math.max(0, start + limit - Date.now()));
  };
  set(ms);
  req.once('end', () => clearTimeout(timer));
  req.once('close', () => clearTimeout(timer));
  return set;
}

/** What a log line calls a file. Any other name is the sender's own words, and can say which site it is. */
const fileKind = (key) => (key?.startsWith('Media/') ? 'a photo' : LISTS.test(key) ? key : 'another file');

/** Calls `stalled` when nothing has gone out to the client for `ms` or more, however slowly the rest went. Returns how to stop. */
function watchSending(res, ms, stalled) {
  let sent = res.socket?.bytesWritten;
  const timer = setInterval(() => {
    if (res.socket?.bytesWritten === sent) stalled();
    sent = res.socket?.bytesWritten;
  }, ms);
  return () => clearInterval(timer);
}

/** A gzip body's bytes and their hash, charged and limited as if they had arrived that way. */
async function unzip(body, limit, account) {
  const chunks = [];
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const chunk of Readable.from(body).pipe(createGunzip())) {
      size += chunk.length;
      if (size > limit) return { error: 'too-large' };
      if (!account.charge(chunk.length)) return { error: 'busy' };
      hash.update(chunk);
      chunks.push(chunk);
    }
  } catch {
    return { error: 'not-gzip' };
  }
  return { body: chunks, hash: hash.digest('hex') };
}

// Draining a refused body to its end would let anyone hold the connection by trickling it, and closing at once
// resets a client still sending before it reads the answer. What arrives is dropped, and a body still arriving ms
// after the answer is cut off.
function cutOffAfter(req, res, ms) {
  res.on('finish', () => {
    if (req.complete) return;
    const cut = setTimeout(() => req.destroy(), ms);
    req.once('end', () => clearTimeout(cut));
    req.once('close', () => clearTimeout(cut));
  });
}

// Buffered whole and hashed as it arrives, because the hash must match before
// anything goes upstream. The buffers then go with a Content-Length, never
// chunked, which RGW rejects.
function readBody(req, limit, account, idleMs) {
  return new Promise((resolve) => {
    // Node's parser delivers at most Content-Length bytes, so a declared body
    // fills one buffer; an undeclared one keeps the chunks as they came.
    // Neither is copied again at the end. A large
    // allocUnsafe buffer is committed page by page as bytes land, so memory
    // still follows the budget, which charges what arrives.
    const declared = req.headers['content-length'];
    const whole = declared !== undefined && Number(declared) <= limit ? Buffer.allocUnsafe(Number(declared)) : null;
    const chunks = [];
    const hash = createHash('sha256');
    let size = 0;
    let settled = false;
    let timer = null;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, size });
    };
    // A socket that announces a body and goes quiet would otherwise hold its
    // slot until Node's 300 s request timeout.
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => done({ error: 'idle' }), idleMs);
    };
    arm();
    req.on('data', (chunk) => {
      // Past a refusal nothing more is charged: the charge is released already.
      if (settled) return;
      arm();
      size += chunk.length;
      if (size > limit) { done({ error: 'too-large' }); return; }
      if (!account.charge(chunk.length)) { done({ error: 'busy' }); return; }
      hash.update(chunk);
      if (whole) chunk.copy(whole, size - chunk.length);
      else chunks.push(chunk);
    });
    req.on('end', () => done({
      body: whole ? [whole.subarray(0, size)] : chunks,
      hash: hash.digest('hex'),
    }));
    req.on('aborted', () => done({ error: 'aborted' }));
    req.on('error', () => done({ error: 'aborted' }));
  });
}

/** Bytes actually held, globally and per login. `release` is idempotent. */
function makeBudget(total) {
  let used = 0;
  const perKey = new Map();
  return {
    open(keyId, cap) {
      let charged = 0;
      return {
        charge(n) {
          const mine = perKey.get(keyId) ?? 0;
          if (used + n > total || mine + n > cap) return false;
          used += n;
          perKey.set(keyId, mine + n);
          charged += n;
          return true;
        },
        release() {
          if (charged === 0) return;
          used -= charged;
          const mine = (perKey.get(keyId) ?? 0) - charged;
          if (mine > 0) perKey.set(keyId, mine); else perKey.delete(keyId);
          charged = 0;
        },
      };
    },
  };
}

if (import.meta.main) {
  const config = configFromEnv();
  const fail = (message, err) => process.stderr.write(`[gate] ${message}: ${err?.message ?? err}\n`);
  process.on('unhandledRejection', (err) => fail('unhandled rejection', err));
  process.on('uncaughtException', (err) => { fail('uncaught exception', err); process.exit(1); });
  try {
    const gate = await createGate(config);
    const port = await gate.listen();
    process.stdout.write(`gate on 127.0.0.1:${port} → ${new URL(config.upstream).origin}\n`);
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.on(signal, () => { gate.close().then(() => process.exit(0)); });
    }
  } catch (err) {
    fail('could not start', err);
    process.exit(1);
  }
}
