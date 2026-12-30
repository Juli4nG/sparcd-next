import { parseTable, serializeTable, type Media, type Observation, type PackageRows } from './csv';
import { labTagsKey, observationNumber } from './ids';
import { limited } from './limited';
import { exclusive, readShares } from './package';
import { replaceObservations, tagRows, type ShareRecipe } from './rows';
import type { ObservationType, Species } from './settings';
import { S3Error, type Bucket, type LabMember, type Reads, type Session } from './storage';
import { instant } from './times';

/** The people whose packages this person may read besides their own, and whether they may tag those uploads. */
export async function readLab(session: Session): Promise<{ tagging: boolean; people: LabMember[] }> {
  const res = await session.gate('/-/lab');
  // Without a gate, or with one from before lab tagging, everyone works alone.
  if (res.status === 404) return { tagging: false, people: [] };
  if (!res.ok) throw new S3Error(res.status, `/-/lab ${res.status}`);
  const lab = (await res.json()) as { tagging: boolean; people: { code: string; name: string; bucket: string }[] };
  return { tagging: lab.tagging, people: lab.people.map((p) => ({ ...p, bucket: session.bucket.other(p.bucket) })) };
}

/** One helper's usable rows on an owner's photos, with the owner's deploymentIDs and `classifiedBy` the helper's code. */
export type HelperTags = { code: string; observations: Observation[] };

// A helper writes these files, so only tags the owner could have made are kept: a share's animal must be
// on the lab's list, or one the owner has tagged already. Lab tags keep one that is on neither under the name
// it was given: people tag from the lab's list, so the lab has renamed or dropped it since. Names match
// ignoring case and outer spaces, and take the owner's spelling.
const TYPES = new Set(['animal', 'human', 'unknown', 'blank']);
const fold = (name: string) => name.trim().toLowerCase();
// By now an animal carries the name it counts under, or none when it isn't kept.
const usable = (o: Observation) =>
  TYPES.has(o.observationType) && (o.observationType === 'blank' || /^[1-9]\d{0,3}$/.test(o.count ?? '')) && !(o.observationType === 'animal' && !o.scientificName);

const MAX_TAGS = 10;
const MAX_ROWS_PER_PHOTO = 20;
const DOWNLOADS = 4;

/** Each species once, the first kept; Nothing only when it's alone; at most 10. */
function tidy(rows: Observation[]): Observation[] {
  const seen = new Set<string>();
  const once = rows.filter((o) => {
    const key = o.scientificName || o.observationType;
    return !seen.has(key) && seen.add(key);
  });
  const real = once.filter((o) => o.observationType !== 'blank');
  return (real.length ? real : once).slice(0, MAX_TAGS);
}

function lines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

function byPhoto(rows: Observation[]): Map<string, Observation[]> {
  const photos = new Map<string, Observation[]>();
  for (const o of rows) {
    const list = photos.get(o.mediaID);
    if (list) list.push(o);
    else photos.set(o.mediaID, [o]);
  }
  return photos;
}

const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;
const isTime = (at = '') => WHEN.test(at) && Number.isFinite(instant(at));
/** When one helper last tagged a photo. A time in the future, or none, counts as the oldest. */
const lastTagged = (rows: Observation[]): number =>
  rows.reduce((last, { classificationTimestamp: at }) => {
    const t = isTime(at) ? instant(at!) : 0;
    return t > last && t <= Date.now() ? t : last;
  }, 0);

/** One helper's file: which uploads its photos are in, and which of them a row's deploymentID means. */
type TagsFile = { key: string; code: string; lab: boolean; uploads: string[]; uploadOf: (deploymentID: string) => string | undefined };

const byCode = (a: string, b: string) => (a < b ? -1 : 1);

const CODE = '([a-z][a-z0-9]{1,19})';

async function shareFiles(bucket: Reads, share: ShareRecipe): Promise<TagsFile[]> {
  const name = new RegExp(`^shared/${share.id}/tags/${CODE}\\.csv$`);
  // The share numbers its uploads `<share id>-<n>`; the owner's own ID is recipe.deploymentIDs[n-1].
  const uploadOf = (id: string) => {
    const n = id.startsWith(`${share.id}-`) ? Number(id.slice(share.id.length + 1)) : NaN;
    return Number.isInteger(n) && n > 0 ? share.deploymentIDs[n - 1] : undefined;
  };
  return (await bucket.listKeys(`shared/${share.id}/tags/`))
    .filter((k) => name.test(k))
    .map((key) => ({ key, code: name.exec(key)![1], lab: false, uploads: share.deploymentIDs, uploadOf }));
}

