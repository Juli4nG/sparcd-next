#!/usr/bin/env node
// Lab admin commands, run with the gate's environment:
//   node --env-file=/etc/sparcd-next/gate.env cli.mjs <command>
// A new password is the only thing written to stdout; everything else goes to
// stderr. Nothing here deletes a bucket or an object.

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';

import { configFromEnv, withDefaults } from './server.mjs';
import { makeGuard } from './namespace.mjs';
import { makeUpstream, loadDataKey, normalizeIfMatch } from './upstream.mjs';
import { ownBucket, PERSON_CODE, RESERVED_CODES } from './rules.mjs';
import {
  PEOPLE_PREFIX, personKey, newPassword, loadMasterKey, wrapSecret,
} from './people.mjs';

const SETTINGS_FILES = {
  'lab.json': 'application/json',
  'sites.csv': 'text/csv; charset=utf-8',
  'species.json': 'application/json',
};

/** The lab's site list exactly as given. People read `sites.csv`, rounded when lab.json asks. */
const EXACT_SITES = 'access/sites.csv';
/**
 * coordinateUncertainty in meters by sitePositionDecimals: half a rounding
 * step in latitude and longitude at the equator, rounded up, so 1 decimal is
 * 8000 m as in a share.
 */
const UNCERTAINTY_M = [80000, 8000, 800, 80, 8, 1];

/** RFC 4180 rows, with a leading BOM dropped since spreadsheets add one. */
function csvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
    field = '';
  };
  for (let i = text.startsWith('\uFEFF') ? 1 : 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[(i += 1)];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      endRow();
    } else field += c;
  }
  if (quoted) throw new Error('sites.csv has an unclosed quote');
  if (field !== '' || row.length) endRow();
  return rows;
}

const csvCell = (v) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** Sites keyed by header name, after checking what the Uploader's parser and the package need. */
function checkSites(text) {
  const [header = [], ...body] = csvRows(text);
  for (const column of ['locationID', 'locationName', 'latitude', 'longitude']) {
    if (!header.includes(column)) throw new Error(`sites.csv has no ${column} column`);
  }
  if (new Set(header).size !== header.length) throw new Error('sites.csv repeats a column name');
  const sites = body.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])));
  sites.forEach((site, i) => {
    for (const [column, limit] of [['latitude', 90], ['longitude', 180]]) {
      const value = site[column].trim();
      if (!/^-?\d+(\.\d+)?$/.test(value) || Math.abs(Number(value)) > limit) {
        throw new Error(`sites.csv line ${i + 2}: ${column} "${value}" is not a number from -${limit} to ${limit}`);
      }
    }
    // The Uploader copies it into deployments.csv, where it is a whole number of meters.
    const uncertainty = (site.coordinateUncertainty ?? '').trim();
    if (uncertainty && !/^[1-9]\d*$/.test(uncertainty)) {
      throw new Error(`sites.csv line ${i + 2}: coordinateUncertainty "${uncertainty}" is not a whole number of meters`);
    }
  });
  return { header, sites };
}

function checkLab(lab) {
  const d = lab.sitePositionDecimals;
  if (d !== undefined && !(Number.isInteger(d) && d >= 0 && d < UNCERTAINTY_M.length)) {
    throw new Error(`lab.json: sitePositionDecimals is a whole number from 0 to ${UNCERTAINTY_M.length - 1}`);
  }
  if (lab.volunteerSites !== undefined && typeof lab.volunteerSites !== 'boolean') {
    throw new Error('lab.json: volunteerSites is true or false');
  }
  return lab;
}

/** The list people read: positions rounded, with how far off they may be. */
function roundedSites({ header, sites }, decimals) {
  const columns = header.filter((c) => c !== 'coordinateUncertainty');
  columns.splice(columns.indexOf('longitude') + 1, 0, 'coordinateUncertainty');
  const rows = sites.map((site) => ({
    ...site,
    latitude: Number(site.latitude).toFixed(decimals),
    longitude: Number(site.longitude).toFixed(decimals),
    coordinateUncertainty: String(UNCERTAINTY_M[decimals]),
  }));
  return [columns, ...rows.map((r) => columns.map((c) => r[c]))]
    .map((cells) => `${cells.map(csvCell).join(',')}\n`).join('');
}

// Jetstream2 answers 429 to bursts; wait and try again rather than stop.
async function patient(call) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await call();
    if (![429, 503].includes(res.status) || attempt === 8) return res;
    await res.arrayBuffer();
    await new Promise((resolve) => { setTimeout(resolve, 1000 * attempt); });
  }
}

// Headers an object keeps when encrypt-stored rewrites it.
const KEEP_ON_REWRITE = new Set([
  'content-type', 'content-disposition', 'content-language', 'cache-control', 'expires',
]);

