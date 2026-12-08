// One upload of the old SPARC'd storage (v016: headerless CSVs read by column
// position) as rows of a Next package, so everything downstream counts it
// like any other. Pure: the reading is in `server.ts` and `load.ts`.

import { DEPLOY_COL, MEDIA_COL, OBS_COL, commonNameFromComments, parseCsvRows } from '@sparcd/camtrap';
import { formatInZone, parseCsv, type Deployment, type Media, type Observation, type PackageRows, type Species } from '@sparcd/bucket';
import { UNCERTAINTY } from '@/data/coords';
import { isNoLocation } from '@/data/locationIds';

/** A row of the lab's sites.csv, with the code old uploads name it by. */
export type LabSite = {
  locationID: string;
  locationName: string;
  latitude: string;
  longitude: string;
  coordinateUncertainty: string;
  deploymentGroups: string;
  /** `siteCode`, or the `locationID` of a site that has none. */
  code: string;
};

export function labSites(csv: string | null): LabSite[] {
  return parseCsv(csv ?? '').map((r) => ({
    locationID: r.locationID.trim(),
    locationName: r.locationName.trim(),
    latitude: r.latitude.trim(),
    longitude: r.longitude.trim(),
    coordinateUncertainty: (r.coordinateUncertainty ?? '').trim(),
    deploymentGroups: (r.deploymentGroups ?? '').trim(),
    code: (r.siteCode ?? '').trim() || r.locationID.trim(),
  }));
}

const fold = (s: string) => s.trim().toLowerCase();

/**
 * The lab site an old site code means, ignoring case. Old lists reuse a code
 * for different places, so a repeated code is told apart by name, then by
 * the nearest position.
 */
export function siteFinder(sites: LabSite[]) {
  const byCode = new Map<string, LabSite[]>();
  for (const s of sites) byCode.set(fold(s.code), [...(byCode.get(fold(s.code)) ?? []), s]);
  return (code: string, name: string, lat: number | null, lon: number | null): LabSite | null => {
    const found = byCode.get(fold(code));
    if (!found) return null;
    if (found.length === 1) return found[0];
    const named = found.filter((s) => fold(s.locationName) === fold(name));
    if (named.length === 1) return named[0];
    const pool = named.length ? named : found;
    if (lat === null || lon === null) return pool[0];
    const away = (s: LabSite) => (Number(s.latitude) - lat) ** 2 + (Number(s.longitude) - lon) ** 2;
    return pool.reduce((a, b) => (away(b) < away(a) ? b : a));
  };
}

/** Names old tags by the lab's species list, and gathers the animals the list doesn't have. */
export function speciesMatcher(list: Species[]) {
  const bySci = new Map<string, Species>();
  const byName = new Map<string, Species>();
  for (const s of list) {
    if (s.scientificName && !bySci.has(fold(s.scientificName))) bySci.set(fold(s.scientificName), s);
    if (s.name && !byName.has(fold(s.name))) byName.set(fold(s.name), s);
  }
  /** Animals not on the list, by scientific name, named by their old common name. */
  const extra = new Map<string, Species>();
  const match = (scientific: string, common: string): Pick<Observation, 'observationType' | 'scientificName'> => {
    // Casper is how the old apps wrote Ghost: a false trigger.
    if (fold(scientific) === 'casper') return { observationType: 'blank', scientificName: '' };
    const listed = scientific ? bySci.get(fold(scientific)) : byName.get(fold(common));
    if (listed) return { observationType: listed.observationType, scientificName: listed.scientificName };
    const key = scientific || common;
    if (!extra.has(key)) extra.set(key, { name: common || key, scientificName: key, speciesIconURL: '', keyBinding: null, observationType: 'animal' });
    return { observationType: 'animal', scientificName: key };
  };
  return { match, extra: () => [...extra.values()] };
}

