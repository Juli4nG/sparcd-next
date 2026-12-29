// People: `access/people/<code>.json` in the settings bucket, with the
// password wrapped under ACCESS_MASTER_KEY. The CLI and the admin endpoints
// write them through one registry; the gate lists the folder every few seconds and re-reads only what changed.

import { randomBytes, randomInt, webcrypto } from 'node:crypto';

import { ACCESS_PREFIX, PERSON_CODE, RESERVED_CODES, mayUpload, ownBucket } from './rules.mjs';
import { WORDS } from './words.mjs';

const PERSON_KEY = /^access\/people\/([a-z][a-z0-9]{1,19})\.json$/;
export const PEOPLE_PREFIX = `${ACCESS_PREFIX}people/`;
export const personKey = (code) => `${PEOPLE_PREFIX}${code}.json`;

/** Four common words, about 41 bits from a list of 1,400. */
export function newPassword() {
  return Array.from({ length: 4 }, () => WORDS[randomInt(WORDS.length)]).join('-');
}

export function loadMasterKey(base64) {
  const raw = Buffer.from(String(base64 ?? ''), 'base64');
  if (raw.length !== 32) throw new Error('ACCESS_MASTER_KEY must be 32 bytes, base64');
  return webcrypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** `v1.<iv b64url>.<ciphertext+tag b64url>` */
export async function wrapSecret(masterKey, secret) {
  const iv = randomBytes(12);
  const ct = await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, masterKey, Buffer.from(secret, 'utf8'),
  );
  return `v1.${iv.toString('base64url')}.${Buffer.from(ct).toString('base64url')}`;
}

export async function unwrapSecret(masterKey, wrapped) {
  const [version, iv, ct] = String(wrapped ?? '').split('.');
  if (version !== 'v1' || !iv || !ct) throw new Error('unrecognised wrapped secret');
  const plain = await webcrypto.subtle.decrypt(
    { name: 'AES-GCM', iv: Buffer.from(iv, 'base64url') },
    masterKey,
    Buffer.from(ct, 'base64url'),
  );
  return Buffer.from(plain).toString('utf8');
}

/**
 * The gate's view of the people. `fresh()` turns false when the last good
 * refresh is older than `staleMs`; the server then refuses everyone, because a
 * pause it cannot see is a pause it would not honour.
 */
