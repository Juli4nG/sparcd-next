// The lab's settings files: what each must hold, and how they are stored. The
// CLI's `settings put` and the gate's admin endpoints both go through here.

import { csvRows, toCsv } from './csv.mjs';
import { refusal } from './people.mjs';
import { normalizeIfMatch, discardBody } from './upstream.mjs';

export const SETTINGS_FILES = {
  'lab.json': 'application/json',
  'sites.csv': 'text/csv; charset=utf-8',
  'species.json': 'application/json',
};

/** The lab's site list exactly as given. People read `sites.csv`, rounded when lab.json asks. */
const EXACT_SITES = 'access/sites.csv';
const storedKey = (name) => (name === 'sites.csv' ? EXACT_SITES : name);
/**
 * coordinateUncertainty in meters by sitePositionDecimals: half a rounding
 * step in latitude and longitude at the equator, rounded up, so 1 decimal is
 * 8000 m as in a share.
 */
const UNCERTAINTY_M = [80000, 8000, 800, 80, 8, 1];
export const LOCATION_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const OBSERVATION_TYPES = ['animal', 'human', 'unknown', 'blank'];
const SHARE_LINKS = ['everyone', 'admins'];

const refuse = (message) => { throw refusal(400, message); };
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseJson(name, bytes) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    return refuse(`${name} is not JSON: ${err.message}`);
  }
}

const isDegrees = (value, limit) => /^-?\d+(\.\d+)?$/.test(value) && Math.abs(Number(value)) <= limit;
export const isPosition = ({ latitude, longitude }) => isDegrees(latitude.trim(), 90) && isDegrees(longitude.trim(), 180);

/** A position rounded, with how far off it may be. */
export const roundedPosition = ({ latitude, longitude }, decimals) => ({
  latitude: Number(latitude).toFixed(decimals),
  longitude: Number(longitude).toFixed(decimals),
  coordinateUncertainty: String(UNCERTAINTY_M[decimals]),
});

/** Sites keyed by header name, after checking what the Uploader's parser and the package need. */
function checkSites(text) {
  let rows;
  try {
    rows = csvRows(text);
  } catch (err) {
    refuse(`sites.csv has ${err.message}`);
  }
  const [header = [], ...body] = rows;
  for (const column of ['locationID', 'locationName', 'latitude', 'longitude']) {
    if (!header.includes(column)) refuse(`sites.csv has no ${column} column`);
  }
  if (new Set(header).size !== header.length) refuse('sites.csv repeats a column name');
  const sites = body.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])));
  const seen = new Set();
  sites.forEach((site, i) => {
    const id = site.locationID.trim();
    if (!LOCATION_ID.test(id)) {
      refuse(`sites.csv line ${i + 2}: locationID "${id}" is not lowercase letters and digits joined by hyphens`);
    }
    if (seen.has(id)) refuse(`sites.csv line ${i + 2}: locationID "${id}" is on an earlier line too`);
    seen.add(id);
    for (const [column, limit] of [['latitude', 90], ['longitude', 180]]) {
      const value = site[column].trim();
      if (!isDegrees(value, limit)) {
        refuse(`sites.csv line ${i + 2}: ${column} "${value}" is not a number from -${limit} to ${limit}`);
      }
    }
    // The Uploader copies it into deployments.csv, where it is a whole number of meters.
    const uncertainty = (site.coordinateUncertainty ?? '').trim();
    if (uncertainty && !/^[1-9]\d*$/.test(uncertainty)) {
      refuse(`sites.csv line ${i + 2}: coordinateUncertainty "${uncertainty}" is not a whole number of meters`);
    }
  });
  return { header, sites };
}

