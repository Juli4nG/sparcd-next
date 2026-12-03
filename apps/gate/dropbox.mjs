// Tags back from a share, a write into another person's bucket. A helper may
// PUT exactly `shared/<share id>/tags/<their own code>.csv` into the owner's
// bucket while the owner's shares.json lists that share as live. The limits on
// a tags file are the same for lab tagging (labtagging.mjs), which uses them
// from here.

import { NOT_YOURS, bucketOwner, deny, ownBucket } from './rules.mjs';
import { discardBody, readCapped } from './upstream.mjs';

const DROP_KEY = /^shared\/([a-z2-7]{26})\/tags\/([a-z][a-z0-9]{1,19})\.csv$/;
/** `tags/<deploymentID>/<code>.csv`, with both as its groups. */
export const LAB_TAGS_KEY = /^tags\/([a-z0-9]+(?:-[a-z0-9]+)*_\d{4}-\d{2}-\d{2})\/([a-z][a-z0-9]{1,19})\.csv$/;
export const DROP_MAX_BYTES = 5 * 1024 * 1024;
export const DROP_CONTENT_TYPE = 'text/csv; charset=utf-8';
/** Lab tagging's file covers a whole upload: 5,000 photos with several species each. */
export const LAB_TAGS_MAX_BYTES = 20 * 1024 * 1024;
export const TOO_LARGE = 'a tags file is at most 5 MiB for a share, 20 MiB for lab tagging';
const SHARES_MAX_BYTES = 1024 * 1024;
const SHARES_TTL_MS = 30_000;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** A PUT of a tags file into another person's bucket whose declared length is already over the limit. */
export const dropTooLarge = (person, { method, bucket, key, length }) =>
  method === 'PUT'
  && ((length > DROP_MAX_BYTES && DROP_KEY.test(key ?? '')) || (length > LAB_TAGS_MAX_BYTES && LAB_TAGS_KEY.test(key ?? '')))
  && bucket !== ownBucket(person.code);

/**
 * Why this PUT is no tags file, or null. `bytes` is the body's length in bytes;
 * `contentType` is the header's value only when it was signed; `forwards` names
 * the signed headers that would otherwise travel upstream, and `also` the ones
 * a caller takes besides the content type. `max` is the caller's size limit.
 */
export function refuseTagsFile({ query, forwards, bytes, contentType }, also = [], max = DROP_MAX_BYTES) {
  if (query.size) return 'a tags file takes no query';
  // Upstream a tags file carries only its type, length and payload hash, so
  // nothing the helper signs can change how the owner's object is stored.
  const extra = forwards.find((name) => name !== 'content-type' && !also.includes(name));
  if (extra) return `a tags file takes no ${extra} header`;
  if (bytes > max) return TOO_LARGE;
  if (contentType !== DROP_CONTENT_TYPE) return `a tags file is ${DROP_CONTENT_TYPE}`;
  return null;
}

/** `decideDrop(person, request)` judges a request `decide` refused as another person's bucket. */
export function makeDropbox({ upstream, people, now = Date.now }) {
  // Each owner's live shares as share id → expiry, read with the project key
  // and that bucket's data key. A share made in the last 30 s may be refused
  // once; the helper's next save writes the whole file again.
  const cache = new Map();
  const sharesOf = (bucket) => {
    const hit = cache.get(bucket);
    if (hit && now() - hit.at < SHARES_TTL_MS) return hit.read;
    for (const [name, entry] of cache) if (now() - entry.at >= SHARES_TTL_MS) cache.delete(name);
    const read = readShares(upstream, bucket);
    cache.set(bucket, { at: now(), read });
    read.catch(() => cache.get(bucket)?.read === read && cache.delete(bucket));
    return read;
  };

  return async function decideDrop(person, request) {
    const { op, bucket, key } = request;
    const owner = bucketOwner(bucket);
    const m = DROP_KEY.exec(key);
    if (op !== 'PutObject' || !m || !owner) return deny(NOT_YOURS);
    if (m[2] !== person.code) return deny('a share takes only your own tags');
    const refusal = refuseTagsFile(request);
    if (refusal) return deny(refusal);
    if (people.get(owner)?.status !== 'active') return deny('no active person has that bucket');
    const shares = await sharesOf(bucket);
    if (!shares) return deny('shares.json in that bucket is unusable');
    if (!(shares.get(m[1]) > now())) return deny('no live share with that id');
    return { allow: true };
  };
}

// The owner writes shares.json, so it is read with a cap and checked whole.
// Null, a refusal of every drop into that bucket, stands for a file over the
// cap or one that isn't the recipe shape.
async function readShares(upstream, bucket) {
  const res = await upstream.send(upstream.url(bucket, 'shares.json'));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return new Map();
    throw new Error(`GET ${bucket}/shares.json → ${res.status}`);
  }
  const bytes = await readCapped(res, SHARES_MAX_BYTES);
  if (!bytes) return null;
  let shares;
  try {
    ({ shares } = JSON.parse(bytes.toString('utf8')) ?? {});
  } catch {
    return null;
  }
  if (!Array.isArray(shares) || !shares.every((s) => typeof s?.id === 'string' && typeof s.expiresAt === 'string'
      && INSTANT.test(s.expiresAt) && Number.isFinite(Date.parse(s.expiresAt)))) return null;
  return new Map(shares.map((s) => [s.id, Date.parse(s.expiresAt)]));
}
