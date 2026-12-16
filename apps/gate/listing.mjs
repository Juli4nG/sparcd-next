// Listings of the settings bucket, built here of only what the caller may
// read. The gate paginates the upstream itself: handing back a filtered page
// with the upstream's continuation token would let a caller count what was
// removed.

import { ACCESS_PREFIX } from './rules.mjs';
import { escapeXml } from './sigv4.mjs';

/**
 * The first string that sorts after everything under `tree`: every key in
 * `access/` is less than `access0`, which is less than the next real key.
 */
export function afterTree(tree) {
  const last = tree.charCodeAt(tree.length - 1);
  return tree.slice(0, -1) + String.fromCharCode(last + 1);
}

export const encodeListingToken = (key) => Buffer.from(key, 'utf8').toString('base64url');

export function decodeListingToken(token) {
  if (typeof token !== 'string' || token === '') return null;
  const decoded = Buffer.from(token, 'base64url');
  // base64url decoding never throws, so the round trip is the validation.
  if (decoded.toString('base64url') !== token) return null;
  return decoded.toString('utf8');
}

export function buildListing({
  bucket, prefix = '', delimiter = '', maxKeys = 1000, keys, commonPrefixes,
  truncated = false, nextToken = null,
}) {
  // An entry without a time, tag or size is one whose stored values would tell
  // the caller of changes they can't see, so they are left out.
  const contents = keys.map((k) =>
    `<Contents><Key>${escapeXml(k.key)}</Key>`
    + (k.lastModified === undefined ? '' : `<LastModified>${escapeXml(k.lastModified)}</LastModified>`)
    + (k.etag === undefined ? '' : `<ETag>${escapeXml(k.etag)}</ETag>`)
    + (k.size === undefined ? '' : `<Size>${Number(k.size)}</Size>`)
    + '<StorageClass>STANDARD</StorageClass></Contents>').join('');
  const prefixes = commonPrefixes
    .map((p) => `<CommonPrefixes><Prefix>${escapeXml(p)}</Prefix></CommonPrefixes>`).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>'
    + '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
    + `<Name>${escapeXml(bucket)}</Name><Prefix>${escapeXml(prefix)}</Prefix>`
    + `<Delimiter>${escapeXml(delimiter)}</Delimiter>`
    + `<KeyCount>${keys.length + commonPrefixes.length}</KeyCount><MaxKeys>${maxKeys}</MaxKeys>`
    + `<IsTruncated>${truncated ? 'true' : 'false'}</IsTruncated>`
    + (truncated && nextToken
      ? `<NextContinuationToken>${escapeXml(encodeListingToken(nextToken))}</NextContinuationToken>`
      : '')
    + contents + prefixes
    + '</ListBucketResult>';
}

/** The folder `key` is listed as under `delimiter`, or null for a key listed as itself. */
function folderOf(key, prefix, delimiter) {
  const at = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
  return at < 0 ? null : key.slice(0, at + delimiter.length);
}

/**
 * One page of a settings listing for a login that reads every key outside
 * `access/`. Folders are grouped here, never upstream, so `access/` never
 * shows. When the walk reaches `access/`, the cursor jumps past the whole tree
 * in one move rather than paging through it.
 */
export async function listSettings({
  upstream, bucket, prefix, delimiter, maxKeys, after, signal,
}) {
  const keys = [];
  const commonPrefixes = [];
  // The folder `after` is in, which sorts before it and so was listed already.
  let folder = after ? folderOf(after, prefix, delimiter) : null;
  let cursor = after ?? undefined;
  // The last key taken, so the next page starts after it.
  let resumeAt = after;
  let truncated = false;

  for (let page = 0; page < 20; page += 1) {
    const got = await upstream.listPage(bucket, { prefix, startAfter: cursor, maxKeys: 1000, signal });
    let jumped = false;
    for (const entry of got.keys) {
      if (entry.key.startsWith(ACCESS_PREFIX)) {
        cursor = afterTree(ACCESS_PREFIX);
        jumped = true;
        break;
      }
      cursor = entry.key;
      const within = folderOf(entry.key, prefix, delimiter);
      if (within === null || within !== folder) {
        if (keys.length + commonPrefixes.length >= maxKeys) { truncated = true; break; }
        if (within === null) keys.push(entry);
        else commonPrefixes.push(within);
        folder = within;
      }
      resumeAt = entry.key;
    }
    if (truncated) break;
    if (!jumped && (!got.nextToken || got.keys.length === 0)) break;
    if (page === 19) {
      truncated = true;
      resumeAt = cursor;
    }
  }

  return { keys, commonPrefixes, truncated, nextToken: truncated ? resumeAt : null };
}

/**
 * A settings listing of `names` alone, for a login that reads only those. Each
 * is looked up rather than the bucket walked, so no key it can't read ever
 * bounds a page. One page, with no continuation token.
 */
export async function listNamed({
  upstream, bucket, names, prefix, delimiter, maxKeys, startAfter = '', signal,
}) {
  const found = await Promise.all(names.filter((name) => name.startsWith(prefix)).map(async (name) => {
    const { keys } = await upstream.listPage(bucket, { prefix: name, maxKeys: 1, signal });
    return keys.find((entry) => entry.key === name);
  }));
  // What each lists as, with its entry, or null for a folder.
  const shown = new Map();
  for (const entry of found) {
    if (!entry) continue;
    const folder = folderOf(entry.key, prefix, delimiter);
    if ((folder ?? entry.key) > startAfter) shown.set(folder ?? entry.key, folder === null ? entry : null);
  }
  const page = [...shown.keys()].sort().slice(0, maxKeys);
  return {
    keys: page.map((name) => shown.get(name)).filter(Boolean),
    commonPrefixes: page.filter((name) => shown.get(name) === null),
    truncated: page.length < shown.size,
    nextToken: null,
  };
}