const USAGE = `usage: node cli.mjs <command>
  init                       create the settings bucket if missing
  add <code> --name "Ana"    create sparcd-next-<code> and the person; prints the password once
  password <code>            set a new password; prints it once
  pause <code>               stop access (the bucket is untouched)
  resume <code>              restore access
  list                       code, name, status
  settings put <file>...     upload lab.json, sites.csv or species.json
  encrypt-stored             encrypt files stored before DATA_KEY was set (safe to repeat)`;

export function openAdmin(env = process.env) {
  const config = withDefaults(configFromEnv(env));
  const inNamespace = makeGuard(config.allow);
  if (!inNamespace(config.settingsBucket)) throw new Error('SETTINGS_BUCKET is outside BUCKET_ALLOW');
  const credentials = {
    endpoint: config.upstream,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
  };
  const dataKey = loadDataKey(config.dataKey);
  const upstream = makeUpstream({ ...credentials, dataKey });
  const settings = config.settingsBucket;
  const guarded = (bucket) => {
    if (!inNamespace(bucket)) throw new Error(`${bucket} is outside BUCKET_ALLOW`);
    return bucket;
  };
  const checkCode = (code) => {
    if (!PERSON_CODE.test(code ?? '') || RESERVED_CODES.has(code)) {
      throw new Error('a person code is 2-20 lowercase letters and digits, starting with a letter, '
        + `and not one of ${[...RESERVED_CODES].join(', ')}`);
    }
    return code;
  };

  async function readPerson(code) {
    const got = await upstream.getJson(guarded(settings), personKey(checkCode(code)));
    if (got.status === 404) throw new Error(`no person ${code}`);
    return got;
  }

  async function update(code, change) {
    const { value, etag } = await readPerson(code);
    const next = { ...value, ...(await change(value)), updatedAt: new Date().toISOString() };
    if (!await upstream.put(settings, personKey(code), JSON.stringify(next), { ifMatch: etag })) {
      throw new Error(`${code} changed underneath this edit; run it again`);
    }
  }

  const wrapped = async (password) => wrapSecret(await loadMasterKey(config.masterKey), password);

  /** A settings file's bytes, or null when there is none. */
  async function readSetting(key) {
    const res = await patient(() => upstream.send(upstream.url(guarded(settings), key)));
    if (res.status === 404) {
      await res.arrayBuffer();
      return null;
    }
    if (!res.ok) throw new Error(`GET ${settings}/${key} → ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  return {
    init: () => upstream.createBucket(guarded(settings)),

    async add(code, name) {
      checkCode(code);
      if (!name?.trim()) throw new Error('--name is required');
      await upstream.createBucket(guarded(ownBucket(code)));
      const password = newPassword();
      const now = new Date().toISOString();
      const person = {
        schemaVersion: 1,
        code,
        name: name.trim(),
        status: 'active',
        wrappedSecret: await wrapped(password),
        createdAt: now,
        updatedAt: now,
      };
      const ok = await upstream.put(guarded(settings), personKey(code), JSON.stringify(person), { ifNoneMatch: '*' });
      if (!ok) throw new Error(`${code} already exists; use \`password ${code}\` for a new password`);
      return password;
    },

    async password(code) {
      const password = newPassword();
      await update(code, async () => ({ wrappedSecret: await wrapped(password) }));
      return password;
    },

    setStatus: (code, status) => update(code, () => ({ status })),

    async list() {
      const keys = await upstream.listAll(guarded(settings), PEOPLE_PREFIX);
      const people = await Promise.all(keys.map(({ key }) => upstream.getJson(settings, key)));
      return people.filter((p) => p.status !== 404).map(({ value: { code, name, status } }) => ({ code, name, status }));
    },

    /**
     * Encrypts every object stored before DATA_KEY was set, in the settings
     * bucket and each person's bucket, in place, keeping its headers. Stop the
     * gate while it runs: If-Match leaves alone a file whose bytes changed, but
     * not a rewrite of identical bytes with new headers. Safe to repeat.
     */
    async encryptStored(say) {
      if (!dataKey) throw new Error('DATA_KEY is "none": there is no key to encrypt with');
      const raw = makeUpstream({ ...credentials, dataKey: null });
      const codes = (await this.list()).map((p) => p.code);
      for (const bucket of [settings, ...codes.map(ownBucket)].map(guarded)) {
        const keys = await upstream.listAll(bucket, '');
        const count = { encrypted: 0, already: 0, changed: 0 };
        let next = 0;
        const lane = async () => {
          while (next < keys.length) {
            const { key } = keys[next++];
            const head = await patient(() => raw.send(raw.url(bucket, key), { method: 'HEAD' }));
            if (head.status === 404) continue;
            // RGW refuses a keyless HEAD of an object stored with a customer
            // key; this key must then read it.
            if (head.status === 400) {
              const keyed = await patient(() => upstream.send(upstream.url(bucket, key), { method: 'HEAD' }));
              if (keyed.ok) { count.already += 1; continue; }
              if (keyed.status === 404) continue;
              throw new Error(`${bucket}/${key} is encrypted with another key (HEAD → ${keyed.status})`);
            }
            if (!head.ok) throw new Error(`HEAD ${bucket}/${key} → ${head.status}`);
            const got = await patient(() => raw.send(raw.url(bucket, key), { headers: { 'accept-encoding': 'identity' } }));
            if (got.status === 404) continue;
            if (!got.ok) throw new Error(`GET ${bucket}/${key} → ${got.status}`);
            // fetch would hand back decoded bytes; nothing in SPARC'd Next stores these.
            if (got.headers.get('content-encoding')) throw new Error(`${bucket}/${key} has a content-encoding; encrypt it by hand`);
            const etag = got.headers.get('etag');
            if (!etag) throw new Error(`GET ${bucket}/${key} returned no ETag`);
            const headers = { 'if-match': normalizeIfMatch(etag) };
            for (const [name, value] of got.headers) {
              if (KEEP_ON_REWRITE.has(name) || name.startsWith('x-amz-meta-')) headers[name] = value;
            }
            const body = Buffer.from(await got.arrayBuffer());
            headers['x-amz-content-sha256'] = createHash('sha256').update(body).digest('hex');
            const put = await patient(() => upstream.send(upstream.url(bucket, key), { method: 'PUT', body: [body], headers }));
            if (put.status === 412) { count.changed += 1; continue; }
            if (!put.ok) throw new Error(`PUT ${bucket}/${key} → ${put.status} ${await put.text()}`);
            count.encrypted += 1;
          }
        };
        await Promise.all(Array.from({ length: 4 }, lane));
        say(`${bucket}: ${count.encrypted} encrypted, ${count.already} already encrypted, ${count.changed} changed meanwhile`);
      }
    },

    /**
     * Checks every file before writing any. The exact site list goes to
     * access/ and `sites.csv` is published from it, so a new lab.json
     * re-publishes with its sitePositionDecimals and the two never disagree.
     */
    async putSettings(files) {
      const given = new Map();
      for (const file of files) {
        const name = basename(file);
        if (!SETTINGS_FILES[name]) throw new Error(`${name}: only ${Object.keys(SETTINGS_FILES).join(', ')}`);
        const bytes = await readFile(file);
        if (name.endsWith('.json')) JSON.parse(bytes.toString('utf8'));
        given.set(name, bytes);
      }
      const lab = given.has('lab.json') ? checkLab(JSON.parse(given.get('lab.json').toString('utf8'))) : undefined;
      // A lab whose sites were put before access/sites.csv existed has them exact in sites.csv.
      const exact = given.get('sites.csv')
        ?? (lab && (await readSetting(EXACT_SITES) ?? await readSetting('sites.csv')));
      const sites = exact && checkSites(exact.toString('utf8'));
      const decimals = sites && (lab ?? checkLab((await upstream.getJson(guarded(settings), 'lab.json')).value ?? {})).sitePositionDecimals;
      const put = async (key, bytes) => {
        if (!(await upstream.put(guarded(settings), key, bytes, { contentType: SETTINGS_FILES[basename(key)] }))) {
          throw new Error(`storage refused ${key}; nothing after it was written, so run the command again`);
        }
      };
      if (sites) {
        await put(EXACT_SITES, exact);
        await put('sites.csv', decimals === undefined ? exact : roundedSites(sites, decimals));
      }
      for (const [name, bytes] of given) {
        if (name !== 'sites.csv') await put(name, bytes);
      }
    },
  };
}