export function checkLab(bytes) {
  const lab = parseJson('lab.json', bytes);
  if (!isObject(lab)) refuse('lab.json is not an object');
  const d = lab.sitePositionDecimals;
  if (d !== undefined && !(Number.isInteger(d) && d >= 0 && d < UNCERTAINTY_M.length)) {
    refuse(`lab.json: sitePositionDecimals is a whole number from 0 to ${UNCERTAINTY_M.length - 1}`);
  }
  for (const name of ['volunteerSites', 'labTagging']) {
    if (lab[name] !== undefined && typeof lab[name] !== 'boolean') refuse(`lab.json: ${name} is true or false`);
  }
  if (lab.shareLinks !== undefined && !SHARE_LINKS.includes(lab.shareLinks)) refuse('lab.json: shareLinks is "everyone" or "admins"');
  return lab;
}

function checkSpecies(bytes) {
  const species = parseJson('species.json', bytes);
  if (!Array.isArray(species) || !species.every(isObject)) refuse('species.json is not a list of species');
  const seen = { name: new Set(), scientificName: new Set() };
  species.forEach((s, i) => {
    const which = `species.json entry ${i + 1}`;
    for (const field of ['name', 'scientificName']) {
      const value = typeof s[field] === 'string' ? s[field].trim() : '';
      if (!value) refuse(`${which} has no ${field}`);
      if (seen[field].has(value)) refuse(`${which}: ${field} "${value}" is in an earlier entry too`);
      seen[field].add(value);
    }
    const key = s.keyBinding;
    if (key !== null && key !== 'Shift' && !(typeof key === 'string' && [...key].length === 1 && key.trim())) {
      refuse(`${which}: keyBinding is one character, Shift or null`);
    }
    if (s.observationType !== undefined && !OBSERVATION_TYPES.includes(s.observationType)) {
      refuse(`${which}: observationType is one of ${OBSERVATION_TYPES.join(', ')}`);
    }
    if (s.expired !== undefined && typeof s.expired !== 'boolean') refuse(`${which}: expired is true or false`);
  });
}

/** The list people read: positions rounded, with how far off they may be. */
function roundedSites({ header, sites }, decimals) {
  const columns = header.filter((c) => c !== 'coordinateUncertainty');
  columns.splice(columns.indexOf('longitude') + 1, 0, 'coordinateUncertainty');
  const rows = sites.map((site) => ({ ...site, ...roundedPosition(site, decimals) }));
  return toCsv([columns, ...rows.map((r) => columns.map((c) => r[c]))]);
}

// Jetstream2 answers 429 to bursts; wait and try again rather than stop.
export async function patient(call) {
  for (let attempt = 1; ; attempt += 1) {
    const res = await call();
    if (![429, 503].includes(res.status) || attempt === 8) return res;
    await res.arrayBuffer();
    await new Promise((resolve) => { setTimeout(resolve, 1000 * attempt); });
  }
}

