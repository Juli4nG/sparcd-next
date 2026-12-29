#!/usr/bin/env node
// Puts right the stored times of videos whose camera writes UTC (FORMAT.md,
// Times); new uploads already get the right one. Run with the gate's environment:
//   node --env-file=/etc/sparcd-next/gate.env video-times.mjs <command>
// Only times change. Each correction is recorded in the backups bucket before
// it is made, and `undo` puts the old times back from that record.

import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { openStorage } from './cli.mjs';
import { csvRows, toCsv } from './csv.mjs';
import { personKey } from './people.mjs';
import { BACKUPS_BUCKET, ownBucket } from './rules.mjs';
import { patient } from './settings.mjs';
import { discardBody } from './upstream.mjs';

const USAGE = `usage: node video-times.mjs <command>
  plan                       whose videos have the wrong time, how many, and by how much
  apply <code> <videos>      correct a person's; <videos> is the number "plan" gave
  list                       the corrections made
  undo <code> <time>         put back the times one of them changed
Pause the person first (cli.mjs) for apply and undo, and resume them after.`;

const RECORDS = 'corrections/';
const RECORD_KEY = /^corrections\/([a-z][a-z0-9]{1,19})\/(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)\.json$/;
const recordKey = (who, at) => `${RECORDS}${who}/${at}.json`;
/** Time for a save already on its way when its owner was paused. */
const SETTLE_MS = 60_000;
const FILES = ['deployments.csv', 'media.csv', 'observations.csv', 'datapackage.json'];

const wallMs = (wall) => Date.parse(`${wall}Z`);

/**
 * The time a stored video should have, or null when the one it has stands: the same rule as `videoTime` in
 * packages/bucket/src/times.ts. The offset stays, as the lab's zone doesn't change its clocks.
 */
export function rightTime(fileName, timestamp) {
  const name = /_(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)_\d{4}\.[^.]+$/.exec(fileName);
  if (!name) return null;
  const [, y, mo, d, h, mi, s] = name;
  const clock = `20${y}-${mo}-${d}T${h}:${mi}:${s}`;
  const apart = Math.abs(wallMs(timestamp.slice(0, 19)) - wallMs(clock)) / 1000;
  const quarters = Math.round(apart / 900);
  return quarters > 0 && apart <= 14 * 3600 + 2 && Math.abs(apart - quarters * 900) <= 2 ? clock + timestamp.slice(19) : null;
}

/** A table as `{ rows, at }`, `at` giving a column's place. One the apps didn't write as FORMAT.md says is left alone. */
function open(name, text) {
  const [header, ...rows] = csvRows(text, { strict: true });
  if (toCsv([header, ...rows]) !== text) throw new Error(`${name} isn't written the way the apps write it`);
  const at = (column) => {
    const i = header.indexOf(column);
    if (i < 0) throw new Error(`${name} has no ${column}`);
    return i;
  };
  return { header, rows, at };
}

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Rows in the order of FORMAT.md, `time` being the column they go by between the upload and the ids. */
function sorted({ header, rows, at }, time, ids) {
  const [upload, when] = [at('deploymentID'), at(time)];
  const after = ids.map(at);
  const keyed = rows.map((row) => ({ row, ms: Date.parse(row[when]) }));
  keyed.sort((a, b) => byText(a.row[upload], b.row[upload]) || a.ms - b.ms
    || after.reduce((found, i) => found || byText(a.row[i], b.row[i]), 0));
  return toCsv([header, ...keyed.map((k) => k.row)]);
}

/** Earliest and latest, compared as instants. */
const rangeOf = (times) => times.reduce(([first, last], t) => [
  Date.parse(t) < Date.parse(first) ? t : first, Date.parse(t) > Date.parse(last) ? t : last,
], [times[0], times[0]]);

/** Whether a first (`end` 0) or last (1) time leaves out one of the photos between `range`. */
const leavesOut = (time, end, range) => (end ? Date.parse(range[1]) > Date.parse(time) : Date.parse(range[0]) < Date.parse(time));

/** Which of their uploads' first and last times move with these videos: those that are the photos' own, and those a video would now fall outside. */
function datesOf(files, videos) {
  const media = open('media.csv', files['media.csv']);
  const deployments = open('deployments.csv', files['deployments.csv']);
  const [id, upload, time] = ['mediaID', 'deploymentID', 'timestamp'].map(media.at);
  const times = Map.groupBy(media.rows, (row) => row[upload]);
  const [name, ...ends] = ['deploymentID', 'deploymentStart', 'deploymentEnd'].map(deployments.at);
  const dates = [];
  for (const row of deployments.rows) {
    const theirs = times.get(row[name]) ?? [];
    if (!theirs.some((m) => videos.has(m[id]))) continue;
    const before = rangeOf(theirs.map((m) => m[time]));
    const after = rangeOf(theirs.map((m) => videos.get(m[id])?.to ?? m[time]));
    ends.forEach((i, end) => {
      const own = Date.parse(row[i]) === Date.parse(before[end]) && before[end] !== after[end];
      if (own || leavesOut(row[i], end, after)) {
        dates.push({ deploymentID: row[name], end: ['deploymentStart', 'deploymentEnd'][end], from: row[i], to: after[end] });
      }
    });
  }
  return dates;
}

