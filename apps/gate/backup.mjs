#!/usr/bin/env node
// Hourly copies of everything but the photos: each person's tables, tags and
// settings, and the lab's settings. Run with the gate's environment:
//   node --env-file=/etc/sparcd-next/gate.env backup.mjs <command>
// Copies live in their own bucket, which no login can reach. This file deletes
// only there, and only copies older than `keptCopies` keeps.

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import { checkBackups, copyOf, describeSet, newestCopies, openBackup, sealBackup } from './backup-file.mjs';
import { openStorage } from './cli.mjs';
import { csvParser } from './csv.mjs';
import { personKey } from './people.mjs';
import { BACKUPS_BUCKET, PERSON_CODE, RESERVED_CODES, ownBucket } from './rules.mjs';
import { patient } from './settings.mjs';
import { discardBody, loadDataKey } from './upstream.mjs';

const USAGE = `usage: node backup.mjs <command>
  run                        copy what changed since the last run
  check                      how the backups stand; fails when the last run is old or found a problem
  list <code>                the times a person, or "settings", can go back to
  restore <code> <time>      put back a person's tables and tags, or the lab's settings, as they were
  export                     the newest copy of everything, encrypted, to stdout
check, list and restore take --from <file> to read an exported file instead.`;

const SETTINGS = 'settings';
const STATUS = 'status.json';
const LOCK = 'running.json';
/** Longer than the service lets a run take, so a lock this old was left by one that died. */
const LOCK_MS = 3600_000;
/** Time for a save already on its way when its owner was paused. */
const SETTLE_MS = 60_000;
const FILES = 'files/';
const SETS = 'sets/';
const SET_KEY = /^sets\/([a-z][a-z0-9]{1,19})\/(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)\.json$/;
const PHOTOS = 'Media/';
const DAY_MS = 86400_000;

/** The order the apps write them in (FORMAT.md, Writing safely): each points only at rows in the ones before it. */
const TABLES = ['deployments.csv', 'media.csv', 'observations.csv', 'datapackage.json'];
const inWriteOrder = (keys) => {
  const rank = (key) => TABLES.indexOf(key) + 1 || TABLES.length + 1;
  return [...keys].sort((a, b) => rank(a) - rank(b));
};

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fileKey = (sha256) => `${FILES}${sha256}.gz`;
const setKey = ({ who, at }) => `${SETS}${who}/${at}.json`;
const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 19).replaceAll(':', '-')}Z`;
const stampMs = (at) => Date.parse(at.replace(/T(\d\d)-(\d\d)-/, 'T$1:$2:'));
const pairs = (files, field) => JSON.stringify(Object.keys(files).sort().map((key) => [key, files[key][field]]));
const same = (a, b, field) => pairs(a, field) === pairs(b, field);

/**
 * Of one person's copies (`{ at, ok }`), the times to keep: all for 30 days,
 * then the last of each day for a year, and the newest older than that, which
 * is how things stood when the year began. Where the last of them has a
 * problem, the last without one stays too.
 */
export function keptCopies(copies, now) {
  const recent = [];
  const last = new Map();
  for (const { at, ok } of [...copies].sort((a, b) => (a.at < b.at ? -1 : 1))) {
    const age = now - stampMs(at);
    if (age <= 30 * DAY_MS) recent.push(at);
    const day = age <= 365 * DAY_MS ? at.slice(0, 10) : 'before';
    last.set(day, at);
    if (ok) last.set(`${day} ok`, at);
  }
  return new Set([...recent, ...last.values()]);
}

/** How many rows each table holds, and what keeps them from being one package. `had` is whether there were tables before. */
async function checkTables(files, had, read) {
  const missing = TABLES.filter((name) => !files[name]);
  if (missing.length === TABLES.length) return { had, rows: null, problems: had ? ['every table is gone'] : [] };
  const problems = missing.map((name) => `${name} is missing`);
  const rows = {};
  const idsIn = async (name, columns) => {
    const ids = columns.map(() => new Set());
    if (!files[name]) return ids;
    rows[name] = 0;
    let at = null;
    const parser = csvParser((row) => {
      if (at) {
        rows[name] += 1;
        at.forEach((i, n) => { if (row[i]) ids[n].add(row[i]); });
      } else at = columns.map((column) => row.indexOf(column));
    });
    try {
      const bytes = await read(files[name].sha256);
      const decoder = new TextDecoder();
      for (let i = 0; i < bytes.length; i += 1 << 20) parser.push(decoder.decode(bytes.subarray(i, i + (1 << 20)), { stream: true }));
      parser.end();
    } catch (err) {
      problems.push(`${name} can't be read: ${err.message}`);
    }
    return ids;
  };
  const [uploads] = await idsIn('deployments.csv', ['deploymentID']);
  const [photos, photoUploads] = await idsIn('media.csv', ['mediaID', 'deploymentID']);
  const [tagged, tagUploads] = await idsIn('observations.csv', ['mediaID', 'deploymentID']);
  for (const [from, to, what] of [
    [photoUploads, uploads, 'uploads in media.csv are not in deployments.csv'],
    [tagged, photos, 'photos in observations.csv are not in media.csv'],
    [tagUploads, uploads, 'uploads in observations.csv are not in deployments.csv'],
  ]) {
    const lost = [...from].filter((id) => !to.has(id)).length;
    if (lost) problems.push(`${lost} ${what}`);
  }
  return { had: true, rows, problems };
}