export function makeSettings({ upstream, settingsBucket }) {
  /** A stored object's `{ bytes, etag }`, or null when there is none. */
  async function read(key) {
    const res = await patient(() => upstream.send(upstream.url(settingsBucket, key)));
    if (res.status === 404) {
      await discardBody(res);
      return null;
    }
    if (!res.ok) {
      await discardBody(res);
      throw new Error(`GET ${settingsBucket}/${key} → ${res.status}`);
    }
    return { bytes: Buffer.from(await res.arrayBuffer()), etag: res.headers.get('etag') };
  }

  const put = async (key, bytes, guard = {}) => {
    const contentType = SETTINGS_FILES[key === EXACT_SITES ? 'sites.csv' : key];
    const etag = await upstream.put(settingsBucket, key, bytes, { contentType, ...guard });
    if (etag !== false) return etag;
    if (guard.ifMatch || guard.ifNoneMatch) throw refusal(412, `${key === EXACT_SITES ? 'sites.csv' : key} was saved by someone else since you opened it`);
    throw new Error(`storage refused ${key}; nothing after it was written, so run the command again`);
  };

  const decimalsOf = (lab) => checkLab(lab?.bytes ?? Buffer.from('{}')).sitePositionDecimals;
  const closeness = (decimals) => decimals ?? Infinity;
  /** An unusable lab.json counts as the coarsest. */
  const storedDecimals = async () => {
    const lab = await read('lab.json');
    try {
      return decimalsOf(lab);
    } catch {
      return -1;
    }
  };
  /** A save sent again because publishing the list failed finds its own first try stored, and goes on to publish it. */
  async function putExact(exact, guard) {
    try {
      return await put(EXACT_SITES, exact, guard);
    } catch (err) {
      const now = err.status === 412 ? await read(EXACT_SITES) : null;
      if (!now?.bytes.equals(exact)) throw err;
      return now.etag;
    }
  }
  const publish = (exact, sites, decimals) =>
    put('sites.csv', decimals === undefined ? exact : roundedSites(sites, decimals));

  /** Each file's new tag, by name. `guards` is each file's guard on what is stored, by name. */
  async function store(given, guards) {
    for (const name of given.keys()) if (!SETTINGS_FILES[name]) refuse(`${name}: only ${Object.keys(SETTINGS_FILES).join(', ')}`);
    const lab = given.has('lab.json') ? checkLab(given.get('lab.json')) : undefined;
    if (given.has('species.json')) checkSpecies(given.get('species.json'));
    const newSites = given.get('sites.csv');
    const stored = newSites || !lab ? null : await read(EXACT_SITES);
    // A lab whose sites were put before access/sites.csv existed has them exact in sites.csv.
    const legacy = newSites || !lab || stored ? null : await read('sites.csv');
    const exact = newSites ?? stored?.bytes ?? legacy?.bytes;
    const sites = exact && checkSites(exact.toString('utf8'));
    const decimals = sites && (lab ? lab.sitePositionDecimals : decimalsOf(await read('lab.json')));

    // A stale lab.json has to be caught before the list or lab.json is written.
    const labGuard = guards['lab.json'];
    if (labGuard) {
      const now = await read('lab.json');
      const same = labGuard.ifMatch ? now && normalizeIfMatch(now.etag) === normalizeIfMatch(labGuard.ifMatch) : !now;
      if (!same) throw refusal(412, 'lab.json was saved by someone else since you opened it');
    }

    const tags = {};
    if (newSites) tags['sites.csv'] = await putExact(exact, guards['sites.csv']);
    else if (legacy) await put(EXACT_SITES, exact, { ifNoneMatch: '*' });
    // Whichever write fails, the published list is never closer than the stored
    // lab.json allows: a finer rounding is stored before the list follows it,
    // and a coarser one after the list already has.
    const finer = sites && lab && closeness(decimals) > closeness(await storedDecimals());
    if (sites && !finer) await publish(exact, sites, decimals);
    for (const [name, bytes] of given) {
      if (name === 'sites.csv') continue;
      try {
        tags[name] = await put(name, bytes, guards[name]);
      } catch (err) {
        // Someone stored another lab.json in between; the list follows theirs.
        if (name === 'lab.json' && err.status === 412 && sites) await publish(exact, sites, decimalsOf(await read('lab.json')));
        throw err;
      }
    }
    // Read again, in case the CLI stored a coarser one since.
    if (finer) await publish(exact, sites, decimalsOf(await read('lab.json')));
    return tags;
  }

  // One at a time, so a list published from an older save never lands last.
  let queue = Promise.resolve();

  return {
    /**
     * A file as stored: `{ bytes, etag, contentType }`, or null. sites.csv is
     * the exact list; one only stored before access/sites.csv existed has no
     * tag, since there is no exact list yet to guard.
     */
    async get(name) {
      let got = await read(storedKey(name));
      if (!got && name === 'sites.csv') {
        const legacy = await read('sites.csv');
        got = legacy && { bytes: legacy.bytes, etag: null };
      }
      return got && { ...got, contentType: SETTINGS_FILES[name] };
    },

    /**
     * Checks every file (name → bytes) before writing any. The exact site list
     * goes to access/ and `sites.csv` is published from it, so a new lab.json
     * re-publishes with its sitePositionDecimals and the two never disagree.
     */
    put(given, guards = {}) {
      const done = queue.then(() => store(given, guards));
      queue = done.catch(() => {});
      return done;
    },
  };
}
