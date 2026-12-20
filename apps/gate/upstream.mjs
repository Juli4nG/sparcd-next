// The one upstream. Every byte that leaves this process for storage goes
// through here, signed with the project key. Redirects are returned, not chased.

import { createHash, hkdfSync } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { AwsClient } from 'aws4fetch';

/**
 * `DATA_KEY`: 32 bytes in base64. Every stored object is encrypted with a key
 * derived from it per bucket (S3 SSE-C), so the project key alone reads only
 * ciphertext. `none` turns this off, for storage reached without TLS (the local
 * MinIO), which SSE-C refuses.
 */
export function loadDataKey(value) {
  if (value === 'none') return null;
  const key = Buffer.from(value ?? '', 'base64');
  if (key.length !== 32) throw new Error('DATA_KEY must be 32 bytes in base64, or "none"');
  return key;
}

/** The SSE-C headers for one bucket's objects. */
export function bucketKeyHeaders(dataKey, bucket) {
  const key = Buffer.from(hkdfSync('sha256', dataKey, '', `sparcd-next/data/v1/${bucket}`, 32));
  return {
    'x-amz-server-side-encryption-customer-algorithm': 'AES256',
    'x-amz-server-side-encryption-customer-key': key.toString('base64'),
    'x-amz-server-side-encryption-customer-key-md5': createHash('md5').update(key).digest('base64'),
  };
}

/**
 * Caddy's `encode` hands out a compressed response's tag as `"<tag>-gzip"` (or
 * `-zstd`, `-br`), so a client echoes that suffix back; the stored object's tag
 * has none.
 */
const ENCODED = /-(gzip|zstd|br)$/;

/**
 * Ceph RGW answers 412 to a PUT whose `If-Match` carries the double quotes S3
 * documents, even when the tag is current; the bare tag compares correctly.
 * `*` is a wildcard and travels untouched.
 */
export function normalizeIfMatch(value) {
  if (value === null || value === undefined) return value;
  return value
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, '').replace(/^"([\s\S]*)"$/, '$1').replace(ENCODED, ''))
    .filter((tag) => tag !== '')
    .join(', ');
}