/**
 * A person's files with the videos (mediaID → `{ from, to }`) at their other
 * time, their tags with them, and the uploads' dates in `dates`. What has its
 * new time already, as after a run that stopped half way, keeps it. Throws,
 * with nothing written, where a time is neither.
 */
export function moved(files, videos, dates, created) {
  const tables = Object.fromEntries(FILES.slice(0, 3).map((name) => [name, open(name, files[name])]));
  const turn = (name, columns) => {
    const { rows, at } = tables[name];
    const id = at('mediaID');
    const found = rows.filter((row) => videos.has(row[id]));
    for (const row of found) {
      const { from, to } = videos.get(row[id]);
      for (const i of columns.map(at)) {
        if (row[i] !== from && row[i] !== to) throw new Error(`a video in ${name} has a time of its own`);
        row[i] = to;
      }
    }
    return found;
  };
  const found = turn('media.csv', ['timestamp']);
  if (found.length !== videos.size) throw new Error(`${videos.size - found.length} of the videos are not in media.csv`);
  const tags = turn('observations.csv', ['eventStart', 'eventEnd']).length;

  const { rows, at, header } = tables['deployments.csv'];
  const uploads = new Set(found.map((row) => row[tables['media.csv'].at('deploymentID')]));
  for (const row of rows.filter((r) => uploads.has(r[at('deploymentID')]))) {
    if (/(^|\|)\s*uploading:/.test(row[at('deploymentTags')])) throw new Error('one of the uploads is still uploading');
    for (const { deploymentID, end, from, to } of dates) {
      if (row[at('deploymentID')] === deploymentID && row[at(end)] === from) row[at(end)] = to;
    }
    // Photos may have been added since the correction being undone.
    const media = tables['media.csv'];
    const range = rangeOf(media.rows.filter((m) => m[media.at('deploymentID')] === row[at('deploymentID')]).map((m) => m[media.at('timestamp')]));
    ['deploymentStart', 'deploymentEnd'].map(at).forEach((i, end) => { if (leavesOut(row[i], end, range)) row[i] = range[end]; });
  }

  const about = JSON.parse(files['datapackage.json']);
  about.created = created;
  about.temporal = {
    start: rangeOf(rows.map((r) => r[at('deploymentStart')]))[0].slice(0, 10),
    end: rangeOf(rows.map((r) => r[at('deploymentEnd')]))[1].slice(0, 10),
  };
  return {
    uploads: uploads.size,
    tags,
    files: {
      'deployments.csv': toCsv([header, ...rows]),
      'media.csv': sorted(tables['media.csv'], 'timestamp', ['mediaID']),
      'observations.csv': sorted(tables['observations.csv'], 'eventStart', ['mediaID', 'observationID']),
      'datapackage.json': `${JSON.stringify(about, null, 2)}\n`,
    },
  };
}

/** Videos whose stored time is their camera's written as UTC, by mediaID. Estimated times are not the camera's. */
function wrongOnes(text) {
  const { rows, at } = open('media.csv', text);
  const [id, name, type, time, comment] = ['mediaID', 'fileName', 'fileMediatype', 'timestamp', 'mediaComments'].map(at);
  const videos = new Map();
  for (const row of rows) {
    const to = row[type].startsWith('video/') && !row[comment] && rightTime(row[name], row[time]);
    if (to) videos.set(row[id], { from: row[time], to });
  }
  return videos;
}

const hoursOf = ({ from, to }) => Math.round((Date.parse(from) - Date.parse(to)) / 900_000) / 4;

const swapped = ({ from, to, ...rest }) => ({ ...rest, from: to, to: from });
const byMedia = (videos) => new Map(videos.map(({ mediaID, from, to }) => [mediaID, { from, to }]));

