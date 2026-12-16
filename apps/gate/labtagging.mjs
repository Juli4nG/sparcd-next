// Reads of another person's bucket, and the one write there besides a share's
// tags file: lab tagging, for everyone while lab.json turns it on and for
// admins always, and an admin's read of any person's bucket. Everything else
// in another person's bucket stays refused, or is left to dropbox.mjs. Also
// the gate's one reader of lab.json, so share links follow its `shareLinks`.

import { LAB_TAGS_KEY, LAB_TAGS_MAX_BYTES, refuseTagsFile } from './dropbox.mjs';
import { csvParser, csvRows, toCsv } from './csv.mjs';
import { NOT_YOURS, bucketOwner, deny } from './rules.mjs';
import { checkLab, isPosition, roundedPosition } from './settings.mjs';
import { discardBody, entityTag, readCapped } from './upstream.mjs';

const ADMIN_OPS = new Set(['GetObject', 'HeadObject', 'ListObjectsV2', 'HeadBucket']);
const DEPLOYMENTS = 'deployments.csv';
const TABLES = new Set(['media.csv', 'observations.csv']);
const MEDIA_KEY = /^Media\/([0-9a-f]{64})\/([^/]+)$/;
const DERIVED = new Set(['thumb.jpg', 'view.jpg']);
const TAGS_PREFIX = 'tags/';
const LAB_MAX_BYTES = 1024 * 1024;
const DEPLOYMENTS_MAX_BYTES = 8 * 1024 * 1024;
export const MEDIA_MAX_BYTES = 64 * 1024 * 1024;
const TTL_MS = 30_000;
// How old a cached copy must be before a photo missing from it is looked for again.
const REREAD_MS = 2000;
// FORMAT.md's deployments.csv. Others get these columns and no more.
const DEPLOYMENT_COLUMNS = ('deploymentID,locationID,locationName,latitude,longitude,coordinateUncertainty,'
  + 'deploymentStart,deploymentEnd,setupBy,cameraID,cameraModel,cameraDelay,cameraHeight,cameraDepth,cameraTilt,'
  + 'cameraHeading,detectionDistance,timestampIssues,baitUse,featureType,habitat,deploymentGroups,deploymentTags,'
  + 'deploymentComments').split(',');

// No lab.json is every default; one that can't be read or used keeps both closed.
const DEFAULTS = { tagging: false, shareLinks: 'everyone' };
const OFF = { tagging: false, shareLinks: 'admins' };

/** What lab tagging could allow this request, or null. */
function wanted({ op, key, query }) {
  if (op === 'GetObject' && key === DEPLOYMENTS) return { kind: 'deployments' };
  if (op === 'GetObject' || op === 'HeadObject') {
    if (TABLES.has(key) || LAB_TAGS_KEY.test(key)) return { kind: 'read' };
    const photo = MEDIA_KEY.exec(key);
    return photo ? { kind: 'photo', mediaID: photo[1], name: photo[2] } : null;
  }
  if (op === 'ListObjectsV2') {
    const prefix = query.get('prefix') ?? '';
    if (!prefix.startsWith(TAGS_PREFIX) || prefix.split('/').some((s) => s === '.' || s === '..')) return null;
    return { kind: 'read' };
  }
  if (op === 'PutObject') {
    const m = LAB_TAGS_KEY.exec(key);
    return m ? { kind: 'write', deploymentID: m[1], code: m[2] } : null;
  }
  return null;
}

/** Why this PUT would not notice a save made meanwhile, or null. Both values are null unless signed. */
function refuseUnguarded({ ifMatch, ifNoneMatch }) {
  const replaces = ifNoneMatch === null && entityTag(ifMatch) !== null;
  const creates = ifMatch === null && ifNoneMatch === '*';
  return replaces || creates ? null : 'a lab tags file needs If-Match with its tag, or If-None-Match: *';
}

