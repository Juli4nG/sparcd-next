// What an S3 request is, and whether this person may make it. Both steps fail
// closed: `classify` returns null for anything it does not recognise, including
// any query parameter not on the known list (`?acl`, `?policy`, `?versioning`),
// and `decide` denies whatever the table below does not allow.

import { entityTag } from './upstream.mjs';

export const BUCKET_PREFIX = 'sparcd-next-';
export const ACCESS_PREFIX = 'access/';
/** backup.mjs's copies. No login reaches it. */
export const BACKUPS_BUCKET = `${BUCKET_PREFIX}backups`;
export const PERSON_CODE = /^[a-z][a-z0-9]{1,19}$/;
export const RESERVED_CODES = new Set(['settings', 'gate', 'admin', 'backups']);

/** `decide`'s reason for another person's bucket, where only labtagging.mjs and dropbox.mjs may still allow a request. */
export const NOT_YOURS = 'not your bucket';

/** `tags/<deploymentID>/<code>.csv`, with both as its groups. */
export const LAB_TAGS_KEY = /^tags\/([a-z0-9]+(?:-[a-z0-9]+)*_\d{4}-\d{2}-\d{2})\/([a-z][a-z0-9]{1,19})\.csv$/;

/** A Tagger's own keys, the one file it writes in its own bucket. */
const TAGGER_KEYS = 'tagger-keys.json';
const TAGGER_KEYS_MAX_BYTES = 64 * 1024;

/** An owner's removed uploads, which only removals.mjs writes. */
export const REMOVALS = 'removals.json';

/** The rounded site list in the settings bucket. */
export const SITES = 'sites.csv';

export const DEFAULT_PRESIGN_S = 7200;
export const LONG_PRESIGN_S = 604800;
const LONG_PRESIGN_KEY = /^(Media\/[0-9a-f]{64}\/(thumb|view)\.jpg$|shared\/)/;

const KNOWN_QUERY = new Set([
  'list-type', 'prefix', 'delimiter', 'max-keys', 'continuation-token',
  'start-after', 'encoding-type', 'fetch-owner', 'marker',
  'location',
  'x-id',
  'X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires',
  'X-Amz-SignedHeaders', 'X-Amz-Signature', 'X-Amz-Security-Token',
  // The AWS SDK presigner hoists its UNSIGNED-PAYLOAD declaration into the query.
  'X-Amz-Content-Sha256',
]);

/** One operation name, or null when the request names none the gate serves. */
export function classify({ method, bucket, key, query, headers }) {
  for (const name of query.keys()) {
    if (!KNOWN_QUERY.has(name)) return null;
  }
  if (!bucket) return method === 'GET' ? 'ListBuckets' : null;

  if (!key) {
    if (method === 'HEAD' && query.size === 0) return 'HeadBucket';
    if (method === 'GET' && query.has('location')) return 'GetBucketLocation';
    if (method === 'GET' && query.get('list-type') === '2') return 'ListObjectsV2';
    return null;
  }

  // CopyObject wears PutObject's clothes; the source header is the only tell.
  if (headers.get('x-amz-copy-source')) return 'CopyObject';

  if (method === 'GET') return 'GetObject';
  if (method === 'HEAD') return 'HeadObject';
  if (method === 'PUT') return 'PutObject';
  if (method === 'DELETE') return 'DeleteObject';
  return null;
}

const OWN_OPS = new Set([
  'GetObject', 'HeadObject', 'ListObjectsV2', 'HeadBucket', 'GetBucketLocation',
  'PutObject',
]);
const SETTINGS_OPS = new Set(['GetObject', 'HeadObject', 'ListObjectsV2']);

export const ownBucket = (code) => `${BUCKET_PREFIX}${code}`;

/** The person code a bucket name stands for, or null for the settings bucket and any other name. */
export function bucketOwner(bucket) {
  if (!bucket.startsWith(BUCKET_PREFIX)) return null;
  const code = bucket.slice(BUCKET_PREFIX.length);
  return PERSON_CODE.test(code) && !RESERVED_CODES.has(code) ? code : null;
}

/** Whether this person uploads: `canUpload: false` makes a login that uploads nothing and writes only what a Tagger may, unless it is an admin's. */
export const mayUpload = (person) => person.admin === true || person.canUpload !== false;

/** A Tagger: a login that uploads nothing but tags others' uploads in what it was given (GATE.md, Area access). */
export const isTagger = (person) => !mayUpload(person) && person.areaAccess === 'tag';

// What the Explorer and the Tagger read. A login that can't upload gets these and nothing else of the settings bucket.
export const VIEWER_SETTINGS = new Set(['lab.json', 'species.json', SITES]);