export function makeBackups({ upstream, settingsBucket, registry, settingsFiles, guarded, now = Date.now, wait = delay }) {
  const bucketOf = (who) => guarded(who === SETTINGS ? settingsBucket : ownBucket(who));

  async function get(bucket, key) {
    const res = await patient(() => upstream.send(upstream.url(bucket, key)));
    if (!res.ok) {
      await discardBody(res);
      throw new Error(`GET ${bucket}/${key} → ${res.status}`);
    }
    return { bytes: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') };
  }
  const save = async (key, body, contentType) => {
    if (!await upstream.put(BACKUPS_BUCKET, key, body, { contentType })) throw new Error(`storage refused ${key}`);
  };
  const saveJson = (key, value) => save(key, JSON.stringify(value));
  async function remove(key) {
    const res = await patient(() => upstream.send(upstream.url(BACKUPS_BUCKET, key), { method: 'DELETE' }));
    await discardBody(res);
    if (!res.ok) throw new Error(`DELETE ${key} → ${res.status}`);
  }

  /** One run or restore at a time: two at once could clear a file the other is about to name. */
  async function alone(work) {
    await upstream.createBucket(guarded(BACKUPS_BUCKET));
    const lock = await upstream.getJson(BACKUPS_BUCKET, LOCK);
    const there = lock.status !== 404;
    const free = !there || now() - Date.parse(lock.value.at) > LOCK_MS;
    if (!free || !await upstream.put(BACKUPS_BUCKET, LOCK, JSON.stringify({ at: new Date(now()).toISOString() }),
      there ? { ifMatch: lock.etag } : { ifNoneMatch: '*' })) {
      throw new Error('another backup or restore is running; try again when it has ended');
    }
    try {
      return await work();
    } finally {
      await remove(LOCK);
    }
  }

  /** The copies in the backups bucket. */
  const stored = {
    async status() {
      const got = await upstream.getJson(BACKUPS_BUCKET, STATUS);
      return got.status === 404 ? null : got.value;
    },
    async copies() {
      return (await upstream.listAll(BACKUPS_BUCKET, SETS))
        .map(({ key }) => SET_KEY.exec(key)).filter(Boolean).map(([, who, at]) => ({ who, at }));
    },
    async set(copy) {
      const got = await upstream.getJson(BACKUPS_BUCKET, setKey(copy));
      if (got.status === 404) throw new Error(`${setKey(copy)} is gone`);
      return got.value;
    },
    file: async (sha256) => (await get(BACKUPS_BUCKET, fileKey(sha256))).bytes,
  };
  const storedHashes = async () => new Map((await upstream.listAll(BACKUPS_BUCKET, FILES))
    .map((file) => [file.key.slice(FILES.length, -'.gz'.length), file]));

  /** Every file but the photos, with its tag. */
  async function listed(bucket) {
    const found = [];
    const folders = [];
    let token;
    do {
      const page = await upstream.listPage(bucket, { delimiter: '/', token }).catch(async (err) => {
        if (err.cause instanceof Response) await discardBody(err.cause);
        throw err;
      });
      found.push(...page.keys);
      folders.push(...page.commonPrefixes);
      token = page.nextToken;
    } while (token);
    for (const folder of folders) if (folder !== PHOTOS) found.push(...await upstream.listAll(bucket, folder));
    return Object.fromEntries(found.map(({ key, etag }) => [key, { etag }]));
  }

  /**
   * Copies what changed, and says what the bucket holds. Files are read in the
   * reverse of the order they are written, so a table never points at rows
   * added to the next one after it was read; a save in the meantime has the
   * changed ones read again.
   */
  async function capture(bucket, last, have) {
    let known = last;
    let before = await listed(bucket);
    for (let attempt = 1; ; attempt += 1) {
      const files = {};
      for (const key of inWriteOrder(Object.keys(before)).reverse()) {
        const { etag } = before[key];
        if (known[key]?.etag === etag && have.has(known[key].sha256)) {
          files[key] = known[key];
          continue;
        }
        const { bytes, contentType } = await get(bucket, key);
        const sha256 = sha256Of(bytes);
        if (!have.has(sha256)) {
          await save(fileKey(sha256), gzipSync(bytes), 'application/gzip');
          have.set(sha256, {});
        }
        files[key] = { etag, sha256, contentType };
      }
      const after = await listed(bucket);
      if (same(before, after, 'etag')) return files;
      // A file saved in between may hold bytes its tag doesn't name, so it's read again: now, or on the next run.
      const settled = Object.entries(files).filter(([key, { etag }]) => after[key]?.etag === etag);
      if (attempt === 3) {
        for (const key of Object.keys(files)) if (after[key]?.etag !== files[key].etag) files[key].etag = null;
        return files;
      }
      known = Object.fromEntries(settled);
      before = after;
    }
  }

  /** Saves a copy of one bucket if anything in it changed, and returns its newest as `{ at, set }`. */
  async function backUp(who, newest, have) {
    const last = newest && await stored.set(newest);
    const files = await capture(bucketOf(who), last?.files ?? {}, have);
    if (last && same(files, last.files, 'sha256')) {
      // Rewritten with the same bytes: the new tags keep the next run from reading it again.
      if (!same(files, last.files, 'etag')) await saveJson(setKey(newest), { ...last, files });
      return { at: newest.at, set: { ...last, files } };
    }
    const checked = await checkTables(files, last?.had ?? false, (sha256) => copyOf(stored, sha256));
    if (who === SETTINGS && !files['lab.json']) checked.problems.push('lab.json is missing');
    const at = stamp(Math.max(now(), newest ? stampMs(newest.at) + 1000 : 0));
    const set = { files, ...checked };
    await saveJson(setKey({ who, at }), set);
    return { at, set };
  }

  const newestOf = async (who) => newestCopies(await stored.copies()).find((copy) => copy.who === who);

  /**
   * Deletes copies past their time, then the files no copy names any more but
   * any younger than a day.
   */
  async function prune() {
    const files = await storedHashes();
    const copies = await stored.copies();
    if (copies.length === 0) return;
    let next = 0;
    const lane = async () => {
      while (next < copies.length) {
        const copy = copies[next++];
        const set = await stored.set(copy);
        copy.ok = set.problems.length === 0;
        copy.names = Object.values(set.files).map((file) => file.sha256);
      }
    };
    await Promise.all(Array.from({ length: 8 }, lane));
    const drop = [];
    const named = new Set();
    for (const theirs of Map.groupBy(copies, (copy) => copy.who).values()) {
      const kept = keptCopies(theirs, now());
      for (const copy of theirs) {
        if (kept.has(copy.at)) for (const sha256 of copy.names) named.add(sha256);
        else drop.push(copy);
      }
    }
    const unnamed = [...files].filter(([sha256, { lastModified }]) =>
      !named.has(sha256) && now() - Date.parse(lastModified) > DAY_MS);
    for (const key of [...drop.map(setKey), ...unnamed.map(([sha256]) => fileKey(sha256))]) await remove(key);
  }

  return {
    stored,

    /** True when every bucket was copied and nothing looks wrong. */
    run: (say) => alone(async () => {
      const before = await stored.status();
      const have = await storedHashes();
      const newest = new Map(newestCopies(await stored.copies()).map((copy) => [copy.who, copy]));
      const problems = [];
      const everyone = new Set([SETTINGS, ...(await registry.list()).map((p) => p.code)]);
      for (const who of everyone) {
        try {
          const copy = await backUp(who, newest.get(who), have);
          if (copy.at !== newest.get(who)?.at) say(`${who}\t${copy.at}\t${describeSet(copy.set)}`);
          for (const problem of copy.set.problems) problems.push(`${who}: ${problem}`);
        } catch (err) {
          problems.push(`${who}: not copied: ${err.message}`);
        }
      }
      for (const who of newest.keys()) {
        if (!everyone.has(who) && !await upstream.bucketExists(bucketOf(who))) problems.push(`${who}: their login and their bucket are both gone`);
      }
      const at = new Date(now()).toISOString();
      const today = at.slice(0, 10);
      let pruned = before?.pruned;
      if (pruned !== today) {
        try {
          await prune();
          pruned = today;
        } catch (err) {
          problems.push(`old copies were not cleared: ${err.message}`);
        }
      }
      await saveJson(STATUS, { at, problems, pruned });
      for (const problem of problems) say(`PROBLEM: ${problem}`);
      return problems.length === 0;
    }),

    /**
     * Puts a person's files, or the lab's settings, back as they were at `at`.
     * What is there now is copied first, files added since stay, and photos are
     * not touched. A person missing from the list comes back with the newest
     * record a copy holds.
     */
    restore: (who, at, source, say) => alone(async () => {
      if (who !== SETTINGS && (!PERSON_CODE.test(who) || RESERVED_CODES.has(who))) throw new Error(`${who} is not a person code`);
      const copies = await source.copies();
      const wanted = copies.find((copy) => copy.who === who && copy.at === at);
      if (!wanted) throw new Error(`there is no copy of ${who} from ${at}; "list ${who}" shows the times`);
      const { files } = await source.set(wanted);

      const record = who === SETTINGS ? null : await upstream.getJson(settingsBucket, personKey(who));
      if (record && record.status !== 404 && record.value.status !== 'paused') {
        throw new Error(`pause ${who} first, so a page they have open can't save over this`);
      }
      const settling = record?.value ? SETTLE_MS - (now() - Date.parse(record.value.updatedAt)) : 0;
      if (settling > 0) {
        say('waiting a minute for any save already on its way');
        await wait(Math.min(settling, SETTLE_MS));
      }
      const bucket = bucketOf(who);
      for (const name of new Set([settingsBucket, bucket])) await upstream.createBucket(guarded(name));
      const have = await storedHashes();
      const current = await backUp(who, await newestOf(who), have);
      say(`what was there is saved as ${current.at}`);
      // Every file both ways is read once before the first is replaced.
      for (const { sha256 } of Object.values(files)) await copyOf(source, sha256);
      for (const { sha256 } of Object.values(current.set.files)) await copyOf(stored, sha256);

      if (who === SETTINGS) {
        const given = new Map();
        for (const [name, key] of [['lab.json', 'lab.json'], ['sites.csv', files['access/sites.csv'] ? 'access/sites.csv' : 'sites.csv'], ['species.json', 'species.json']]) {
          if (files[key]) given.set(name, await copyOf(source, files[key].sha256));
        }
        // Through the settings writer, so the site list people read is rounded again from the exact one.
        await settingsFiles.put(given);
        say(`put back ${[...given.keys()].join(', ')}; people are put back one at a time, by their code`);
        return;
      }

      const changed = inWriteOrder(Object.keys(files)).filter((key) => current.set.files[key]?.sha256 !== files[key].sha256);
      for (const key of changed) {
        const { sha256, contentType } = files[key];
        if (!await upstream.put(bucket, key, await copyOf(source, sha256), { contentType })) throw new Error(`storage refused ${key}`);
      }
      const after = await capture(bucket, {}, have);
      const wrong = Object.keys(files).filter((key) => after[key]?.sha256 !== files[key].sha256);
      if (wrong.length) throw new Error(`${wrong.length} files do not read back as they were saved; run it again`);
      const extra = Object.keys(after).length - Object.keys(files).length;
      say(`put back ${changed.length} of ${Object.keys(files).length} files${extra ? `; ${extra} added since are still there` : ''}`);

      if (record.status !== 404) return;
      const key = personKey(who);
      for (const copy of copies.filter((c) => c.who === SETTINGS).sort((a, b) => (a.at < b.at ? 1 : -1))) {
        const file = (await source.set(copy)).files[key];
        if (!file) continue;
        if (!await upstream.put(settingsBucket, key, await copyOf(source, file.sha256), { ifNoneMatch: '*' })) {
          throw new Error(`${who}'s files are back, but someone added ${who} to the list meanwhile`);
        }
        say(`put ${who} back on the list, with their password and access as of ${copy.at}`);
        return;
      }
      say(`no copy holds ${who}'s login; "cli.mjs add ${who} --adopt-bucket" makes a new one`);
    }),

    /** Everyone's newest copy, and where that one has a problem, the newest without one too. */
    async* exported(dataKey) {
      const sets = [];
      const copies = (await stored.copies()).sort((a, b) => (a.at < b.at ? 1 : -1));
      for (const theirs of Map.groupBy(copies, (copy) => copy.who).values()) {
        for (const copy of theirs) {
          const set = await stored.set(copy);
          const sound = set.problems.length === 0;
          if (copy === theirs[0] || sound) sets.push({ ...copy, set });
          if (sound) break;
        }
      }
      yield* sealBackup(dataKey, { status: await stored.status(), sets }, stored.file);
    },
  };
}

async function main(argv) {
  const { positionals: [command, who, at], values: { from } } = parseArgs({
    args: argv, allowPositionals: true, options: { from: { type: 'string' } },
  });
  const say = (line) => process.stderr.write(`${line}\n`);
  const fileKeyBytes = () => {
    const dataKey = loadDataKey(process.env.DATA_KEY);
    if (!dataKey) throw new Error('DATA_KEY is "none": there is no key for a backup file');
    return dataKey;
  };
  const file = from && openBackup(fileKeyBytes(), await readFile(from));
  const backups = () => makeBackups(openStorage());

  if (command === 'run') process.exitCode = await backups().run(say) ? 0 : 1;
  else if (command === 'check') process.exitCode = await checkBackups(file ?? backups().stored, say) ? 0 : 1;
  else if (command === 'list' && who) {
    const source = file ?? backups().stored;
    const theirs = (await source.copies()).filter((copy) => copy.who === who);
    for (const copy of theirs) process.stdout.write(`${copy.at}\t${describeSet(await source.set(copy))}\n`);
    if (theirs.length === 0) say(`there are no copies of ${who}`);
  } else if (command === 'restore' && who && at) {
    const admin = backups();
    await admin.restore(who, at, file ?? admin.stored, say);
  } else if (command === 'export') {
    for await (const part of backups().exported(fileKeyBytes())) if (!process.stdout.write(part)) await once(process.stdout, 'drain');
  } else {
    say(USAGE);
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`error: ${err.message}\n`);
    process.exitCode = 1;
  });
}
