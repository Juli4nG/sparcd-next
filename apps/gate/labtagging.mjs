// Reads of another person's bucket, and the one write there besides a share's
// tags file. Three kinds of caller get in: an admin, who reads everything as
// stored and tags anyone's uploads; everyone who can upload, while lab.json
// turns lab tagging on; and a person given areas or sites, who sees the owner's
// uploads there, and of them only photos taken in the dates they were given
// (GATE.md, Area access). A login that can't upload, a Tagger or a partner,
// sees only what it was given, lab tagging or not. Everything else in another
// person's bucket stays refused, or is left to dropbox.mjs. Also the gate's one
// reader of lab.json, so share links follow its `shareLinks`.

import { createHash } from 'node:crypto';

import { LAB_TAGS_KEY, LAB_TAGS_MAX_BYTES, refuseTagsFile } from './dropbox.mjs';
import { csvLine, csvParser, csvRows, toCsv } from './csv.mjs';
import { buildListing } from './listing.mjs';
import { NOT_YOURS, SITES, bucketOwner, deny, mayUpload, ownBucket } from './rules.mjs';
import { checkLab, isPosition, roundedPosition } from './settings.mjs';
import { discardBody, entityTag, readCapped } from './upstream.mjs';

const ADMIN_OPS = new Set(['GetObject', 'HeadObject', 'ListObjectsV2', 'HeadBucket']);
const DEPLOYMENTS = 'deployments.csv';
const TABLES = new Set(['media.csv', 'observations.csv']);
const MEDIA_KEY = /^Media\/([0-9a-f]{64})\/([^/]+)$/;
const DERIVED = new Set(['thumb.jpg', 'view.jpg']);
const TAGS_PREFIX = 'tags/';
const SETTINGS_MAX_BYTES = 1024 * 1024;
const DEPLOYMENTS_MAX_BYTES = 8 * 1024 * 1024;
export const MEDIA_MAX_BYTES = 64 * 1024 * 1024;
const TABLE_BYTES = 192 * 1024 * 1024;
const TTL_MS = 30_000;
// The owner writes the files the gate filters by row. A row whose fields don't
// line up with the header could be counted in an upload it isn't in.
const STRICT = { strict: true };
// How old a cached copy must be before a photo missing from it is looked for again.
const REREAD_MS = 2000;
// FORMAT.md's deployments.csv. Others get these columns and no more.
const DEPLOYMENT_COLUMNS = ('deploymentID,locationID,locationName,latitude,longitude,coordinateUncertainty,'
  + 'deploymentStart,deploymentEnd,setupBy,cameraID,cameraModel,cameraDelay,cameraHeight,cameraDepth,cameraTilt,'
  + 'cameraHeading,detectionDistance,timestampIssues,baitUse,featureType,habitat,deploymentGroups,deploymentTags,'
  + 'deploymentComments').split(',');

// lab.json can't be read or checked, so nobody but an admin gets in or makes
// share links. No lab.json at all is every default.
const OFF = { tagging: false, decimals: undefined, sites: null, shareLinks: 'admins' };