/** An `If-None-Match` value as stored tags read: quotes kept, Caddy's encoding suffix dropped. */
export const withoutEncoding = (value) => value.replace(/-(gzip|zstd|br)"/g, '"');

/** The one tag an `If-Match` value names, bare, or null when it is a wildcard, a list or no tag. */
export const entityTag = (value) =>
  /^"?([A-Za-z0-9+/=_.-]+)"?$/.exec(value?.trim() ?? '')?.[1]?.replace(ENCODED, '') ?? null;

export function makeUpstream({
  endpoint, region = 'us-east-1', accessKeyId, secretAccessKey, dataKey, timeoutMs = 60_000,
}) {
  if (dataKey === undefined) throw new Error('makeUpstream needs dataKey (a key, or null for none)');
  if (dataKey && new URL(endpoint).protocol !== 'https:') {
    throw new Error('DATA_KEY needs an https UPSTREAM: the key travels with every request');
  }
  const base = new URL(endpoint);
  const credentials = { accessKeyId, secretAccessKey, service: 's3', region };
  const aws = new AwsClient(credentials);

  const url = (bucket, key = '', query) => {
    const u = new URL(base);
    u.pathname = `/${bucket}${key ? `/${key.split('/').map(encodeURIComponent).join('/')}` : ''}`;
    if (query) for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u;
  };

  // `allHeaders` signs every header, not aws4fetch's default set: Ceph RGW
  // refuses a PUT whose `content-type` is present but unsigned. Nothing here
  // sets `content-length`, `connection` or `host`, which the runtime rewrites
  // after signing.
  const keys = new Map();
  const signAll = (u, { signal, ...init }, deadline) => {
    const headers = new Headers(init.headers);
    // Object reads and writes carry the bucket's key; listings and bucket
    // calls have no object and carry none. Unencrypted objects stored before
    // DATA_KEY existed still read back: RGW ignores the key for them.
    // The bucket as storage decodes it, so `%61na` and `ana` get the same key.
    const [, raw, key] = /^\/([^/]+)\/(.+)$/.exec(new URL(u).pathname) ?? [];
    const bucket = raw && decodeURIComponent(raw);
    const method = (init.method ?? 'GET').toUpperCase();
    if (dataKey && key && ['GET', 'HEAD', 'PUT'].includes(method)) {
      if (!keys.has(bucket)) keys.set(bucket, bucketKeyHeaders(dataKey, bucket));
      for (const [name, value] of Object.entries(keys.get(bucket))) headers.set(name, value);
    }
    return {
      ...init, headers, redirect: 'manual',
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      aws: { ...init.aws, allHeaders: true },
    };
  };
  // A body is a list of buffers, signed by its declared x-amz-content-sha256,
  // and goes as a stream of views into them: given a buffer, undici copies it
  // once into the Request and again on the way out.
  //
  // `streamed` is an object on its way to a client: its time limit ends once it
  // starts arriving, since how long the rest takes is up to the client's
  // connection. The caller watches for one that stops.
  const send = async (u, { body, streamed, ...init } = {}) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const late = new AbortController();
    const end = () => late.abort(timeout.reason);
    if (streamed) timeout.addEventListener('abort', end, { once: true });
    const deadline = streamed ? late.signal : timeout;
    const options = signAll(u, init, deadline);
    const signed = await aws.sign(u, options);
    if (!body) {
      const res = await fetchHeld(signed, deadline, options.signal);
      if (res.ok) timeout.removeEventListener('abort', end);
      return res;
    }
    const headers = new Headers(signed.headers);
    headers.set('content-length', String(body.reduce((n, part) => n + part.length, 0)));
    let part = 0;
    let at = 0;
    const views = new ReadableStream({
      pull(controller) {
        while (part < body.length && at >= body[part].length) {
          part += 1;
          at = 0;
        }
        if (part === body.length) return controller.close();
        controller.enqueue(body[part].subarray(at, (at += 1 << 20)));
        return undefined;
      },
    });
    return fetchHeld(new Request(signed.url, {
      method: signed.method, headers, body: views, duplex: 'half',
      signal: options.signal, redirect: 'manual',
    }), deadline, options.signal);
  };
  // Client traffic is never retried: a proxied PUT is the caller's to retry.
  // The gate's own small reads and writes retry a 5xx or 429 as aws4fetch does.
  const sendMeta = async (u, { signal, ...init } = {}) => {
    for (let i = 0; ; i += 1) {
      signal?.throwIfAborted();
      const deadline = AbortSignal.timeout(timeoutMs);
      const options = signAll(u, { ...init, signal }, deadline);
      const res = await fetchHeld(await aws.sign(u, options), deadline, options.signal);
      if (i === 10 || (res.status < 500 && res.status !== 429)) return res;
      await discardBody(res);
      await delay(Math.random() * 50 * 2 ** i, undefined, { signal });
    }
  };

  return {
    origin: base,
    url,
    send,

    async getJson(bucket, key) {
      const res = await sendMeta(url(bucket, key));
      if (!res.ok) {
        await discardBody(res);
        if (res.status === 404) return { status: 404 };
        throw new Error(`GET ${bucket}/${key} → ${res.status}`);
      }
      return { status: res.status, etag: res.headers.get('etag'), value: JSON.parse(await res.text()) };
    },

    /**
     * @param guard `{ ifMatch }` for a replace, `{ ifNoneMatch: '*' }` for a
     *              create. Returns the new ETag, or false when the guard fails.
     */
    async put(bucket, key, body, { contentType = 'application/json', ...guard } = {}) {
      const headers = { 'content-type': contentType };
      if (guard.ifMatch) headers['if-match'] = normalizeIfMatch(guard.ifMatch);
      if (guard.ifNoneMatch) headers['if-none-match'] = guard.ifNoneMatch;
      // Bytes, not a string: for a string body Node's fetch appends its own
      // content-type after signing, which RGW rejects as unsigned.
      const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
      const res = await sendMeta(url(bucket, key), { method: 'PUT', body: bytes, headers });
      // A replace of an object that is not there at all is a 404.
      if (res.status === 412 || res.status === 409 || (res.status === 404 && guard.ifMatch)) {
        await discardBody(res);
        return false;
      }
      // Only the code: an answer may quote the request, whose headers hold the bucket's key.
      if (!res.ok) throw new Error(`PUT ${bucket}/${key} → ${res.status} ${/<Code>([^<]*)/.exec(await res.text())?.[1] ?? ''}`.trimEnd());
      await discardBody(res);
      return res.headers.get('etag');
    },

    /** Anything but a 404 stands for a bucket that is there, ours or not. */
    async bucketExists(bucket) {
      const res = await sendMeta(url(bucket), { method: 'HEAD' });
      await discardBody(res);
      if (res.status === 404) return false;
      if (res.ok || res.status === 403) return true;
      throw new Error(`HEAD ${bucket} → ${res.status}`);
    },

    /** True when the bucket was made, false when it already existed and is ours. */
    async createBucket(bucket) {
      const res = await sendMeta(url(bucket), { method: 'PUT' });
      if (res.ok) {
        await discardBody(res);
        return true;
      }
      const text = await res.text();
      if (res.status === 409 && text.includes('BucketAlreadyOwnedByYou')) return false;
      throw new Error(`create bucket ${bucket} → ${res.status} ${text}`);
    },

    /** One listing page, with the fields a client's SDK reads back. */
    async listPage(bucket, {
      prefix = '', delimiter = '', token, startAfter, maxKeys = 1000, signal,
    } = {}) {
      const query = { 'list-type': '2', prefix, 'max-keys': String(maxKeys) };
      if (delimiter) query.delimiter = delimiter;
      if (token) query['continuation-token'] = token;
      if (startAfter) query['start-after'] = startAfter;
      const res = await sendMeta(url(bucket, '', query), { signal });
      if (!res.ok) throw new Error(`LIST ${bucket}/${prefix} → ${res.status}`, { cause: res });
      const xml = await res.text();
      const keys = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((m) => {
        const pick = (tag) => {
          const hit = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(m[1]);
          return hit ? decodeEntities(hit[1]) : undefined;
        };
        const key = pick('Key');
        if (key === undefined) throw new Error('listing entry has no Key');
        return {
          key,
          size: Number(pick('Size') ?? 0),
          lastModified: pick('LastModified'),
          etag: pick('ETag'),
        };
      });
      return {
        keys,
        commonPrefixes: [...xml.matchAll(/<CommonPrefixes><Prefix>([\s\S]*?)<\/Prefix><\/CommonPrefixes>/g)]
          .map((m) => decodeEntities(m[1])),
        nextToken: /<IsTruncated>true<\/IsTruncated>/.test(xml)
          ? decodeEntities(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '')
          : null,
      };
    },

    async listAll(bucket, prefix) {
      const all = [];
      let token;
      try {
        do {
          const page = await this.listPage(bucket, { prefix, token });
          all.push(...page.keys);
          token = page.nextToken;
        } while (token);
      } catch (err) {
        if (err.cause instanceof Response) await discardBody(err.cause);
        throw err;
      }
      return all;
    },
  };
}

export async function discardBody(res) {
  if (!res.bodyUsed && res.body) {
    // A concurrent abort may already have errored the body.
    await res.body.cancel().catch(() => {});
  }
}

/** A body's bytes, or null once it passes `max`. */
export async function readCapped(res, max) {
  const chunks = [];
  let size = 0;
  // Leaving the loop early cancels the rest of the body.
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// undici's Request follows its signal through a weak reference, and a timer
// holds its timeout signal weakly too, so once either is collected the abort
// is lost and a stalled upstream waits out Node's own timeouts. The response
// body, or the response when it has none, keeps both alive until the upstream
// I/O settles.
const inFlight = new WeakMap();
async function fetchHeld(request, ...signals) {
  const res = await fetch(request);
  inFlight.set(res.body ?? res, [request, ...signals]);
  return res;
}

// MinIO, like any Go encoder, writes `"` as `&#34;`; every ETag in a listing
// arrives that way.
function decodeEntities(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}