export type OldContext = {
  findSite: ReturnType<typeof siteFinder>;
  species: ReturnType<typeof speciesMatcher>;
  /** lab.json `sitePositionDecimals`. */
  decimals?: number;
  /** The zone of camera times that carry no offset: the upload's, else the lab's. */
  timeZone: string;
  /** Camera-local dates kept, inclusive, `YYYY-MM-DD`. */
  from: string;
  to: string;
};

const WALL = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;

const offsets = new Map<string, string>();

/** The zone's offset during one wall-clock hour: one lookup per hour, not per photo. */
function offsetAt(hour: string, timeZone: string): string {
  const key = `${timeZone}|${hour}`;
  let offset = offsets.get(key);
  if (offset === undefined) {
    const wall = Date.parse(`${hour}:00:00Z`);
    // The instant that shows this wall clock in the zone: guess, then correct once for the guess's own offset.
    const guess = formatInZone(wall, timeZone).slice(19);
    const minutes = (t: string) => (t[0] === '-' ? -1 : 1) * (Number(t.slice(1, 3)) * 60 + Number(t.slice(4, 6)));
    offset = formatInZone(wall - minutes(guess) * 60_000, timeZone).slice(19);
    offsets.set(key, offset);
  }
  return offset;
}

/**
 * An old camera time as Next writes one, `YYYY-MM-DDTHH:MM:SS±HH:MM`, with the
 * wall clock the old apps showed. Old files hold the camera's wall clock with
 * no zone, or with the zone the web Uploader added; the oldest end in `Z`, an
 * instant whose wall clock is the upload's zone. Null when it isn't a time.
 */