const LAB_FILE = new RegExp(`^tags/([^/]+)/${CODE}\\.csv$`);

async function labFiles(bucket: Reads, deploymentID?: string): Promise<TagsFile[]> {
  return (await bucket.listKeys(deploymentID ? `tags/${deploymentID}/` : 'tags/')).flatMap((key) => {
    const [, upload, code] = LAB_FILE.exec(key) ?? [];
    return upload ? [{ key, code, lab: true, uploads: [upload], uploadOf: (id: string) => (id === upload ? upload : undefined) }] : [];
  });
}

/** The drop boxes of the owner's shares, oldest share first. Only the owner and an admin may read them. */
async function dropBoxes(bucket: Reads, deploymentID?: string): Promise<TagsFile[]> {
  try {
    const shares = (await readShares(bucket)).filter((s) => !deploymentID || s.deploymentIDs.includes(deploymentID));
    return (await Promise.all(shares.map((s) => shareFiles(bucket, s)))).flat();
  } catch (err) {
    if (err instanceof S3Error && err.status === 403) return [];
    throw err;
  }
}

/**
 * Helpers' tags on the photos in `media`, from lab tagging and from shares
 * (FORMAT.md, Lab tagging). `observations` are the owner's own rows, whose
 * species names count as known. Rows on photos the owner has tagged are kept:
 * the caller decides what they mean.
 *
 * Every share counts, ended ones too, so finished work stays. A tag is credited
 * to the code in its file's name, never the file's own classifiedBy; rows for a
 * photo not in that upload are skipped, and so is a file the gate refuses, one
 * that doesn't parse or one that holds more than 20 rows per photo of the
 * upload. Only a row's type, species, count and time come from the file; the
 * rest is rebuilt from the owner's photo. For a photo one helper tagged in
 * several files, the later share wins, and lab tagging wins over a share unless
 * the share's tags are newer. Helpers come by code. Only the owner and an admin
 * may read shares; anyone else passes `shares` false. `reader` is the code of
 * whoever reads: the gate gives them their own lab tags whole even where they
 * now see fewer of the photos, so that file has no limit on rows.
 */
