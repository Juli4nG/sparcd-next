// Listings of the settings bucket, built here of only what the caller may
// read, with `access/` stepped over. The gate paginates the upstream itself:
// handing back a filtered page with the upstream's continuation token would
// let a caller count what was removed.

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
  bucket, prefix = '', delimiter = '', keys, commonPrefixes,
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
    + `<KeyCount>${keys.length + commonPrefixes.length}</KeyCount><MaxKeys>1000</MaxKeys>`
    + `<IsTruncated>${truncated ? 'true' : 'false'}</IsTruncated>`
    + (truncated && nextToken
      ? `<NextContinuationToken>${escapeXml(encodeListingToken(nextToken))}</NextContinuationToken>`
      : '')
    + contents + prefixes
    + '</ListBucketResult>';
}

/**
 * One page of a settings listing, of the keys `readable` lets through. Folders
 * are grouped here from those keys alone, never upstream, so a folder holding
 * nothing the caller may read, `access/` included, never shows. When the walk
 * reaches `access/`, the cursor jumps past the whole tree in one move rather
 * than paging through it.
 */
export async function listSettings({
  upstream, bucket, prefix, delimiter, maxKeys, after, readable, signal,
}) {
  const folderOf = (key) => {
    const at = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
    return at < 0 ? null : key.slice(0, at + delimiter.length);
  };
  const keys = [];
  const commonPrefixes = [];
  // The folder the last page ended in, which it listed already.
  let folder = after && readable(after) ? folderOf(after) : null;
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
      if (!readable(entry.key)) continue;
      const within = folderOf(entry.key);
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