export function makeLabTagging({ upstream, people, settingsBucket, log = () => {}, now = Date.now }) {
  let lab = null;

  /**
   * What lab.json says: `{ tagging, decimals, shareLinks }`. Unreadable,
   * unparsable or out of range counts as off, with share links for admins only.
   */
  function settings() {
    if (!lab || now() - lab.at >= TTL_MS) {
      const entry = { at: now() };
      entry.read = readLab(upstream, settingsBucket).catch((err) => {
        // Off for the requests waiting on this read; the next one reads again.
        if (lab === entry) lab = null;
        log('lab.json could not be read', err);
        return OFF;
      });
      lab = entry;
    }
    return lab.read;
  }

  // Each owner's photos others may see. A copy within its 30 s keeps serving
  // while a newer one is read, so a request for a photo that isn't there never
  // slows the others down, and at most one such read runs per bucket.
  const media = new Map();
  const load = (bucket) => {
    const entry = { at: now(), read: readMedia(upstream, bucket) };
    entry.read.catch(() => {
      if (media.get(bucket) === entry) media.delete(bucket);
    });
    return entry;
  };

  function again(bucket, entry) {
    if (!entry.next) {
      const next = load(bucket);
      entry.next = next;
      next.read.then(
        () => { if (media.get(bucket) === entry) media.set(bucket, next); },
        () => { entry.next = null; },
      );
    }
    return entry.next.read;
  }

  /** Whether the owner's media.csv passes `test`, with one newer look when a copy a while old does not. */
  async function inMedia(bucket, test) {
    let entry = media.get(bucket);
    if (!entry || now() - entry.at >= TTL_MS) {
      for (const [name, old] of media) if (now() - old.at >= TTL_MS) media.delete(name);
      entry = load(bucket);
      media.set(bucket, entry);
    }
    const age = now() - entry.at;
    const table = await entry.read;
    if (!table) return false;
    if (test(table)) return true;
    if (age <= REREAD_MS) return false;
    const newer = await again(bucket, entry);
    return newer !== null && test(newer);
  }

  /** Whether this person may tag other people's uploads: everyone while lab.json turns lab tagging on, admins always. */
  const mayTag = async (person) => person.admin === true || (await settings()).tagging;

  return {
    mayTag,
    /** The gate just saw lab.json written. */
    forgetLab() { lab = null; },
    /** The gate just saw this bucket's media.csv written. */
    forgetMedia(bucket) { media.delete(bucket); },

    /** Whether this person may make share links: `shares.json` and `shared/` in their own bucket. */
    async mayShare(person) {
      return person.admin === true || (await settings()).shareLinks !== 'admins';
    },

    /**
     * Judges a request `decide` refused as another person's bucket. A refusal
     * with NOT_YOURS is nothing of lab tagging's, and dropbox.mjs may still
     * allow it. `rebuilt` stands for `deployments` below instead of the object.
     */
    async decideLab(person, request) {
      const { op, bucket } = request;
      const owner = bucketOwner(bucket);
      if (!owner || owner === person.code || bucket === settingsBucket) return deny(NOT_YOURS);
      if (person.admin === true && ADMIN_OPS.has(op)) {
        return people.get(owner) ? { allow: true } : deny('no person has that bucket');
      }
      const want = wanted(request);
      if (!want || !(await mayTag(person))) return deny(NOT_YOURS);
      if (want.kind === 'write') {
        if (want.code !== person.code) return deny('lab tagging takes only your own tags');
        const refusal = refuseTagsFile(request, ['if-match', 'if-none-match'], LAB_TAGS_MAX_BYTES) ?? refuseUnguarded(request);
        if (refusal) return deny(refusal);
      }
      if (want.kind === 'deployments' && request.presigned) return deny('deployments.csv takes no signed link');
      if (people.get(owner)?.status !== 'active') return deny('no active person has that bucket');
      if (want.kind === 'photo') {
        const id = packed(want.mediaID);
        const ok = await inMedia(bucket, ({ photos }) => photos.has(id)
          && (DERIVED.has(want.name) || photos.get(id).name === want.name));
        if (!ok) return deny('that photo is not public');
      }
      if (want.kind === 'write' && !await inMedia(bucket, (table) => table.deployments.has(want.deploymentID))) {
        return deny('no public photo is in that upload');
      }
      return { allow: true, rebuilt: want.kind === 'deployments' };
    },

    /**
     * The owner's deployments.csv as other lab members read it: no copies made
     * from a share, and every position as coarse as lab.json asks. Null for a
     * file that is unusable, undefined when there is none.
     */
    async deployments(bucket, signal) {
      const res = await upstream.send(upstream.url(bucket, DEPLOYMENTS), { signal });
      if (!res.ok) {
        await discardBody(res);
        if (res.status === 404) return undefined;
        throw new Error(`GET ${bucket}/${DEPLOYMENTS} → ${res.status}`);
      }
      const bytes = await readCapped(res, DEPLOYMENTS_MAX_BYTES);
      const { tagging, decimals } = await settings();
      if (!bytes || !tagging) return null;
      return rebuildDeployments(bytes, decimals);
    },
  };
}