export function oldTimestamp(text: string, timeZone: string): string | null {
  const m = WALL.exec(text.trim());
  if (!m) return null;
  const [, date, h, min, sec, zone] = m;
  const wall = `${date}T${h}:${min}:${sec}`;
  // Date.parse refuses some impossible times (hour 25) and rolls others over (February 30): a time must read back as written.
  const at = Date.parse(`${wall}Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== wall) return null;
  if (zone === 'Z') return formatInZone(at, timeZone);
  return wall + (zone ?? offsetAt(`${date}T${h}`, timeZone));
}

const coordinate = (v = '') => (v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

/** A deployments.csv row as a Next deployment: the lab's site when the code is one, else rounded as the lab rounds. The flag is false for a code the lab doesn't list. */
function deploymentOf(r: string[], id: string, ctx: OldContext): [Deployment, boolean] {
  const code = (r[DEPLOY_COL.locationId] ?? '').trim();
  const name = (r[DEPLOY_COL.locationName] ?? '').trim();
  const base = { deploymentID: id, deploymentStart: '', deploymentEnd: '' };
  if (isNoLocation(code)) return [{ ...base, locationID: '0000', locationName: '', latitude: '', longitude: '' }, true];
  const lat = coordinate(r[DEPLOY_COL.latitude]);
  const lon = coordinate(r[DEPLOY_COL.longitude]);
  const site = ctx.findSite(code, name, lat, lon);
  if (site) {
    const { locationID, locationName, latitude, longitude, coordinateUncertainty, deploymentGroups } = site;
    return [{ ...base, locationID, locationName, latitude, longitude, coordinateUncertainty, deploymentGroups }, true];
  }
  const d = ctx.decimals;
  const at = (n: number | null) => (n === null ? '' : d === undefined ? String(n) : String(Number(n.toFixed(d))));
  return [
    {
      ...base,
      locationID: code,
      locationName: name,
      latitude: at(lat),
      longitude: at(lon),
      ...(d !== undefined && lat !== null && { coordinateUncertainty: String(UNCERTAINTY[d]) }),
      deploymentGroups: `area:${code.slice(0, 3).toUpperCase()}`,
    },
    false,
  ];
}

/**
 * One upload's rows, added to `into` once all of them converted. `prefix` is
 * the upload's key prefix, `Collections/<uuid>/Uploads/<name>/`, which makes
 * its IDs unique across collections and Next. Photos outside the dates, and
 * with no readable time, are left out with their tags; so are tags with no
 * name at all, which the old Uploader wrote for photos nobody had tagged yet.
 * Returns the deployments whose site the lab doesn't list, and how many
 * photos had no readable time.
 */
export function convertUpload(
  prefix: string,
  files: { deployments: string; media: string; observations: string },
  ctx: OldContext,
  into: PackageRows,
): { unknown: string[]; untimed: number } {
  const deploymentRows = parseCsvRows(files.deployments);
  if (!deploymentRows.length) return { unknown: [], untimed: 0 };
  const upload = prefix.replace(/^Collections\//, '').replace(/\/Uploads\//, '/').replace(/\/$/, '');
  const deployments = new Map<string, Deployment>();
  const unknown = new Set<string>();
  for (const r of deploymentRows) {
    const old = r[DEPLOY_COL.deploymentId] ?? '';
    if (deployments.has(old)) continue;
    const code = (r[DEPLOY_COL.locationId] ?? '').trim();
    const [deployment, listed] = deploymentOf(r, `${upload}/${isNoLocation(code) ? '0000' : code}`, ctx);
    deployments.set(old, deployment);
    if (!listed) unknown.add(deployment.deploymentID);
  }
  const first = deployments.values().next().value!;

  const tags = new Map<string, string[][]>();
  for (const r of parseCsvRows(files.observations)) {
    const id = r[OBS_COL.mediaId] ?? '';
    const list = tags.get(id);
    if (list) list.push(r);
    else tags.set(id, [r]);
  }

  const used = new Set<Deployment>();
  const media: Media[] = [];
  const observations: Observation[] = [];
  let untimed = 0;
  for (const r of parseCsvRows(files.media)) {
    const key = r[MEDIA_COL.mediaId] ?? '';
    const own = tags.get(key) ?? [];
    // Some writers left the photo's time empty and put it on its tags only.
    const written = (r[MEDIA_COL.timestamp] ?? '').trim() || own.map((o) => (o[OBS_COL.timestamp] ?? '').trim()).filter(Boolean).sort()[0] || '';
    const timestamp = oldTimestamp(written, ctx.timeZone);
    if (!timestamp) {
      untimed++;
      continue;
    }
    const date = timestamp.slice(0, 10);
    if (date < ctx.from || date > ctx.to) continue;
    const deployment = deployments.get(r[MEDIA_COL.deploymentId] ?? '') ?? first;
    used.add(deployment);
    if (!deployment.deploymentStart || timestamp < deployment.deploymentStart) deployment.deploymentStart = timestamp;
    if (!deployment.deploymentEnd || timestamp > deployment.deploymentEnd) deployment.deploymentEnd = timestamp;
    const { deploymentID } = deployment;
    const mime = (r[MEDIA_COL.mediaType] ?? '').trim();
    media.push({
      mediaID: key,
      deploymentID,
      timestamp,
      filePath: key,
      filePublic: 'false',
      fileName: (r[MEDIA_COL.fileName] ?? '').trim() || key.slice(key.lastIndexOf('/') + 1),
      fileMediatype: mime || 'image/jpeg',
    });
    let n = 0;
    for (const o of own) {
      const scientific = (o[OBS_COL.scientificName] ?? '').trim();
      const common = commonNameFromComments(o[OBS_COL.comments] ?? '')?.trim() ?? '';
      if (!scientific && !common) continue;
      const named = ctx.species.match(scientific, common);
      const count = (o[OBS_COL.count] ?? '').trim();
      observations.push({
        observationID: `${key}:${n++}`,
        deploymentID,
        mediaID: key,
        eventStart: timestamp,
        eventEnd: timestamp,
        observationLevel: 'media',
        ...named,
        // A tag with no count still saw something.
        count: named.observationType === 'blank' ? '' : count || '1',
        classifiedBy: (o[OBS_COL.classifiedBy] ?? '').trim(),
        classificationTimestamp: (o[OBS_COL.classificationTimestamp] ?? '').trim(),
      });
    }
  }
  for (const d of used) into.deployments.push(d);
  for (const m of media) into.media.push(m);
  for (const o of observations) into.observations.push(o);
  return { unknown: [...unknown], untimed };
}