/** Whether this person may read `key` in the settings bucket, alone or in a listing. */
export const settingsReadable = (person, key) => !key.startsWith(ACCESS_PREFIX) && (mayUpload(person) || VIEWER_SETTINGS.has(key));

/**
 * @param person   { code, status, admin?, canUpload?, areas?, sites?, areaAccess? }
 * @param request  { op, bucket, key, settingsBucket, ifNoneMatch }, and for a
 *                 PUT { query, forwards, bytes, contentType, ifMatch, body }.
 *                 Header values are there only when they were signed.
 */
export function decide(person, request) {
  const { op, bucket, key, settingsBucket, ifNoneMatch } = request;
  if (!op) return deny('unknown operation');
  if (person.status !== 'active') return deny(`person is ${person.status}`);
  if (op === 'PutObject' && !mayUpload(person)) {
    if (!isTagger(person)) return deny('this login is for viewing data');
    if (bucket === ownBucket(person.code) && key === TAGGER_KEYS) {
      const refusal = refuseKeys(request);
      return refusal ? deny(refusal) : { allow: true };
    }
    // Besides its keys, a Tagger writes only its own tags file in someone else's bucket, which only labtagging.mjs allows.
    if (bucket === ownBucket(person.code) || bucket === settingsBucket || !LAB_TAGS_KEY.test(key)) return deny('this login only tags');
  }

  if (bucket === ownBucket(person.code)) {
    if (!OWN_OPS.has(op)) return deny(`${op} is not served`);
    if (op === 'PutObject' && key.startsWith('Media/') && ifNoneMatch !== '*') {
      return deny('photos are write-once: If-None-Match: * is required under Media/');
    }
    // An owner's tags are in observations.csv. A helper's file here can hold the Human tags that withdraw photos from
    // others, so only the helper writes it, through labtagging.mjs.
    if (op === 'PutObject' && key.startsWith('tags/')) return deny("tags/ holds helpers' tags files, which only their authors write");
    if (op === 'PutObject' && key === REMOVALS) return deny(`${REMOVALS} is changed by an admin, through the gate`);
    return { allow: true };
  }

  if (bucket === settingsBucket) {
    if (!SETTINGS_OPS.has(op)) return deny('the settings bucket is read-only');
    if (key.startsWith(ACCESS_PREFIX)) return deny('access/ belongs to the gate');
    if (op !== 'ListObjectsV2' && !settingsReadable(person, key)) return deny('this login reads only lab.json, species.json and sites.csv here');
    // Volunteers pick their upload's site from the whole list; a login that can't upload has none to pick.
    if (key === SITES && !mayUpload(person)) return { allow: true, rebuilt: SITES, areas: person.areas ?? [], sites: person.sites ?? [] };
    return { allow: true };
  }

  return deny(NOT_YOURS);
}

/** Why this PUT is no Tagger keys file, or null. Like a tags file, it carries nothing upstream but its type and length. */
function refuseKeys({ query, forwards, bytes, contentType, ifMatch, ifNoneMatch, body }) {
  if (query.size) return `${TAGGER_KEYS} takes no query`;
  const extra = forwards.find((name) => !['content-type', 'if-match', 'if-none-match'].includes(name));
  if (extra) return `${TAGGER_KEYS} takes no ${extra} header`;
  if (bytes > TAGGER_KEYS_MAX_BYTES) return `${TAGGER_KEYS} is at most 64 KiB`;
  if (contentType !== 'application/json') return `${TAGGER_KEYS} is application/json`;
  const replaces = ifNoneMatch === null && entityTag(ifMatch) !== null;
  const creates = ifMatch === null && ifNoneMatch === '*';
  if (!replaces && !creates) return `${TAGGER_KEYS} needs If-Match with its tag, or If-None-Match: *`;
  try {
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(body ?? [])));
  } catch {
    return `${TAGGER_KEYS} is JSON`;
  }
  return null;
}

export function deny(reason) {
  return { allow: false, reason };
}

/** The longest presign this key may carry; only its owner's own links are long. */
export const presignLimit = (key, own = true) => (own && LONG_PRESIGN_KEY.test(key) ? LONG_PRESIGN_S : DEFAULT_PRESIGN_S);

export function cacheControl(op, key, status, presigned) {
  return presigned && op === 'GetObject' && (status === 200 || status === 206) && key.startsWith('Media/')
    ? 'private, max-age=7200, immutable'
    : 'no-store';
}

/**
 * Whether a settings listing may run at all. A prefix inside `access/`, or one
 * that can only be heading there, is refused rather than answered empty.
 */
export function settingsPrefixAllowed(prefix) {
  if (prefix.startsWith(ACCESS_PREFIX)) return false;
  return prefix === '' || !ACCESS_PREFIX.startsWith(prefix);
}