export async function helperObservations(
  bucket: Reads,
  media: Media[],
  species: Species[],
  observations: Observation[],
  deploymentID?: string,
  shares = true,
  reader?: string,
): Promise<HelperTags[]> {
  if (!media.length) return [];
  const [shared, lab] = await Promise.all([shares ? dropBoxes(bucket, deploymentID) : [], labFiles(bucket, deploymentID)]);
  // Most people have no helpers, and a big package's photos take a while to go through.
  if (!shared.length && !lab.length) return [];
  const animals = new Map<string, string>();
  for (const o of observations) if (o.observationType === 'animal' && o.scientificName?.trim()) animals.set(fold(o.scientificName), o.scientificName.trim());
  // The lab's spelling wins over an older one in the owner's rows.
  for (const s of species) if (s.observationType === 'animal') animals.set(fold(s.scientificName), s.scientificName);
  const photos = new Map(media.map((m) => [m.mediaID, m]));
  const photosIn = new Map<string, number>();
  for (const m of media) photosIn.set(m.deploymentID, (photosIn.get(m.deploymentID) ?? 0) + 1);
  const read = await limited([...shared, ...lab], DOWNLOADS, async (file) => {
    let text: string;
    try {
      text = (await bucket.getCached(file.key, (t) => t)) ?? '';
    } catch (err) {
      // The gate refuses someone else's file it can't filter (GATE.md, Lab tagging); the other helpers' still count.
      if (err instanceof S3Error && err.status === 403) return { file, rows: [] };
      throw err;
    }
    const size = file.uploads.reduce((n, id) => n + (photosIn.get(id) ?? 0), 0);
    // Lines are counted before parsing: 5 MiB of tiny rows would otherwise build millions of row objects.
    if (!(file.lab && file.code === reader) && lines(text) > MAX_ROWS_PER_PHOTO * size + 1) return { file, rows: [] };
    try {
      const rows = parseTable('observations', text).map((o) => ({
        ...o,
        scientificName: o.observationType === 'animal' ? (animals.get(fold(o.scientificName ?? '')) ?? (file.lab ? (o.scientificName ?? '').trim() : '')) : o.observationType === 'human' ? (o.scientificName ?? '').trim() : '',
      }));
      return {
        file,
        rows: rows.filter((o) => {
          const upload = file.uploadOf(o.deploymentID);
          return upload && photos.get(o.mediaID)?.deploymentID === upload && usable(o);
        }),
      };
    } catch {
      return { file, rows: [] };
    }
  });

  const helpers = new Map<string, Map<string, Observation[]>>();
  for (const { file, rows } of read) {
    for (const [mediaID, given] of byPhoto(rows)) {
      const photo = photos.get(mediaID)!;
      const theirs = helpers.get(file.code) ?? helpers.set(file.code, new Map()).get(file.code)!;
      const before = theirs.get(mediaID);
      if (before && file.lab && lastTagged(given) < lastTagged(before)) continue;
      const kept = tidy(given.sort((a, b) => observationNumber(a.observationID) - observationNumber(b.observationID)));
      const tags = kept.map((o) => ({ observationType: o.observationType as ObservationType, scientificName: o.scientificName, count: Number(o.count) || 1 }));
      const times = kept.map((o) => (isTime(o.classificationTimestamp) ? o.classificationTimestamp : ''));
      theirs.set(mediaID, tagRows(photo, tags, file.code).map((row, i) => ({ ...row, classificationTimestamp: times[i] })));
    }
  }
  return [...helpers].sort(([a], [b]) => byCode(a, b)).map(([code, theirs]) => ({ code, observations: [...theirs.values()].flat() }));
}

/**
 * The package's observations with helpers' included (FORMAT.md, Reading tags
 * with helpers' included): the owner's rows win photo by photo, then the helper
 * who tagged it last, then the code that sorts first.
 */
export function withHelperTags(rows: PackageRows, helpers: HelperTags[]): Observation[] {
  const own = new Set(rows.observations.map((o) => o.mediaID));
  const best = new Map<string, Observation[]>();
  for (const { observations } of [...helpers].sort((a, b) => byCode(a.code, b.code))) {
    for (const [mediaID, theirs] of byPhoto(observations)) {
      if (own.has(mediaID)) continue;
      const before = best.get(mediaID);
      if (!before || lastTagged(theirs) > lastTagged(before)) best.set(mediaID, theirs);
    }
  }
  return [...rows.observations, ...[...best.values()].flat()];
}

/** Photos the owner or any helper tagged Human: never for anyone else to see, whoever's tags win. */
export const humanPhotos = (...sets: Observation[][]): Set<string> =>
  new Set(sets.flatMap((rows) => rows.filter((o) => o.observationType === 'human').map((o) => o.mediaID)));

const SAVE_ATTEMPTS = 5;

/**
 * Replaces one person's tags on the photos in `mediaIDs`, in their own tags
 * file in the owner's bucket. Their rows on other photos are kept as stored, so
 * two tabs or computers don't undo each other: a save that lost the race reads
 * the file again. `leave` gets the stored rows at each try, and names the photos to leave as they are.
 */
export function saveLabTags(
  bucket: Bucket,
  deploymentID: string,
  code: string,
  mediaIDs: string[],
  rows: Observation[],
  leave: (stored: Observation[]) => Set<string> = () => new Set(),
): Promise<void> {
  const key = labTagsKey(deploymentID, code);
  return exclusive(bucket, async () => {
    for (let attempt = 1; attempt <= SAVE_ATTEMPTS; attempt++) {
      const stored = await bucket.getTagged(key);
      const current = stored ? parseTable('observations', stored.text) : [];
      const left = leave(current);
      const ids = mediaIDs.filter((id) => !left.has(id));
      if (!ids.length) return;
      const merged = replaceObservations(current, ids, rows.filter((r) => !left.has(r.mediaID)));
      if (await bucket.putTextIf(key, serializeTable('observations', merged), stored?.etag ?? null)) return;
    }
    throw new S3Error(412, `${key} kept changing`);
  });
}