async function readLab(upstream, settingsBucket) {
  const res = await upstream.send(upstream.url(settingsBucket, 'lab.json'));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return DEFAULTS;
    throw new Error(`GET ${settingsBucket}/lab.json → ${res.status}`);
  }
  const bytes = await readCapped(res, LAB_MAX_BYTES);
  try {
    const { labTagging, sitePositionDecimals, shareLinks = 'everyone' } = checkLab(bytes ?? Buffer.alloc(0));
    return { tagging: labTagging === true, decimals: sitePositionDecimals, shareLinks };
  } catch {
    return OFF;
  }
}

const isShareCopy = (groups) => groups.split('|').some((group) => group.trim().startsWith('share:'));

/** Null for a file that does not parse or lacks a column this depends on. */
export function rebuildDeployments(bytes, decimals) {
  let rows;
  try {
    rows = csvRows(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  const [header = [], ...body] = rows;
  // A huge header would make every row below an object of that many fields.
  if (header.length > 200) return null;
  if (new Set(header).size !== header.length
      || ['deploymentID', 'latitude', 'longitude', 'deploymentGroups'].some((c) => !header.includes(c))) return null;
  const kept = body
    .map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])))
    .filter((row) => !isShareCopy(row.deploymentGroups))
    .map((row) => (decimals === undefined ? row : { ...row, ...coarser(row, decimals) }));
  return toCsv([DEPLOYMENT_COLUMNS, ...kept.map((row) => DEPLOYMENT_COLUMNS.map((c) => row[c] ?? ''))]);
}

/** A row's position rounded, never claiming to be closer than it already did. What is no position is left out. */
function coarser(row, decimals) {
  if (!isPosition(row)) return { latitude: '', longitude: '' };
  const rounded = roundedPosition(row, decimals);
  const own = (row.coordinateUncertainty ?? '').trim();
  return /^\d+$/.test(own) && Number(own) > Number(rounded.coordinateUncertainty)
    ? { ...rounded, coordinateUncertainty: own } : rounded;
}

// 32 one-byte characters. A slice of the file would keep the whole file in memory.
const packed = (mediaID) => Buffer.from(mediaID, 'hex').toString('latin1');
const flat = (text) => Buffer.from(text).toString();

/**
 * The photos others may see: `{ photos: mediaID → { name, deploymentID },
 * deployments }`, with `deployments` those that hold one. Null, a refusal of
 * every photo in that bucket, stands for a file over the cap or one that does
 * not parse. Only a public row stored under its own `Media/<mediaID>/` counts,
 * never a copy from a share, and not when any other row of that photo doesn't.
 */
async function readMedia(upstream, bucket) {
  const res = await upstream.send(upstream.url(bucket, 'media.csv'));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return { photos: new Map(), deployments: new Set() };
    throw new Error(`GET ${bucket}/media.csv → ${res.status}`);
  }
  const photos = new Map();
  const hidden = new Set();
  // One string per deployment, however many photos it has.
  const ids = new Map();
  let at = null;
  const parser = csvParser((row) => {
    if (!at) {
      at = Object.fromEntries(['mediaID', 'deploymentID', 'filePath', 'filePublic'].map((c) => [c, row.indexOf(c)]));
      if (Object.values(at).includes(-1) || new Set(row).size !== row.length) throw new Error('not a media.csv header');
      return;
    }
    const mediaID = row[at.mediaID] ?? '';
    if (!/^[0-9a-f]{64}$/.test(mediaID)) return;
    const id = packed(mediaID);
    const stored = MEDIA_KEY.exec(row[at.filePath] ?? '');
    if (row[at.filePublic] !== 'true' || stored?.[1] !== mediaID) {
      hidden.add(id);
      return;
    }
    const deploymentID = row[at.deploymentID] ?? '';
    if (!ids.has(deploymentID)) {
      const copy = flat(deploymentID);
      ids.set(copy, copy);
    }
    photos.set(id, { name: flat(stored[2]), deploymentID: ids.get(deploymentID) });
  });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MEDIA_MAX_BYTES) return null;
    try {
      parser.push(decoder.decode(chunk, { stream: true }));
    } catch {
      return null;
    }
  }
  try {
    parser.push(decoder.decode());
    parser.end();
  } catch {
    return null;
  }
  for (const id of hidden) photos.delete(id);
  return { photos, deployments: new Set([...photos.values()].map((photo) => photo.deploymentID)) };
}
