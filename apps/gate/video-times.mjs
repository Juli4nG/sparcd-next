#!/usr/bin/env node
// Puts right the stored times of videos whose camera writes UTC (FORMAT.md,
// Times); new uploads already get the right one. Run with the gate's environment:
//   node --env-file=/etc/sparcd-next/gate.env video-times.mjs <command>
// Only times change. Each correction is recorded in the backups bucket, video
// by video, and `undo` puts the old times back from that record.

import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { openStorage } from './cli.mjs';
import { csvRows, toCsv } from './csv.mjs';
import { BACKUPS_BUCKET, ownBucket } from './rules.mjs';
import { patient } from './settings.mjs';
import { discardBody } from './upstream.mjs';

const USAGE = `usage: node video-times.mjs <command>
  plan                       whose videos have the wrong time, how many, and by how much
  apply <code> <videos>      correct a person's; <videos> is the number "plan" gave
  list                       the corrections made
  undo <code> <time>         put back the times one of them changed`;

const RECORDS = 'corrections/';
const RECORD_KEY = /^corrections\/([a-z][a-z0-9]{1,19})\/(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)\.json$/;
const recordKey = (who, at) => `${RECORDS}${who}/${at}.json`;
/** Time for a save already on its way to land, before the last look. */
const SETTLE_MS = 60_000;
/** Written in this order, media.csv last: until it is written the videos still show as wrong, so a run that stopped half way can be repeated. */
const FILES = ['deployments.csv', 'observations.csv', 'datapackage.json', 'media.csv'];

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

/**
 * A person's files with the videos in `moves` (mediaID → `{ from, to }`) at
 * their other time: the video's own, its tags', and its upload's first and
 * last. Throws, with nothing written, where anything isn't as expected.
 */
export function moved(files, moves, created) {
  const media = open('media.csv', files['media.csv']);
  const deployments = open('deployments.csv', files['deployments.csv']);
  const observations = open('observations.csv', files['observations.csv']);
  const [id, upload, time] = ['mediaID', 'deploymentID', 'timestamp'].map(media.at);

  const uploads = new Set(media.rows.filter((row) => moves.has(row[id])).map((row) => row[upload]));
  const timesOf = () => {
    const times = new Map([...uploads].map((u) => [u, []]));
    for (const row of media.rows) times.get(row[upload])?.push(row[time]);
    return new Map([...times].map(([u, all]) => [u, rangeOf(all)]));
  };
  const before = timesOf();
  let videos = 0;
  for (const row of media.rows) {
    const move = moves.get(row[id]);
    if (!move) continue;
    if (row[time] !== move.from) throw new Error('a video has neither the time it had nor the one it should have');
    row[time] = move.to;
    videos += 1;
  }
  if (videos !== moves.size) throw new Error(`${moves.size - videos} of the videos are not in media.csv`);
  const after = timesOf();

  let tags = 0;
  const ends = ['eventStart', 'eventEnd'].map(observations.at);
  const tagged = observations.at('mediaID');
  for (const row of observations.rows) {
    const move = moves.get(row[tagged]);
    if (!move) continue;
    // A tag at the new time already is one an earlier run got to.
    if (ends.some((i) => row[i] !== move.from && row[i] !== move.to)) throw new Error("a video's tag has a time of its own");
    for (const i of ends) row[i] = move.to;
    tags += 1;
  }

  const [name, start, end, labels] = ['deploymentID', 'deploymentStart', 'deploymentEnd', 'deploymentTags'].map(deployments.at);
  for (const row of deployments.rows.filter((r) => uploads.has(r[name]))) {
    if (/(^|\|)\s*uploading:/.test(row[labels])) throw new Error('one of the uploads is still uploading');
    // Dates wider than the photos' own were set another way, or by an earlier run, and stay.
    if (Date.parse(row[start]) === Date.parse(before.get(row[name])[0])) row[start] = after.get(row[name])[0];
    if (Date.parse(row[end]) === Date.parse(before.get(row[name])[1])) row[end] = after.get(row[name])[1];
  }

  const about = JSON.parse(files['datapackage.json']);
  about.created = created;
  about.temporal = {
    start: rangeOf(deployments.rows.map((r) => r[start]))[0].slice(0, 10),
    end: rangeOf(deployments.rows.map((r) => r[end]))[1].slice(0, 10),
  };
  return {
    uploads: uploads.size,
    tags,
    files: {
      'deployments.csv': toCsv([deployments.header, ...deployments.rows]),
      'observations.csv': sorted(observations, 'eventStart', ['mediaID', 'observationID']),
      'datapackage.json': `${JSON.stringify(about, null, 2)}\n`,
      'media.csv': sorted(media, 'timestamp', ['mediaID']),
    },
  };
}

