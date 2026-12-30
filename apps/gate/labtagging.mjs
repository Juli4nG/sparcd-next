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
import { setTimeout as delay } from 'node:timers/promises';

import { LAB_TAGS_KEY, TAGS_MAX_BYTES, refuseTagsFile } from './dropbox.mjs';
import { csvLine, csvParser, csvRows, toCsv } from './csv.mjs';
import { buildListing } from './listing.mjs';
import { isDay, refusal } from './people.mjs';
import { NOT_YOURS, SITES, bucketOwner, deny, mayUpload, ownBucket } from './rules.mjs';
import { readRemovals, removedOf } from './removals.mjs';
import { checkLab, isPosition, roundedPosition } from './settings.mjs';
import { discardBody, entityTag, readCapped } from './upstream.mjs';

const ADMIN_OPS = new Set(['GetObject', 'HeadObject', 'ListObjectsV2', 'HeadBucket']);
const DEPLOYMENTS = 'deployments.csv';
const TABLES = new Set(['media.csv', 'observations.csv']);
// What `table` keeps media.csv under with the rows that authorize no photo too.
const WHOLE_MEDIA = 'media.csv, every row';
const MEDIA_KEY = /^Media\/([0-9a-f]{64})\/([^/]+)$/;
const MEDIA_ID = /^[0-9a-f]{64}$/;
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
// Tries of a read that decides whose uploads someone sees, and how many owners' lists are read at once: storage answers 429 to bursts.
const READS = 5;
const OWNERS_AT_ONCE = 8;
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

// FORMAT.md, Times: the camera's wall clock with its offset, no fractions and no `Z`.
const TIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d[+-]([01]\d|2[0-3]):[0-5]\d$/;

/** The date a time is written with, `2026-11-01` of `2026-11-01T10:00:00-07:00`, or '' for one written otherwise or on no real date. */
function dayOf(time = '') {
  const day = TIME.exec(time)?.[1];
  return day && isDay(day) ? day : '';
}

/** Whether a day of dayOf's is in a grant's dates. Without dates every day is, and so is no day at all. */
const within = (range, day) => !range || (day !== '' && (range.from === null || day >= range.from) && (range.to === null || day <= range.to));