async function main(argv) {
  const { positionals, values } = parseArgs({
    args: argv, allowPositionals: true, options: { name: { type: 'string' } },
  });
  const [command, ...rest] = positionals;
  const say = (line) => process.stderr.write(`${line}\n`);
  const admin = openAdmin();

  switch (command) {
    case 'init':
      await admin.init();
      say('the settings bucket is ready');
      return;
    case 'add':
      process.stdout.write(`${await admin.add(rest[0], values.name)}\n`);
      say(`added ${rest[0]}; the password above is shown once`);
      return;
    case 'password':
      process.stdout.write(`${await admin.password(rest[0])}\n`);
      say(`new password for ${rest[0]}; shown once`);
      return;
    case 'pause':
    case 'resume':
      await admin.setStatus(rest[0], command === 'pause' ? 'paused' : 'active');
      say(`${rest[0]} is ${command === 'pause' ? 'paused' : 'active'}; the gate sees it within a few seconds`);
      return;
    case 'list':
      for (const p of await admin.list()) process.stdout.write(`${p.code}\t${p.name}\t${p.status}\n`);
      return;
    case 'encrypt-stored':
      await admin.encryptStored(say);
      return;
    case 'settings':
      if (rest[0] !== 'put' || rest.length < 2) break;
      await admin.putSettings(rest.slice(1));
      say(`uploaded ${rest.slice(1).map((f) => basename(f)).join(', ')}`);
      return;
    default:
  }
  say(USAGE);
  process.exitCode = 2;
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`error: ${err.message}\n`);
    process.exitCode = 1;
  });
}