/** What another person's bucket could allow this request, or null. */
function wanted({ op, key, query }) {
  if (op === 'GetObject' && key === DEPLOYMENTS) return { kind: 'deployments' };
  if (op === 'GetObject' || op === 'HeadObject') {
    if (TABLES.has(key)) return { kind: 'table' };
    const tags = LAB_TAGS_KEY.exec(key);
    if (tags) return { kind: 'tags', deploymentID: tags[1], code: tags[2] };
    const photo = MEDIA_KEY.exec(key);
    return photo ? { kind: 'photo', mediaID: photo[1], name: photo[2] } : null;
  }
  if (op === 'ListObjectsV2') {
    const prefix = query.get('prefix') ?? '';
    if (!prefix.startsWith(TAGS_PREFIX) || prefix.split('/').some((s) => s === '.' || s === '..')) return null;
    return { kind: 'list', delimiter: query.get('delimiter') ?? '' };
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

// As Admin's Sites page reads it: `area:` in any case.
const areaGroup = (groups = '') => groups.split('|').map((g) => g.trim()).find((g) => /^area:/i.test(g))?.slice(5).trim() || null;

/**
 * The area an upload counts in: its site's in the lab's exact site list as it
 * is now, else, for a site a volunteer added, the `area:` group it was made
 * with. `locationID` is trimmed, as the list's IDs are, then matched exactly.
 */
export function areaOf({ locationID = '', deploymentGroups }, sites) {
  const id = locationID.trim();
  return sites.has(id) ? sites.get(id) : areaGroup(deploymentGroups);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The calendar date a time is written with, `2026-11-01` of `2026-11-01T10:00:00-07:00`, or '' when it has none. */
const dayOf = (time = '') => (DAY.test(time.slice(0, 10)) ? time.slice(0, 10) : '');

/** Whether a day of dayOf's is in a grant's dates. Without dates every day is, and so is no day at all. */
const within = (range, day) => !range || (day !== '' && (range.from === null || day >= range.from) && (range.to === null || day <= range.to));

/** Whether a deployments.csv row's days overlap a grant's dates. */
function overlaps(range, { deploymentStart, deploymentEnd }) {
  if (!range) return true;
  const [start, end] = [dayOf(deploymentStart), dayOf(deploymentEnd)];
  return start !== '' && end !== '' && (range.to === null || start <= range.to) && (range.from === null || end >= range.from);
}

/**
 * The uploads a grant gives of a deployments.csv as read, by deploymentID:
 * those whose area or site was given, and that overlap its dates. Null for a
 * file that is unusable, or that gives one deploymentID two rows, which could
 * each put it in a different area.
 */
function uploadsIn(stored, grant, sites) {
  if (stored === null || stored?.ambiguous) return null;
  return new Set((stored?.rows ?? []).filter((row) => gives(grant, row, sites) && overlaps(grant.range, row)).map((row) => row.deploymentID));
}

/** Whether a grant gives this site or upload: by its area, found as areaOf does, or by its locationID, trimmed. */
const gives = ({ areas, sites: picked }, row, sites) => areas.has(areaOf(row, sites)) || picked.has((row.locationID ?? '').trim());

/**
 * What a person sees of others' uploads by grant: `{ areas, sites, range }`,
 * with `range` the dates their photos were taken in, or null for any. Null for
 * one who sees every upload others may see: an admin, and anyone who uploads
 * while lab tagging is on.
 */
function grantOf(person, lab) {
  if (person.admin === true || (lab.tagging && mayUpload(person))) return null;
  const { dataFrom = null, dataTo = null } = person;
  return {
    areas: new Set(person.areas ?? []),
    sites: new Set(person.sites ?? []),
    range: dataFrom === null && dataTo === null ? null : { from: dataFrom, to: dataTo },
  };
}

const granted = (grant) => grant.areas.size > 0 || grant.sites.size > 0;

/**
 * A file the gate answers itself, with an ETag of its name and the exact bytes
 * sent, so an edit to rows the caller can't see never shows as a change.
 */
function csvFile(name, body) {
  const etag = createHash('sha256').update(`${name}\n`).update(body).digest('hex').slice(0, 32);
  return { body, contentType: 'text/csv; charset=utf-8', etag: `"${etag}"` };
}

export function makeLabTagging({ upstream, people, settingsBucket, log = () => {}, now = Date.now, tableBytes = TABLE_BYTES }) {
  let lab = null;

  /**
   * `{ tagging, decimals, sites, shareLinks }`, with `sites` each exact site's
   * area by locationID, or null while area access is shut: the list or
   * lab.json can't be read or checked.
   */
  function settings() {
    if (!lab || now() - lab.at >= TTL_MS) {
      const entry = { at: now() };
      // Off for the requests waiting on this read; the next one reads again.
      const unread = (what) => (err) => {
        if (lab === entry) lab = null;
        log(`${what} could not be read`, err);
      };
      entry.read = readLab(upstream, settingsBucket, unread('the site list')).catch((err) => {
        unread('lab.json')(err);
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

  /** The owner's copy of media.csv, read again once 30 s old. */
  function mediaEntry(bucket) {
    let entry = media.get(bucket);
    if (!entry || now() - entry.at >= TTL_MS) {
      for (const [name, old] of media) if (now() - old.at >= TTL_MS) media.delete(name);
      entry = load(bucket);
      media.set(bucket, entry);
    }
    return entry;
  }

  /** Whether the owner's media.csv passes `test`, with one newer look when a copy a while old does not. */
  async function inMedia(bucket, test) {
    const entry = mediaEntry(bucket);
    const age = now() - entry.at;
    const table = await entry.read;
    if (!table) return false;
    if (test(table)) return true;
    if (age <= REREAD_MS) return false;
    const newer = await again(bucket, entry);
    return newer !== null && test(newer);
  }

  // The owners' tables as read, by bucket, then name, for 30 s or until the
  // gate carries a write of one: deployments.csv for everyone others may read,
  // and media.csv and observations.csv for callers who see only some uploads. A
  // read serves every request waiting on it, so no one request's signal stops
  // it. Past `tableBytes` held, the owners read least recently go first: the
  // map keeps them in that order.
  const tables = new Map();
  let held = 0;
  function drop(bucket, name) {
    const own = tables.get(bucket);
    const entry = own?.get(name);
    if (!entry) return;
    held -= entry.size;
    own.delete(name);
    if (!own.size) tables.delete(bucket);
  }
  function table(bucket, name) {
    let entry = tables.get(bucket)?.get(name);
    if (entry && now() - entry.at >= TTL_MS) entry = undefined;
    if (!entry) for (const [owner, theirs] of tables) for (const [old, { at }] of theirs) if (now() - at >= TTL_MS) drop(owner, old);
    const own = tables.get(bucket) ?? new Map();
    tables.delete(bucket);
    tables.set(bucket, own);
    if (!entry) {
      entry = { at: now(), size: 0, read: (name === DEPLOYMENTS ? readDeployments : readRows)(upstream, bucket, name) };
      own.set(name, entry);
      const kept = () => tables.get(bucket) === own && own.get(name) === entry;
      entry.read.then((got) => {
        if (!kept()) return;
        entry.size = got?.size ?? 0;
        held += entry.size;
        for (const [owner, theirs] of tables) {
          if (held <= tableBytes) break;
          for (const old of [...theirs.keys()]) drop(owner, old);
        }
      }, () => { if (kept()) drop(bucket, name); });
    }
    return entry.read;
  }

  return {
    /** The lab's areas, every `area:` group in its exact site list, and its sites by locationID. None while it can't be read. */
    async known() {
      const { sites } = await settings();
      return { areas: new Set([...(sites?.values() ?? [])].filter((area) => area !== null)), sites: new Set(sites?.keys() ?? []) };
    },

    /**
     * Whether this person may tag other people's uploads: an admin always,
     * everyone who uploads while lab.json turns lab tagging on, and a person who
     * tags the areas or sites they were given, a Tagger too. A partner tags
     * nothing.
     */
    async mayTag(person) {
      if (person.admin === true) return true;
      const lab = await settings();
      if (lab.tagging && mayUpload(person)) return true;
      return person.areaAccess === 'tag' && lab.sites !== null && granted(grantOf(person, lab));
    },

    /** Whether this person may make share links: `shares.json` and `shared/` in their own bucket. */
    async mayShare(person) {
      if (!mayUpload(person)) return false;
      return person.admin === true || (await settings()).shareLinks !== 'admins';
    },

    /** The gate just saw lab.json or the site list written. */
    forgetLab() { lab = null; },
    /** The gate just saw this bucket's `key` written. */
    forget(bucket, key) {
      if (key === 'media.csv') media.delete(bucket);
      drop(bucket, key);
    },

    /**
     * The other people whose uploads `person` may read: everyone for an admin,
     * every active person while lab tagging is on for someone who uploads, and
     * otherwise the active people with an upload in what they were given.
     */
    async readable(person) {
      const lab = await settings();
      const others = people.all().filter((p) => p.code !== person.code);
      if (person.admin === true) return others;
      const active = others.filter((p) => p.status === 'active');
      const grant = grantOf(person, lab);
      if (!grant) return active;
      if (!granted(grant) || !lab.sites) return [];
      const seen = await Promise.all(active.map((p) => table(ownBucket(p.code), DEPLOYMENTS)
        .then((stored) => uploadsIn(stored, grant, lab.sites)?.size > 0, (err) => { log(`deployments of ${p.code} could not be read`, err); return false; })));
      return active.filter((_, i) => seen[i]);
    },

    /**
     * Judges a request `decide` refused as another person's bucket. A refusal
     * with NOT_YOURS is nothing of this module's, and dropbox.mjs may still
     * allow it. `rebuilt` names a file the gate answers itself (`answer`),
     * `uploads` the deploymentIDs a caller with a grant may see, `range` the
     * dates of the photos they may see, `deployments` and `media` the reads of
     * the owner's files that judged it, and `code` the caller's, whose own tags
     * files a listing shows as stored.
     */
    async decideLab(person, request) {
      const { op, bucket } = request;
      const owner = bucketOwner(bucket);
      if (!owner || owner === person.code || bucket === settingsBucket) return deny(NOT_YOURS);
      const admin = person.admin === true;
      if (admin && ADMIN_OPS.has(op)) {
        return people.get(owner) ? { allow: true } : deny('no person has that bucket');
      }
      const want = wanted(request);
      if (!want) return deny(NOT_YOURS);
      const lab = await settings();
      const grant = grantOf(person, lab);
      if (grant && !(granted(grant) && lab.sites)) return deny(NOT_YOURS);
      if (want.kind === 'write') {
        if (grant && person.areaAccess !== 'tag') return deny('you may see these uploads, not tag them');
        if (want.code !== person.code) return deny('lab tagging takes only your own tags');
        const refusal = refuseTagsFile(request, ['if-match', 'if-none-match'], LAB_TAGS_MAX_BYTES) ?? refuseUnguarded(request);
        if (refusal) return deny(refusal);
      }
      if (want.kind === 'deployments' && request.presigned) return deny('deployments.csv takes no signed link');
      if (want.kind === 'list' && want.delimiter) return deny('a listing of tags/ takes no delimiter');
      if (people.get(owner)?.status !== 'active') return deny('no active person has that bucket');
      // The answer is built from these same reads, so a write or an eviction in between can't serve rows they didn't allow.
      const deployments = grant ? await table(bucket, DEPLOYMENTS) : undefined;
      const uploads = grant ? uploadsIn(deployments, grant, lab.sites) : undefined;
      if (uploads === null) return deny('deployments.csv in that bucket is unusable');
      if (uploads && !uploads.size) return deny(NOT_YOURS);
      const range = grant?.range ?? null;
      const media = uploads ? await mediaEntry(bucket).read : undefined;
      // A photo in two public rows could be in an upload outside the caller's grant as well.
      if (media?.ambiguous) return deny('media.csv in that bucket is unusable');
      const seen = (deploymentID) => !uploads || uploads.has(deploymentID);
      if (want.kind === 'photo') {
        const id = packed(want.mediaID);
        const ok = await inMedia(bucket, ({ photos, ambiguous }) => !(uploads && ambiguous) && visible(photos.get(id), uploads, range)
          && (DERIVED.has(want.name) || photos.get(id).name === want.name));
        if (!ok) return deny('that photo is not public');
      }
      if (want.kind === 'tags' && !seen(want.deploymentID)) return deny('that upload is not in your areas');
      // Someone else's file may hold rows on photos the caller can't see. One's own stays as stored, as its ETag guards the next save.
      if (want.kind === 'tags' && want.code !== person.code) return { allow: true, rebuilt: request.key, uploads, range, media };
      if (want.kind === 'write') {
        if (!seen(want.deploymentID)) return deny('that upload is not in your areas');
        const ok = await inMedia(bucket, (t) => !(uploads && t.ambiguous) && t.deployments.has(want.deploymentID)
          && (!range || datedIn(t.photos, want.deploymentID, range)));
        if (!ok) return deny('no public photo is in that upload');
      }
      if (want.kind === 'deployments') return { allow: true, rebuilt: DEPLOYMENTS, uploads, deployments };
      if (want.kind === 'list') return { allow: true, rebuilt: TAGS_PREFIX, uploads, code: person.code };
      if (uploads && want.kind === 'table') return { allow: true, rebuilt: request.key, uploads, range, media };
      return { allow: true };
    },

    /**
     * The file a verdict with `rebuilt` stands for: `{ body, contentType, etag }`,
     * null for a stored file that is unusable, undefined when there is none.
     * deployments.csv comes as others read it: no copies made from a share, and
     * every position as coarse as lab.json asks. sites.csv keeps the sites in
     * `areas`, each site's area found as an upload's is, and those in `sites`.
     * A verdict judged on reads of the owner's `deployments` or `media` is
     * answered from them; without them the answer reads its own.
     */
    async answer({ rebuilt, uploads, range = null, deployments, media, areas, sites: picked, code }, bucket, prefix) {
      if (rebuilt === SITES) {
        const [bytes, lab] = await Promise.all([readObject(upstream, settingsBucket, SITES, SETTINGS_MAX_BYTES), settings()]);
        if (bytes === undefined) return undefined;
        if (!bytes || !lab.sites) return null;
        const [header, ...rows] = csvRows(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        const at = { locationID: header.indexOf('locationID'), deploymentGroups: header.indexOf('deploymentGroups') };
        const grant = { areas: new Set(areas), sites: new Set(picked) };
        const inView = (cells) => gives(grant, { locationID: cells[at.locationID], deploymentGroups: cells[at.deploymentGroups] }, lab.sites);
        return csvFile(SITES, toCsv([header, ...rows.filter(inView)]));
      }
      const seen = (deploymentID) => !uploads || uploads.has(deploymentID);
      if (rebuilt === TAGS_PREFIX) {
        const keys = (await upstream.listAll(bucket, prefix)).flatMap((entry) => {
          const m = LAB_TAGS_KEY.exec(entry.key);
          if (!m || !seen(m[1])) return [];
          // Someone else's file is served filtered: its stored time, tag and size would show edits to rows the caller can't see.
          return [m[2] === code ? entry : { key: entry.key }];
        });
        return { body: buildListing({ bucket, prefix, keys, commonPrefixes: [] }), contentType: 'application/xml' };
      }
      const tags = LAB_TAGS_KEY.exec(rebuilt);
      const photosOf = () => (media === undefined ? mediaEntry(bucket).read : media);
      if (tags) {
        const [file, table] = await Promise.all([readTags(upstream, bucket, rebuilt), photosOf()]);
        if (file === undefined) return undefined;
        if (!file || !table || (uploads && table.ambiguous)) return null;
        const { header, rows, at } = file;
        const shown = (cells) => {
          const photo = /^[0-9a-f]{64}$/.test(cells[at.mediaID]) ? table.photos.get(packed(cells[at.mediaID])) : undefined;
          return cells[at.deploymentID] === tags[1] && photo?.deploymentID === tags[1] && within(range, photo.day);
        };
        return csvFile(rebuilt, toCsv([header, ...rows.filter(shown)]));
      }
      const stored = rebuilt === DEPLOYMENTS && deployments !== undefined ? deployments : await table(bucket, rebuilt);
      if (!stored) return stored;
      const { tagging, decimals, sites } = await settings();
      if (rebuilt === DEPLOYMENTS) {
        // Turned off, or unreadable, since the verdict.
        if (uploads ? !sites || stored.ambiguous : !tagging) return null;
        const rows = stored.rows.filter((row) => seen(row.deploymentID))
          .map((row) => (decimals === undefined ? row : { ...row, ...coarser(row, decimals) }));
        return csvFile(DEPLOYMENTS, toCsv([DEPLOYMENT_COLUMNS, ...rows.map((row) => DEPLOYMENT_COLUMNS.map((c) => row[c] ?? ''))]));
      }
      // A media.csv row is dated by its photo's time. An observation is kept only on a photo the caller may see, or, when
      // on no photo, by its own start.
      const onPhotos = range && rebuilt === 'observations.csv' ? await photosOf() : undefined;
      if (onPhotos === null || onPhotos?.ambiguous) return null;
      const dated = !range ? () => true
        : onPhotos ? (i) => (stored.media[i] === '' ? within(range, stored.days[i]) : visible(onPhotos.photos.get(stored.media[i]), uploads, range))
          : (i) => within(range, stored.days[i]);
      const body = [stored.header];
      for (let i = 0; i < stored.lines.length; i += 1) if (seen(stored.deployments[i]) && dated(i)) body.push(stored.lines[i]);
      return csvFile(rebuilt, body.join(''));
    },
  };
}

/** Whether a photo of readMedia's is one this caller may see: in an upload they see, and taken in their grant's dates. */
const visible = (photo, uploads, range) => photo !== undefined && (!uploads || uploads.has(photo.deploymentID)) && within(range, photo.day);

/** Whether an upload has a photo taken in these dates. */
function datedIn(photos, deploymentID, range) {
  for (const photo of photos.values()) if (photo.deploymentID === deploymentID && within(range, photo.day)) return true;
  return false;
}

/** An object's body, null when it is over `max` bytes, undefined when there is none. */
async function readObject(upstream, bucket, key, max) {
  const res = await upstream.send(upstream.url(bucket, key));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return undefined;
    throw new Error(`GET ${bucket}/${key} → ${res.status}`);
  }
  return readCapped(res, max);
}

/** A site list that can't be read leaves lab.json's settings as they are, and `unread` hears why. */
async function readLab(upstream, settingsBucket, unread) {
  const [bytes, sites] = await Promise.all([
    readObject(upstream, settingsBucket, 'lab.json', SETTINGS_MAX_BYTES),
    readSites(upstream, settingsBucket).catch((err) => {
      unread(err);
      return null;
    }),
  ]);
  try {
    const { labTagging, sitePositionDecimals, shareLinks = 'everyone' } = bytes === undefined ? {} : checkLab(bytes ?? Buffer.alloc(0));
    return { tagging: labTagging === true, decimals: sitePositionDecimals, sites, shareLinks };
  } catch {
    return OFF;
  }
}

/** Each exact site's area by locationID, null for a list over the cap, that doesn't parse or names a site twice. */
async function readSites(upstream, settingsBucket) {
  const exact = await readObject(upstream, settingsBucket, 'access/sites.csv', SETTINGS_MAX_BYTES);
  // A lab whose list predates access/sites.csv has it only as people read it, with the same areas.
  const bytes = exact === undefined ? await readObject(upstream, settingsBucket, SITES, SETTINGS_MAX_BYTES) : exact;
  if (!bytes) return bytes === undefined ? new Map() : null;
  let header;
  let body;
  try {
    [header = [], ...body] = csvRows(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  const id = header.indexOf('locationID');
  const groups = header.indexOf('deploymentGroups');
  const sites = new Map(body.map((cells) => [(cells[id] ?? '').trim(), areaGroup(groups < 0 ? '' : cells[groups])]));
  // Settings writes refuse a repeated site, but a list put in place another way could still carry
  // one, and which of its areas wins would decide who sees that site.
  return sites.size === body.length ? sites : null;
}

const offered = (row) => !row.deploymentGroups.split('|').some((group) => group.trim().startsWith('share:'));

/** Every row, share copies too, or null for a file that does not parse or lacks a column this depends on. */
function deploymentRows(bytes) {
  let rows;
  try {
    rows = csvRows(new TextDecoder('utf-8', { fatal: true }).decode(bytes), STRICT);
  } catch {
    return null;
  }
  const [header = [], ...body] = rows;
  // A huge header would make every row below an object of that many fields.
  if (header.length > 200) return null;
  if (new Set(header).size !== header.length
      || ['deploymentID', 'latitude', 'longitude', 'deploymentGroups'].some((c) => !header.includes(c))) return null;
  return body.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])));
}

/** Null for a file that does not parse or lacks a column this depends on. */
export function rebuildDeployments(bytes, decimals) {
  const kept = deploymentRows(bytes)?.filter(offered).map((row) => (decimals === undefined ? row : { ...row, ...coarser(row, decimals) }));
  return kept ? toCsv([DEPLOYMENT_COLUMNS, ...kept.map((row) => DEPLOYMENT_COLUMNS.map((c) => row[c] ?? ''))]) : null;
}

/**
 * `{ rows, ambiguous, size }` of the owner's deployments.csv: the rows others
 * may read, whether any two rows share a deploymentID, and the file's bytes.
 * Null when unusable, undefined when there is none.
 */
async function readDeployments(upstream, bucket, name) {
  const bytes = await readObject(upstream, bucket, name, DEPLOYMENTS_MAX_BYTES);
  const rows = bytes && deploymentRows(bytes);
  if (!rows) return rows;
  const ambiguous = new Set(rows.map((row) => row.deploymentID)).size !== rows.length;
  return { rows: rows.filter(offered), ambiguous, size: bytes.length };
}

/**
 * A tags file as `{ header, rows, at }`, with `at` where its deploymentID and
 * mediaID are. Null for one over the cap, that does not parse or lacks either
 * column, undefined when there is none.
 */
async function readTags(upstream, bucket, key) {
  const bytes = await readObject(upstream, bucket, key, LAB_TAGS_MAX_BYTES);
  if (!bytes) return bytes;
  let header;
  let rows;
  try {
    [header = [], ...rows] = csvRows(new TextDecoder('utf-8', { fatal: true }).decode(bytes), STRICT);
  } catch {
    return null;
  }
  const at = { deploymentID: header.indexOf('deploymentID'), mediaID: header.indexOf('mediaID') };
  if (at.deploymentID < 0 || at.mediaID < 0 || new Set(header).size !== header.length) return null;
  return { header, rows, at };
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

/** Streams a capped CSV body into `onRow`. False for a file over the cap or one that does not parse. */
async function parseBody(res, onRow) {
  const parser = csvParser(onRow, STRICT);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MEDIA_MAX_BYTES) return false;
      parser.push(decoder.decode(chunk, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } catch {
    return false;
  } finally {
    await discardBody(res);
  }
  return true;
}

const isPublic = (row, at, mediaID) => row[at.filePublic] === 'true' && MEDIA_KEY.exec(row[at.filePath] ?? '')?.[1] === mediaID;

/**
 * media.csv or observations.csv as the owner stored it, row by row, for
 * callers who see only some uploads: `{ header, lines, deployments, days,
 * media, size }`, with each line's deploymentID and day (dayOf) at the same
 * place: a photo's `timestamp`, an observation's `eventStart`. For
 * observations.csv, `media` has each line's photo as packed, or '' when it is
 * on none. media.csv keeps only the rows that authorize a photo (readMedia).
 * Null for a file over the cap, one that does not parse, or a media.csv with a
 * photo in two public rows; undefined when there is none.
 */
async function readRows(upstream, bucket, name) {
  const res = await upstream.send(upstream.url(bucket, name));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return undefined;
    throw new Error(`GET ${bucket}/${name} → ${res.status}`);
  }
  const isMedia = name === 'media.csv';
  const needed = isMedia ? ['mediaID', 'deploymentID', 'filePath', 'filePublic'] : ['deploymentID'];
  let header = null;
  let at = null;
  // What the lines held take, at a byte a character, as for the text the apps write.
  let size = 0;
  const lines = [];
  const deployments = [];
  const days = [];
  const media = [];
  const photos = [];
  const hidden = new Set();
  const one = interned();
  const parsed = await parseBody(res, (row) => {
    if (!at) {
      at = Object.fromEntries(needed.map((c) => [c, row.indexOf(c)]));
      if (Object.values(at).includes(-1) || new Set(row).size !== row.length) throw new Error(`not a ${name} header`);
      // Not needed: without them no row has a day or a photo, which matters only to a grant with dates.
      at.day = row.indexOf(isMedia ? 'timestamp' : 'eventStart');
      at.mediaID = isMedia ? at.mediaID : row.indexOf('mediaID');
      header = csvLine(row);
      return;
    }
    if (isMedia) {
      const mediaID = row[at.mediaID] ?? '';
      if (!/^[0-9a-f]{64}$/.test(mediaID)) return;
      if (!isPublic(row, at, mediaID)) {
        hidden.add(packed(mediaID));
        return;
      }
      photos.push(packed(mediaID));
    } else {
      const mediaID = row[at.mediaID] ?? '';
      media.push(/^[0-9a-f]{64}$/.test(mediaID) ? packed(mediaID) : mediaID === '' ? '' : NO_PHOTO);
    }
    const line = csvLine(row);
    size += line.length;
    lines.push(line);
    deployments.push(one(row[at.deploymentID] ?? ''));
    days.push(one(dayOf(row[at.day])));
  });
  if (!parsed || !header || new Set(photos).size !== photos.length) return null;
  if (hidden.size) {
    const keep = (_, i) => !hidden.has(photos[i]);
    return { header, lines: lines.filter(keep), deployments: deployments.filter(keep), days: days.filter(keep), media, size };
  }
  return { header, lines, deployments, days, media, size };
}

// An observation's mediaID that names no photo: it is on none the caller may see, and isn't one on no photo at all.
const NO_PHOTO = 'x';

/** One string for each distinct value, however many rows have it, copied out of the text it came from. */
function interned() {
  const seen = new Map();
  return (value) => {
    if (!seen.has(value)) {
      const copy = flat(value);
      seen.set(copy, copy);
    }
    return seen.get(value);
  };
}

/**
 * The photos others may see: `{ photos: mediaID → { name, deploymentID, day },
 * deployments, ambiguous }`, with `day` dayOf its `timestamp`, `deployments`
 * those that hold one, and
 * `ambiguous` whether any photo has two public rows. Null, a refusal of every
 * photo in that bucket, stands for a file over the cap or one that does not
 * parse. Only a public row stored under its own `Media/<mediaID>/` counts,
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
  const one = interned();
  let at = null;
  let ambiguous = false;
  const parsed = await parseBody(res, (row) => {
    if (!at) {
      at = Object.fromEntries(['mediaID', 'deploymentID', 'filePath', 'filePublic'].map((c) => [c, row.indexOf(c)]));
      if (Object.values(at).includes(-1) || new Set(row).size !== row.length) throw new Error('not a media.csv header');
      at.timestamp = row.indexOf('timestamp');
      return;
    }
    const mediaID = row[at.mediaID] ?? '';
    if (!/^[0-9a-f]{64}$/.test(mediaID)) return;
    const id = packed(mediaID);
    if (!isPublic(row, at, mediaID)) {
      hidden.add(id);
      return;
    }
    if (photos.has(id)) ambiguous = true;
    photos.set(id, { name: flat(MEDIA_KEY.exec(row[at.filePath])[2]), deploymentID: one(row[at.deploymentID] ?? ''), day: one(dayOf(row[at.timestamp])) });
  });
  if (!parsed) return null;
  for (const id of hidden) photos.delete(id);
  return { photos, deployments: new Set([...photos.values()].map((photo) => photo.deploymentID)), ambiguous };
}