/** Whether a deployments.csv row's days overlap a grant's dates. One that ends before it starts overlaps none. */
function overlaps(range, { deploymentStart, deploymentEnd }) {
  if (!range) return true;
  const [start, end] = [dayOf(deploymentStart), dayOf(deploymentEnd)];
  return start !== '' && end !== '' && Date.parse(deploymentEnd) >= Date.parse(deploymentStart)
    && (range.to === null || start <= range.to) && (range.from === null || end >= range.from);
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

export function makeLabTagging({ upstream, people, settingsBucket, log = () => {}, now = Date.now, tableBytes = TABLE_BYTES, retryMs = 200 }) {
  let lab = null;

  /** `read` again after a passing failure. One that timed out has had its minute. */
  async function persist(read) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await read();
      } catch (err) {
        if (attempt === READS || err.name === 'TimeoutError') throw err;
        await delay((0.5 + Math.random() / 2) * retryMs * 2 ** (attempt - 1));
      }
    }
  }

  /**
   * `{ tagging, decimals, sites, shareLinks, unread }`, with `sites` each exact
   * site's area by locationID, or null while area access is shut: the list or
   * lab.json can't be read or checked. `unread` names the one storage
   * didn't give, if any.
   */
  function settings() {
    if (!lab || now() - lab.at >= TTL_MS) {
      const entry = { at: now() };
      // Off for the requests waiting on this read; the next one reads again.
      const unread = (what) => (err) => {
        if (lab === entry) lab = null;
        log(`${what} could not be read`, err);
      };
      entry.read = readLab(upstream, settingsBucket, persist, unread('the site list')).catch((err) => {
        unread('lab.json')(err);
        return { ...OFF, unread: 'lab.json' };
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
      entry = { at: now(), size: 0, read: name === DEPLOYMENTS ? persist(() => readDeployments(upstream, bucket, name))
        : name === WHOLE_MEDIA ? readRows(upstream, bucket, 'media.csv', { whole: true }) : readRows(upstream, bucket, name) };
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

  // Each owner's helpers' tags files as readHelpers gives them, read again once
  // 30 s old or once the gate carries a write to that bucket's tags/, and then
  // only the files whose ETag changed.
  const helpers = new Map();
  function helpersOf(bucket) {
    let entry = helpers.get(bucket);
    if (!entry || now() - entry.at >= TTL_MS) {
      for (const [name, old] of helpers) if (name !== bucket && now() - old.at >= TTL_MS) helpers.delete(name);
      const next = { at: now(), read: readHelpers(upstream, bucket, entry?.read, log) };
      next.read.catch(() => { if (helpers.get(bucket) === next) helpers.delete(bucket); });
      helpers.set(bucket, next);
      entry = next;
    }
    return entry.read;
  }

  const unanswered = () => refusal(503, "the list of uploads couldn't be read just now");
  /** Refuses to answer from settings that weren't read. With lab.json unread, whether lab tagging would show everyone's isn't known either. */
  function sureOf(person, lab) {
    if (lab.unread && (granted(grantOf(person, lab)) || (lab.unread === 'lab.json' && mayUpload(person)))) throw unanswered();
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
     * nothing. A 503 when storage won't say.
     */
    async mayTag(person) {
      if (person.admin === true) return true;
      const lab = await settings();
      if (lab.tagging && mayUpload(person)) return true;
      sureOf(person, lab);
      return person.areaAccess === 'tag' && lab.sites !== null && granted(grantOf(person, lab));
    },

    /** Whether this person may make share links: `shares.json` and `shared/` in their own bucket. */
    async mayShare(person) {
      if (!mayUpload(person)) return false;
      return person.admin === true || (await settings()).shareLinks !== 'admins';
    },

    /** The gate just saw lab.json or the site list written. */
    forgetLab() { lab = null; },
    /** The owner's own upload as stored, removed or not: undefined when there is none, null when the file is unusable. */
    async storedUpload(bucket, deploymentID) {
      const bytes = await readObject(upstream, bucket, DEPLOYMENTS, DEPLOYMENTS_MAX_BYTES);
      if (bytes === undefined) return undefined;
      const rows = bytes && deploymentRows(bytes);
      return rows ? rows.find((row) => row.deploymentID === deploymentID && offered(row)) : null;
    },
    /** The gate just saw this bucket's `key` written. */
    forget(bucket, key) {
      if (key === 'media.csv') {
        media.delete(bucket);
        drop(bucket, WHOLE_MEDIA);
      }
      // Kept, so the next read skips the files that didn't change.
      if (LAB_TAGS_KEY.test(key) && helpers.has(bucket)) helpers.get(bucket).at = -Infinity;
      drop(bucket, key);
    },

    /**
     * The other people whose uploads `person` may read: everyone for an admin,
     * every active person while lab tagging is on for someone who uploads, and
     * otherwise the active people with an upload in what they were given. A 503
     * when storage won't say: a shorter list would pass for the whole one.
     */
    async readable(person) {
      const lab = await settings();
      const others = people.all().filter((p) => p.code !== person.code);
      if (person.admin === true) return others;
      const active = others.filter((p) => p.status === 'active');
      const grant = grantOf(person, lab);
      if (!grant) return active;
      sureOf(person, lab);
      if (!granted(grant) || !lab.sites) return [];
      const seen = await mapLimited(active, OWNERS_AT_ONCE, async (p) => {
        const stored = await table(ownBucket(p.code), DEPLOYMENTS).catch((err) => {
          log(`deployments of ${p.code} could not be read`, err);
          throw unanswered();
        });
        return uploadsIn(stored, grant, lab.sites)?.size > 0;
      });
      return active.filter((_, i) => seen[i]);
    },

    /**
     * Judges a request `decide` refused as another person's bucket. A refusal
     * with NOT_YOURS is nothing of this module's, and dropbox.mjs may still
     * allow it. `rebuilt` names a file the gate answers itself (`answer`),
     * `uploads` the deploymentIDs a caller with a grant may see, `range` the
     * dates of the photos they may see, `deployments`, `media` and `helpers`
     * the reads of the owner's files that judged it, and `code` the caller's,
     * whose own tags files a listing shows as stored.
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
        const refusal = refuseTagsFile(request, ['if-match', 'if-none-match']) ?? refuseUnguarded(request);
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
      const helpers = want.kind === 'deployments' ? undefined : await helpersOf(bucket);
      const view = { uploads, range, helpers, code: person.code };
      if (want.kind === 'photo') {
        const id = packed(want.mediaID);
        const ok = await inMedia(bucket, ({ photos, ambiguous }) => !(uploads && ambiguous) && sees(view, photos, id)
          && (DERIVED.has(want.name) || photos.get(id).name === want.name));
        if (!ok) return deny('that photo is not public');
      }
      if (want.kind === 'tags' && !seen(want.deploymentID)) return deny('that upload is not one you were given');
      // Someone else's file may hold rows on photos the caller can't see. One's own stays as stored, as its ETag guards the next save.
      if (want.kind === 'tags' && want.code !== person.code) return { allow: true, rebuilt: request.key, ...view, media };
      if (want.kind === 'write') {
        if (!seen(want.deploymentID)) return deny('that upload is not one you were given');
        const ok = await inMedia(bucket, (t) => !(uploads && t.ambiguous) && offeredIn(view, t.photos, want.deploymentID));
        if (!ok) return deny('no photo of that upload is offered to you');
        const changed = await changedPhotos(upstream, bucket, request, want.deploymentID);
        // The client reads the file again on a 412, as for one upstream refuses.
        if (changed === CHANGED) return { ...deny(CHANGED), status: 412 };
        if (typeof changed === 'string') return deny(changed);
        const all = await inMedia(bucket, (t) => !(uploads && t.ambiguous)
          && [...changed].every((id) => sees(view, t.photos, id) && t.photos.get(id).deploymentID === want.deploymentID));
        if (!all) return deny('that save changes tags on a photo you may not tag');
      }
      if (want.kind === 'deployments') return { allow: true, rebuilt: DEPLOYMENTS, uploads, deployments };
      if (want.kind === 'list') return { allow: true, rebuilt: TAGS_PREFIX, ...view, media };
      if (uploads && want.kind === 'table') return { allow: true, rebuilt: request.key, ...view, media };
      if (request.key === 'media.csv' && withdrawsAny(helpers, person.code)) return { allow: true, rebuilt: request.key, ...view };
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
    async answer({ rebuilt, uploads, range = null, helpers, code, deployments, media, areas, sites: picked }, bucket, prefix) {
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
      const view = { uploads, range, helpers, code };
      const photosOf = () => (media === undefined ? mediaEntry(bucket).read : media);
      // A row of someone else's tags file shows when its photo, in that file's upload, is one the caller sees.
      const shows = (photos, deploymentID, id) => photos.get(id)?.deploymentID === deploymentID && sees(view, photos, id);
      if (rebuilt === TAGS_PREFIX) {
        const table = await photosOf();
        const usable = table && !(uploads && table.ambiguous);
        const keys = [...helpers.files.values()].flatMap(({ entry, deploymentID, code: by, photos }) => {
          if (!entry.key.startsWith(prefix) || !seen(deploymentID)) return [];
          if (by === code) return [entry];
          // Served filtered: its stored time, tag and size would show edits to rows the caller can't see.
          return usable && photos && some(photos, (id) => shows(table.photos, deploymentID, id)) ? [{ key: entry.key }] : [];
        });
        return { body: buildListing({ bucket, prefix, keys, commonPrefixes: [] }), contentType: 'application/xml' };
      }
      const tags = LAB_TAGS_KEY.exec(rebuilt);
      if (tags) {
        const [file, table] = await Promise.all([readTags(upstream, bucket, rebuilt), photosOf()]);
        if (file === undefined) return undefined;
        if (!file || !table || (uploads && table.ambiguous)) return null;
        const { header, rows, at } = file;
        const shown = rows.filter((cells) => cells[at.deploymentID] === tags[1] && MEDIA_ID.test(cells[at.mediaID])
          && shows(table.photos, tags[1], packed(cells[at.mediaID])));
        // With none of its rows to show, to this caller there is no such file.
        return shown.length ? csvFile(rebuilt, toCsv([header, ...shown])) : undefined;
      }
      if (rebuilt === 'media.csv' && !uploads) {
        const stored = await table(bucket, WHOLE_MEDIA);
        const body = stored && withheld(stored, (i) => withdrawn(helpers, code, stored.media[i], stored.deployments[i]));
        return body && csvFile(rebuilt, body);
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
      // A media.csv row goes with its photo, dated by its own time. An observation on a photo goes with that photo; one on
      // none goes with its upload and, given dates, its own start.
      let kept = (i) => within(range, stored.days[i]) && !withdrawn(helpers, code, stored.media[i], stored.deployments[i]);
      if (rebuilt === 'observations.csv') {
        const table = await photosOf();
        if (!table || table.ambiguous) return null;
        kept = (i) => (stored.media[i] === '' ? within(range, stored.days[i]) : sees(view, table.photos, stored.media[i]));
      }
      const body = [stored.header];
      for (let i = 0; i < stored.lines.length; i += 1) if (seen(stored.deployments[i]) && kept(i)) body.push(stored.lines[i]);
      return csvFile(rebuilt, body.join(''));
    },
  };
}

/**
 * Whether the photo `id`, as packed, of readMedia's `photos` is offered to
 * this caller: public, in an upload they see, taken in their grant's dates,
 * and not withdrawn from them by a helper's Human tag.
 */
function sees({ uploads, range, helpers, code }, photos, id) {
  const photo = photos.get(id);
  return photo !== undefined && (!uploads || uploads.has(photo.deploymentID)) && within(range, photo.day)
    && !withdrawn(helpers, code, id, photo.deploymentID);
}

/**
 * Whether helpers' tags files withdraw a photo of `deploymentID` from `code`
 * (FORMAT.md, Lab tagging): a Human tag by anyone else in a file on that
 * upload, or anyone else's file on it that can't be read for what it tags.
 */
const withdrawn = ({ humans, unread }, code, id, deploymentID) => others(humans.get(deploymentID)?.get(id), code) || others(unread.get(deploymentID), code);
const others = (codes, code) => codes !== undefined && (codes.size > 1 || !codes.has(code));

/** Whether helpers' tags files withdraw any photo from `code`. */
const withdrawsAny = ({ humans, unread }, code) =>
  some(unread.values(), (codes) => others(codes, code)) || some(humans.values(), (photos) => some(photos.values(), (codes) => others(codes, code)));

/**
 * media.csv with the rows `hides` is true of marked not public, as the owner's own Human tag marks them, so the photos
 * still count in their upload but nobody is asked to tag them. Null for a file without `filePublic`.
 */
function withheld({ header, lines }, hides) {
  const at = csvRows(header)[0].indexOf('filePublic');
  if (at < 0) return null;
  return header + lines.map((line, i) => {
    if (!hides(i)) return line;
    const [row] = csvRows(line);
    row[at] = 'false';
    return csvLine(row);
  }).join('');
}

function some(values, test) {
  for (const value of values) if (test(value)) return true;
  return false;
}

/** Whether an upload has a photo offered to this caller. */
function offeredIn(view, photos, deploymentID) {
  for (const [id, photo] of photos) if (photo.deploymentID === deploymentID && sees(view, photos, id)) return true;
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
async function readLab(upstream, settingsBucket, persist, unread) {
  let missing;
  const [bytes, sites] = await Promise.all([
    persist(() => readObject(upstream, settingsBucket, 'lab.json', SETTINGS_MAX_BYTES)),
    persist(() => readSites(upstream, settingsBucket)).catch((err) => {
      missing = 'sites.csv';
      unread(err);
      return null;
    }),
  ]);
  try {
    const { labTagging, sitePositionDecimals, shareLinks = 'everyone' } = bytes === undefined ? {} : checkLab(bytes ?? Buffer.alloc(0));
    return { tagging: labTagging === true, decimals: sitePositionDecimals, sites, shareLinks, unread: missing };
  } catch {
    return OFF;
  }
}

/** Each exact site's area by locationID, null for a list over the cap, that doesn't parse, has no locationID or names a site twice. */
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
  if (id < 0) return null;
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
 * An upload an admin removed is in no one's rows. Null when either file is
 * unusable, undefined when there is no deployments.csv.
 */
async function readDeployments(upstream, bucket, name) {
  const [bytes, { events }] = await Promise.all([
    readObject(upstream, bucket, name, DEPLOYMENTS_MAX_BYTES),
    readRemovals(upstream, bucket),
  ]);
  const rows = bytes && deploymentRows(bytes);
  if (!rows) return rows;
  // Unreadable, it could be hiding any upload, so none is offered.
  if (!events) return null;
  const removed = removedOf(events);
  const ambiguous = new Set(rows.map((row) => row.deploymentID)).size !== rows.length;
  return { rows: rows.filter((row) => offered(row) && !removed.has(row.deploymentID)), ambiguous, size: bytes.length };
}

/**
 * A tags file as `{ header, rows, at }`, with `at` where its deploymentID and
 * mediaID are. Null for one over the cap, that does not parse or lacks either
 * column, undefined when there is none.
 */
async function readTags(upstream, bucket, key) {
  return (await getTags(upstream, bucket, key))?.file;
}

/** `{ file, etag }` of a tags file, `file` as readTags gives it and `etag` the version read; undefined when there is none. */
async function getTags(upstream, bucket, key) {
  const res = await upstream.send(upstream.url(bucket, key));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return undefined;
    throw new Error(`GET ${bucket}/${key} → ${res.status}`);
  }
  const etag = entityTag(res.headers.get('etag'));
  const bytes = await readCapped(res, TAGS_MAX_BYTES);
  return { file: bytes && parseTags(bytes), etag };
}

/** A tags file's bytes as readTags gives them, null for ones that don't parse or lack a column. */
function parseTags(bytes) {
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

/**
 * What an owner's helpers' tags files say of photos: `{ files, humans, unread }`.
 * `files` are by key in listing order, `{ entry, deploymentID, code, photos,
 * humans }`, with `entry` as listed, and `photos` the photos its rows on its
 * own upload are on and `humans` those of them it tags Human, both as packed.
 * `photos` is null for a file readHelper couldn't read. `humans` has, by
 * upload, the codes that tagged each photo Human, and `unread`, by upload, the
 * codes of files that couldn't be read. A file of `before`, an earlier read,
 * that was read and is listed with the same ETag isn't read again.
 */
async function readHelpers(upstream, bucket, before, log) {
  const known = (await before?.catch(() => null))?.files;
  const listed = (await upstream.listAll(bucket, TAGS_PREFIX)).filter((entry) => LAB_TAGS_KEY.test(entry.key));
  const read = await mapLimited(listed, 8, (entry) => {
    const old = known?.get(entry.key);
    return old?.photos && old.entry.etag === entry.etag ? { ...old, entry } : readHelper(upstream, bucket, entry, log);
  });
  const files = new Map(read.map((file) => [file.entry.key, file]));
  const humans = new Map();
  const unread = new Map();
  const add = (map, key, code) => map.set(key, (map.get(key) ?? new Set()).add(code));
  for (const file of files.values()) {
    if (!file.photos) add(unread, file.deploymentID, file.code);
    if (!file.humans.size) continue;
    if (!humans.has(file.deploymentID)) humans.set(file.deploymentID, new Map());
    for (const id of file.humans) add(humans.get(file.deploymentID), id, file.code);
  }
  return { files, humans, unread };
}

/**
 * One helper's tags file for readHelpers. One that storage refuses or no
 * longer has, or that is over the cap or doesn't parse, has `photos` null and
 * is read again next time.
 *
 * It is kept under the listing's ETag, not the read's: on MinIO with SSE-C a
 * listing carries an encrypted form of the ETag a GET gives. A write between
 * the listing and the read can then be kept under the older ETag until the
 * file changes again, and only the file's author writes it, who could as well
 * take their own Human tag away.
 */
async function readHelper(upstream, bucket, entry, log) {
  const [, deploymentID, code] = LAB_TAGS_KEY.exec(entry.key);
  const unread = { entry, deploymentID, code, photos: null, humans: new Set() };
  let got;
  try {
    got = await getTags(upstream, bucket, entry.key);
  } catch (err) {
    log(`${bucket}/${entry.key} could not be read`, err);
    return unread;
  }
  if (!got?.file) return unread;
  const { rows, at, header } = got.file;
  const type = header.indexOf('observationType');
  const photos = new Set();
  const humans = new Set();
  for (const cells of rows) {
    if (cells[at.deploymentID] !== deploymentID || !MEDIA_ID.test(cells[at.mediaID])) continue;
    const id = packed(cells[at.mediaID]);
    photos.add(id);
    if (cells[type] === 'human') humans.add(id);
  }
  return { entry, deploymentID, code, photos, humans };
}

/** `fn` of each item, at most `limit` at a time, in the items' order. */
async function mapLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// changedPhotos' refusal of a save whose If-Match names a version that isn't stored.
const CHANGED = 'that tags file changed since it was read';

/**
 * The photos a save of `deploymentID`'s tags file changes rows on, as packed:
 * each row added, changed or taken away, a row on no photo of that upload
 * counting as NO_PHOTO. A replace is compared with the version its If-Match
 * names, CHANGED when that isn't the one stored; a create, which upstream
 * refuses over an existing file, with no rows. Rows compare by column name,
 * so a reordered header changes nothing. A refusal when either file can't be
 * read as a tags file.
 */
async function changedPhotos(upstream, bucket, { key, body, ifMatch }, deploymentID) {
  const next = parseTags(Buffer.concat(body ?? []));
  if (!next) return 'a tags file is CSV with deploymentID and mediaID columns';
  let stored;
  if (ifMatch !== null) {
    const got = await getTags(upstream, bucket, key);
    if (!got?.etag || got.etag !== entityTag(ifMatch)) return CHANGED;
    if (!got.file) return 'the tags file stored there is unusable';
    stored = got.file;
  }
  const columns = [...new Set([...next.header, ...(stored?.header ?? [])])];
  const lineOf = ({ header }) => {
    const where = columns.map((c) => header.indexOf(c));
    return (cells) => JSON.stringify(where.map((i) => (i < 0 ? '' : cells[i])));
  };
  const photoOf = ({ at }, cells) => (cells[at.deploymentID] === deploymentID && MEDIA_ID.test(cells[at.mediaID]) ? packed(cells[at.mediaID]) : NO_PHOTO);
  const left = new Map();
  if (stored) {
    const line = lineOf(stored);
    for (const cells of stored.rows) {
      const was = line(cells);
      const had = left.get(was);
      if (had) had.n += 1;
      else left.set(was, { n: 1, id: photoOf(stored, cells) });
    }
  }
  const changed = new Set();
  const line = lineOf(next);
  for (const cells of next.rows) {
    const had = left.get(line(cells));
    if (had?.n) had.n -= 1;
    else changed.add(photoOf(next, cells));
  }
  for (const { n, id } of left.values()) if (n) changed.add(id);
  return changed;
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
 * media, size }`, with each line's deploymentID, day (dayOf) and photo at the
 * same place: the day of a photo's `timestamp` or an observation's
 * `eventStart`, the photo as packed, or '' for an observation on none.
 * media.csv keeps only the rows that authorize a photo (readMedia), or with
 * `whole` every row, without their days. Null for a file over the cap, one that
 * does not parse or lacks a column this depends on, or, but for `whole`, a
 * media.csv with a photo in two public rows; undefined when there is none.
 */
async function readRows(upstream, bucket, name, { whole = false } = {}) {
  const res = await upstream.send(upstream.url(bucket, name));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return undefined;
    throw new Error(`GET ${bucket}/${name} → ${res.status}`);
  }
  const isMedia = name === 'media.csv' && !whole;
  const needed = isMedia ? ['mediaID', 'deploymentID', 'filePath', 'filePublic'] : ['deploymentID', 'mediaID'];
  let header = null;
  let at = null;
  // What the lines held take, at a byte a character, as for the text the apps write.
  let size = 0;
  const lines = [];
  const deployments = [];
  const days = [];
  const media = [];
  const hidden = new Set();
  const one = interned();
  const parsed = await parseBody(res, (row) => {
    if (!at) {
      at = Object.fromEntries(needed.map((c) => [c, row.indexOf(c)]));
      if (Object.values(at).includes(-1) || new Set(row).size !== row.length) throw new Error(`not a ${name} header`);
      // Not needed: without it no row has a day, which matters only to a grant with dates.
      at.day = row.indexOf(isMedia ? 'timestamp' : 'eventStart');
      header = csvLine(row);
      return;
    }
    const mediaID = row[at.mediaID];
    if (isMedia) {
      if (!MEDIA_ID.test(mediaID)) return;
      if (!isPublic(row, at, mediaID)) {
        hidden.add(packed(mediaID));
        return;
      }
      media.push(packed(mediaID));
    } else {
      media.push(MEDIA_ID.test(mediaID) ? packed(mediaID) : mediaID === '' ? '' : NO_PHOTO);
    }
    const line = csvLine(row);
    size += line.length;
    lines.push(line);
    deployments.push(one(row[at.deploymentID] ?? ''));
    days.push(one(dayOf(row[at.day])));
  });
  if (!parsed || !header || (isMedia && new Set(media).size !== media.length)) return null;
  if (hidden.size) {
    const keep = (_, i) => !hidden.has(media[i]);
    return { header, lines: lines.filter(keep), deployments: deployments.filter(keep), days: days.filter(keep), media: media.filter(keep), size };
  }
  return { header, lines, deployments, days, media, size };
}

// A row's mediaID that names no photo: unlike '', not a row on no photo at all, and on none anyone sees.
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
 * ambiguous }`, with `day` dayOf its `timestamp`, and `ambiguous` whether any
 * photo has two public rows. Null, a refusal of every
 * photo in that bucket, stands for a file over the cap or one that does not
 * parse. Only a public row stored under its own `Media/<mediaID>/` counts,
 * never a copy from a share, and not when any other row of that photo doesn't.
 */
async function readMedia(upstream, bucket) {
  const res = await upstream.send(upstream.url(bucket, 'media.csv'));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return { photos: new Map() };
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
    const mediaID = row[at.mediaID];
    if (!MEDIA_ID.test(mediaID)) return;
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
  return { photos, ambiguous };
}