export function makeVideoTimes({ upstream, settingsBucket, registry, guarded, now = Date.now, wait = delay }) {
  const bucketOf = (who) => guarded(ownBucket(who));

  async function read(bucket, key) {
    const res = await patient(() => upstream.send(upstream.url(bucket, key)));
    if (!res.ok) {
      await discardBody(res);
      if (res.status === 404) return null;
      throw new Error(`GET ${bucket}/${key} → ${res.status}`);
    }
    return { text: await res.text(), etag: res.headers.get('etag'), contentType: res.headers.get('content-type') };
  }

  /** The person's files once no page of theirs can save over them. */
  async function settled(who, say) {
    const { value } = await upstream.getJson(settingsBucket, personKey(who));
    if (value?.status !== 'paused') throw new Error(`pause ${who} first, so a page they have open can't save over this`);
    const left = SETTLE_MS - (now() - Date.parse(value.updatedAt));
    if (left > 0) {
      say('waiting a minute for any save already on its way');
      await wait(Math.min(left, SETTLE_MS));
    }
    const bucket = bucketOf(who);
    const stored = {};
    for (const key of FILES) {
      stored[key] = await read(bucket, key);
      if (!stored[key]) throw new Error(`${who} has no ${key}`);
    }
    // Copies of these times that this doesn't reach.
    for (const [folder, what] of [['tags/', "others' tags"], ['shared/', 'share links']]) {
      if ((await upstream.listAll(bucket, folder)).length) say(`${who} has ${what}, which keep the times they have`);
    }
    return { stored, texts: Object.fromEntries(FILES.map((key) => [key, stored[key].text])) };
  }

  /** Writes what changed, and reads every file back. */
  async function save(who, stored, files) {
    const bucket = bucketOf(who);
    for (const key of FILES) {
      if (files[key] === stored[key].text) continue;
      const { etag: ifMatch, contentType } = stored[key];
      if (!await upstream.put(bucket, key, files[key], { ifMatch, contentType })) throw new Error(`${key} changed meanwhile; undo this and start again`);
    }
    for (const key of FILES) if ((await read(bucket, key))?.text !== files[key]) throw new Error(`${key} does not read back as it was saved`);
  }

  const clock = () => `${new Date(now()).toISOString().slice(0, 19)}Z`;

  return {
    async plan(say) {
      for (const { code } of await registry.list()) {
        const media = await read(bucketOf(code), 'media.csv');
        const videos = media ? wrongOnes(media.text) : new Map();
        if (videos.size) say(`${code}\t${videos.size} videos\t${[...new Set([...videos.values()].map(hoursOf))].join(', ')} hours late`);
      }
    },

    async apply(who, count, say) {
      const { stored, texts } = await settled(who, say);
      const videos = wrongOnes(texts['media.csv']);
      if (!videos.size || videos.size !== count) throw new Error(`${who} has ${videos.size} videos to correct, not ${count}; run "plan" again`);
      const dates = datesOf(texts, videos);
      const result = moved(texts, videos, dates, clock());
      const at = clock().replaceAll(':', '-');
      const record = {
        who, at, why: 'The camera wrote UTC in its videos; its own clock is in the file name.',
        videos: [...videos].map(([mediaID, move]) => ({ mediaID, ...move })), dates,
      };
      if (!await upstream.put(BACKUPS_BUCKET, recordKey(who, at), JSON.stringify(record), { ifNoneMatch: '*' })) throw new Error('a correction was recorded this very second; try again');
      say(`recorded as ${at}; "undo ${who} ${at}" puts the old times back`);
      await save(who, stored, result.files);
      say(`corrected ${videos.size} videos in ${result.uploads} uploads, with ${result.tags} tags`);
    },

    async list(say) {
      for (const { key } of await upstream.listAll(BACKUPS_BUCKET, RECORDS)) {
        const [, who, at] = RECORD_KEY.exec(key) ?? [];
        if (!who) continue;
        const { value } = await upstream.getJson(BACKUPS_BUCKET, key);
        say(`${who}\t${at}\t${value.videos.length} videos${value.undone ? `\tundone ${value.undone}` : ''}`);
      }
    },

    /** Works after an `apply` that stopped half way too. */
    async undo(who, at, say) {
      const key = recordKey(who, at);
      const { status, value: record, etag } = await upstream.getJson(BACKUPS_BUCKET, key);
      if (status === 404) throw new Error(`there is no correction of ${who} from ${at}; "list" shows them`);
      if (record.undone) throw new Error('that correction is undone already');
      const { stored, texts } = await settled(who, say);
      const result = moved(texts, byMedia(record.videos.map(swapped)), record.dates.map(swapped), clock());
      await save(who, stored, result.files);
      await upstream.put(BACKUPS_BUCKET, key, JSON.stringify({ ...record, undone: clock() }), { ifMatch: etag });
      say(`put back ${record.videos.length} videos in ${result.uploads} uploads, with ${result.tags} tags`);
    },
  };
}

async function main(argv) {
  const [command, who, what] = parseArgs({ args: argv, allowPositionals: true }).positionals;
  const say = (line) => process.stderr.write(`${line}\n`);
  const times = () => makeVideoTimes(openStorage());
  if (command === 'plan') await times().plan(say);
  else if (command === 'apply' && who && /^\d+$/.test(what)) await times().apply(who, Number(what), say);
  else if (command === 'list') await times().list(say);
  else if (command === 'undo' && who && what) await times().undo(who, what, say);
  else {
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