export function makePeople({ upstream, settingsBucket, masterKey, pollMs = 5000, staleMs = 30000 }) {
  const byCode = new Map();
  const unwrapped = new Map();
  let lastOk = 0;
  let timer = null;
  let running = null;

  async function doRefresh() {
    const listed = await upstream.listAll(settingsBucket, PEOPLE_PREFIX);
    const seen = new Set();
    await Promise.all(listed.map(async ({ key, etag }) => {
      const code = PERSON_KEY.exec(key)?.[1];
      if (!code || RESERVED_CODES.has(code)) return;
      seen.add(code);
      if (byCode.get(code)?.etag === etag) return;
      const got = await upstream.getJson(settingsBucket, key);
      if (got.status === 404) { seen.delete(code); return; }
      byCode.set(code, { person: { ...got.value, code }, etag });
    }));
    for (const code of byCode.keys()) if (!seen.has(code)) byCode.delete(code);
    lastOk = Date.now();
  }

  const refresh = () => {
    running ??= doRefresh().finally(() => { running = null; });
    return running;
  };

  return {
    refresh,
    /** A refresh that began after this call, so it sees a write just made. */
    async reread() {
      await running?.catch(() => {});
      await refresh();
    },
    fresh: () => Date.now() - lastOk <= staleMs,
    get: (code) => byCode.get(code)?.person ?? null,
    all: () => [...byCode.values()].map(({ person }) => person),
    async secret(code) {
      const wrapped = byCode.get(code)?.person?.wrappedSecret;
      if (!wrapped) return null;
      if (!unwrapped.has(wrapped)) unwrapped.set(wrapped, await unwrapSecret(masterKey, wrapped));
      return unwrapped.get(wrapped);
    },
    start(log) {
      timer ??= setInterval(() => { refresh().catch((err) => log('people refresh failed', err)); }, pollMs);
      timer.unref();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}

/** An error the caller made, with the HTTP status the gate answers it with. */
export function refusal(status, message) {
  return Object.assign(new Error(message), { status });
}

const record = ({ code, name, status, admin, createdAt, updatedAt, ...rest }) => ({
  code, name, status, admin: admin === true, ...access({ admin, ...rest }), createdAt, updatedAt,
});

/** What a person record says about their access, with the defaults filled in. */
export const access = ({ admin, canUpload, areas, sites, areaAccess, dataFrom, dataTo }) => ({
  canUpload: mayUpload({ admin, canUpload }),
  areas: areas ?? [],
  sites: sites ?? [],
  areaAccess: areaAccess ?? 'view',
  dataFrom: dataFrom ?? null,
  dataTo: dataTo ?? null,
});

/** Whether `day` is a real calendar date written `YYYY-MM-DD`. */
export function isDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  // A month past 12 doesn't parse, and a day past the month's end rolls into the next one.
  const time = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}

/** Refuses a record whose dates run backwards. */
function checkDates({ dataFrom, dataTo }) {
  if (dataFrom && dataTo && dataFrom > dataTo) throw refusal(400, 'dataFrom is after dataTo');
}

/**
 * Creating and changing people, for the CLI and the gate's admin endpoints.
 * `wrap(password)` returns the wrapped secret, so the CLI only needs
 * ACCESS_MASTER_KEY for the commands that set a password.
 */
export function makeRegistry({ upstream, settingsBucket, inNamespace, wrap }) {
  const guarded = (bucket) => {
    if (!inNamespace(bucket)) throw new Error(`${bucket} is outside BUCKET_ALLOW`);
    return bucket;
  };
  const checkCode = (code) => {
    if (typeof code !== 'string' || !PERSON_CODE.test(code) || RESERVED_CODES.has(code)) {
      throw refusal(400, 'a person code is 2-20 lowercase letters and digits, starting with a letter, '
        + `and not one of ${[...RESERVED_CODES].join(', ')}`);
    }
    return code;
  };

  function checkFields({ name, status, admin, canUpload, areas, sites, areaAccess, dataFrom, dataTo }) {
    const out = {};
    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) throw refusal(400, 'a name is required');
      out.name = name.trim();
    }
    if (status !== undefined) {
      if (status !== 'active' && status !== 'paused') throw refusal(400, 'status is active or paused');
      out.status = status;
    }
    if (admin !== undefined) {
      if (typeof admin !== 'boolean') throw refusal(400, 'admin is true or false');
      out.admin = admin;
    }
    if (canUpload !== undefined) {
      if (typeof canUpload !== 'boolean') throw refusal(400, 'canUpload is true or false');
      out.canUpload = canUpload;
    }
    if (areas !== undefined) {
      if (!Array.isArray(areas) || !areas.every((a) => typeof a === 'string' && a.trim())) throw refusal(400, 'areas is a list of area names');
      out.areas = [...new Set(areas.map((a) => a.trim()))];
    }
    if (sites !== undefined) {
      if (!Array.isArray(sites) || !sites.every((s) => typeof s === 'string' && s.trim())) throw refusal(400, 'sites is a list of site IDs');
      out.sites = [...new Set(sites.map((s) => s.trim()))];
    }
    if (areaAccess !== undefined) {
      if (areaAccess !== 'view' && areaAccess !== 'tag') throw refusal(400, 'areaAccess is view or tag');
      out.areaAccess = areaAccess;
    }
    for (const [field, day] of [['dataFrom', dataFrom], ['dataTo', dataTo]]) {
      if (day === undefined) continue;
      if (day !== null && !isDay(day)) throw refusal(400, `${field} is a date written YYYY-MM-DD, or null`);
      out[field] = day;
    }
    return out;
  }

  /** `allow` may refuse the person as stored, and `seen` is the `updatedAt` of the record the change was made from. */
  async function update(code, change, allow = () => {}, seen = undefined) {
    const got = await upstream.getJson(guarded(settingsBucket), personKey(checkCode(code)));
    if (got.status === 404) throw refusal(404, `no person ${code}`);
    allow(got.value);
    if (seen !== undefined && seen !== got.value.updatedAt) throw refusal(412, `${code} was changed by someone else since you opened this page`);
    const next = { ...got.value, ...change, updatedAt: new Date().toISOString() };
    checkDates(next);
    if (!await upstream.put(settingsBucket, personKey(code), JSON.stringify(next), { ifMatch: got.etag })) {
      throw refusal(409, `${code} changed underneath this edit; try again`);
    }
    return record(next);
  }

  return {
    /** A bucket that is there already may hold someone's photos, so only `adoptBucket` takes it over. */
    /** more is any of canUpload, areas, sites, areaAccess, dataFrom and dataTo. */
    async add(code, name, { adoptBucket = false, more = {} } = {}) {
      checkCode(code);
      const fields = checkFields({ ...more, name: name ?? '' });
      checkDates(fields);
      const bucket = guarded(ownBucket(code));
      const taken = () => refusal(409, `${code} already exists; set a new password instead`);
      if ((await upstream.getJson(guarded(settingsBucket), personKey(code))).status !== 404) throw taken();
      // RGW answers 200 to creating a bucket that is already ours, so look first.
      if (!adoptBucket && await upstream.bucketExists(bucket)) {
        throw refusal(409, `the bucket ${bucket} already exists; only the CLI's add --adopt-bucket takes it over`);
      }
      await upstream.createBucket(bucket);
      const password = newPassword();
      const now = new Date().toISOString();
      const person = {
        schemaVersion: 1,
        code,
        ...fields,
        status: 'active',
        wrappedSecret: await wrap(password),
        createdAt: now,
        updatedAt: now,
      };
      const ok = await upstream.put(guarded(settingsBucket), personKey(code), JSON.stringify(person), { ifNoneMatch: '*' });
      if (!ok) throw taken();
      return password;
    },

    async password(code, allow) {
      const password = newPassword();
      await update(code, { wrappedSecret: await wrap(password) }, allow);
      return password;
    },

    /** `fields` is any of name, status, admin, canUpload, areas, sites, areaAccess, dataFrom and dataTo, and `updatedAt` to refuse a record changed since. */
    edit: async (code, { updatedAt, ...fields }, allow) => update(code, checkFields(fields), allow, updatedAt),

    async list() {
      const keys = (await upstream.listAll(guarded(settingsBucket), PEOPLE_PREFIX))
        .map(({ key }) => key).filter((key) => PERSON_KEY.test(key));
      const people = await Promise.all(keys.map((key) => upstream.getJson(settingsBucket, key)));
      return people.filter((p) => p.status !== 404).map((p) => record(p.value))
        .sort((a, b) => (a.code < b.code ? -1 : 1));
    },
  };
}