/** Videos whose stored time is their camera's written as UTC, by mediaID. Estimated times are not the camera's. */
function wrongOnes(text) {
  const { rows, at } = open('media.csv', text);
  const [id, name, type, time, comment] = ['mediaID', 'fileName', 'fileMediatype', 'timestamp', 'mediaComments'].map(at);
  const moves = new Map();
  for (const row of rows) {
    const to = row[type].startsWith('video/') && !row[comment] && rightTime(row[name], row[time]);
    if (to) moves.set(row[id], { from: row[time], to });
  }
  return moves;
}

const hoursOf = ({ from, to }) => Math.round((Date.parse(from) - Date.parse(to)) / 900_000) / 4;

export function makeVideoTimes({ upstream, registry, guarded, now = Date.now, wait = delay }) {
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

  async function write(who, moves, say) {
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
    const texts = Object.fromEntries(FILES.map((key) => [key, stored[key].text]));
    const result = moved(texts, moves, `${new Date(now()).toISOString().slice(0, 19)}Z`);
    return {
      ...result,
      async save() {
        for (const key of FILES) {
          if (result.files[key] === texts[key]) continue;
          const { etag: ifMatch, contentType } = stored[key];
          if (!await upstream.put(bucket, key, result.files[key], { ifMatch, contentType })) {
            throw new Error(`${who} saved ${key} just now, so it was left as it is; run this again`);
          }
        }
        // A page of theirs may have read the tables before this and save them after it.
        say('waiting a minute for any save already on its way');
        await wait(SETTLE_MS);
        const { rows, at } = open('media.csv', (await read(bucket, 'media.csv')).text);
        const [id, time] = [at('mediaID'), at('timestamp')];
        const right = rows.filter((row) => moves.get(row[id])?.to === row[time]).length;
        if (right !== moves.size) throw new Error(`a save of ${who}'s put ${moves.size - right} of the old times back; run this again`);
      },
    };
  }

  return {
    async plan(say) {
      for (const { code } of await registry.list()) {
        const media = await read(bucketOf(code), 'media.csv');
        const moves = media ? wrongOnes(media.text) : new Map();
        if (moves.size) say(`${code}\t${moves.size} videos\t${[...new Set([...moves.values()].map(hoursOf))].join(', ')} hours late`);
      }
    },

    async apply(who, videos, say) {
      const media = await read(bucketOf(who), 'media.csv');
      const moves = media ? wrongOnes(media.text) : new Map();
      if (!moves.size || moves.size !== videos) throw new Error(`${who} has ${moves.size} videos to correct, not ${videos}; run "plan" again`);
      const ready = await write(who, moves, say);
      const at = `${new Date(now()).toISOString().slice(0, 19).replaceAll(':', '-')}Z`;
      const record = { who, at, why: 'The camera wrote UTC in its videos; its own clock is in the file name.', videos: [...moves].map(([mediaID, move]) => ({ mediaID, ...move })) };
      // Recorded first, so nothing changes that can't be put back.
      if (!await upstream.put(BACKUPS_BUCKET, recordKey(who, at), JSON.stringify(record), { ifNoneMatch: '*' })) throw new Error('a correction was recorded this very second; try again');
      await ready.save();
      say(`corrected ${moves.size} videos in ${ready.uploads} uploads, with ${ready.tags} tags; "undo ${who} ${at}" puts them back`);
    },

    async list(say) {
      for (const { key } of await upstream.listAll(BACKUPS_BUCKET, RECORDS)) {
        const [, who, at] = RECORD_KEY.exec(key) ?? [];
        if (!who) continue;
        const { value } = await upstream.getJson(BACKUPS_BUCKET, key);
        say(`${who}\t${at}\t${value.videos.length} videos${value.undone ? `\tundone ${value.undone}` : ''}`);
      }
    },

    async undo(who, at, say) {
      const key = recordKey(who, at);
      const { status, value: record, etag } = await upstream.getJson(BACKUPS_BUCKET, key);
      if (status === 404) throw new Error(`there is no correction of ${who} from ${at}; "list" shows them`);
      const { rows, at: column } = open('media.csv', (await read(bucketOf(who), 'media.csv'))?.text ?? '');
      const stored = new Map(rows.map((row) => [row[column('mediaID')], row[column('timestamp')]]));
      // One already back, or changed another way since, stays as it is.
      const moves = new Map(record.videos.filter((v) => stored.get(v.mediaID) === v.to).map((v) => [v.mediaID, { from: v.to, to: v.from }]));
      if (!moves.size) throw new Error('none of its videos has the corrected time any more');
      const ready = await write(who, moves, say);
      await ready.save();
      await upstream.put(BACKUPS_BUCKET, key, JSON.stringify({ ...record, undone: new Date(now()).toISOString() }), { ifMatch: etag });
      say(`put back ${moves.size} of ${record.videos.length} videos in ${ready.uploads} uploads, with ${ready.tags} tags`);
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
