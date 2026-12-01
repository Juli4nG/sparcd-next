// Tags back from a share, the one write into another person's bucket. A helper
// may PUT exactly `shared/<share id>/tags/<their own code>.csv` into the
// owner's bucket while the owner's shares.json lists that share as live.
// Everything else in another person's bucket stays refused.

import { BUCKET_PREFIX, PERSON_CODE, RESERVED_CODES } from './rules.mjs';

const DROP_KEY = /^shared\/([a-z2-7]{26})\/tags\/([a-z][a-z0-9]{1,19})\.csv$/;
export const DROP_MAX_BYTES = 5 * 1024 * 1024;
export const DROP_CONTENT_TYPE = 'text/csv; charset=utf-8';
const SHARES_TTL_MS = 30_000;

/**
 * `decideDrop(person, request)` judges a request `decide` refused as another
 * person's bucket. `bytes` is the body's length in bytes; `contentType` is the
 * header's value only when it was signed.
 */
export function makeDropbox({ upstream, now = Date.now }) {
  // Each owner's shares.json, read with the project key and that bucket's
  // data key. A share made in the last 30 s may be refused once; the helper's
  // next save writes the whole file again.
  const cache = new Map();
  const sharesOf = (bucket) => {
    const hit = cache.get(bucket);
    if (hit && now() - hit.at < SHARES_TTL_MS) return hit.read;
    for (const [name, entry] of cache) if (now() - entry.at >= SHARES_TTL_MS) cache.delete(name);
    const read = upstream.getJson(bucket, 'shares.json').then((r) => r.value?.shares ?? []);
    cache.set(bucket, { at: now(), read });
    read.catch(() => cache.get(bucket)?.read === read && cache.delete(bucket));
    return read;
  };

  return async function decideDrop(person, { op, bucket, key, bytes, contentType }) {
    const owner = bucket.slice(BUCKET_PREFIX.length);
    const m = DROP_KEY.exec(key);
    if (op !== 'PutObject' || !m || !bucket.startsWith(BUCKET_PREFIX)
        || !PERSON_CODE.test(owner) || RESERVED_CODES.has(owner)) return deny('not your bucket');
    if (m[2] !== person.code) return deny('a share takes only your own tags');
    if (bytes > DROP_MAX_BYTES) return deny('a tags file is at most 5 MiB');
    if (contentType !== DROP_CONTENT_TYPE) return deny(`a tags file is ${DROP_CONTENT_TYPE}`);
    const share = (await sharesOf(bucket)).find((s) => s.id === m[1]);
    if (!(Date.parse(share?.expiresAt) > now())) return deny('no live share with that id');
    return { allow: true };
  };
}

function deny(reason) {
  return { allow: false, reason };
}
