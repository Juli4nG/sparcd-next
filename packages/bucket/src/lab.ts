import { parseTable, type Media, type Observation, type PackageRows } from './csv';
import { observationNumber } from './ids';
import { limited } from './limited';
import { readShares } from './package';
import { tagRows, type ShareRecipe } from './rows';
import type { ObservationType, Species } from './settings';
import { S3Error, type Bucket, type LabMember, type Session } from './storage';
import { instant } from './times';

/** The people whose packages this person may read besides their own, and whether the lab tags together. */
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

// A helper writes these files, so only tags the owner could have made are kept: an animal must be
// on the lab's list, or one the owner has tagged already, which keeps work on a species the lab
// renamed or dropped since. Names match ignoring case and outer spaces, and take the owner's spelling.
const TYPES = new Set(['animal', 'human', 'unknown', 'blank']);
const fold = (name: string) => name.trim().toLowerCase();
// By now an animal carries the owner's name for it, or none when the owner doesn't know it.
const usable = (o: Observation) =>
  TYPES.has(o.observationType) && (o.observationType === 'blank' || /^[1-9]\d{0,2}$/.test(o.count ?? '')) && !(o.observationType === 'animal' && !o.scientificName);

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
const tagged = (o: Observation): string => {
  const at = o.classificationTimestamp ?? '';
  return WHEN.test(at) && Number.isFinite(instant(at)) ? at : '';
};
/** The time of the rows' last edit; a time that isn't one counts as the earliest. */
const lastTagged = (rows: Observation[]): string =>
  rows.map(tagged).reduce((last, at) => (at && (!last || instant(at) > instant(last)) ? at : last), '');
const ms = (at: string) => (at ? instant(at) : 0);

/** One helper's file: which uploads its photos are in, and which of them a row's deploymentID means. */
type TagsFile = { key: string; code: string; lab: boolean; uploads: string[]; uploadOf: (deploymentID: string) => string | undefined };

const CODE = '([a-z][a-z0-9]{1,19})';

async function shareFiles(bucket: Bucket, share: ShareRecipe): Promise<TagsFile[]> {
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

async function labFiles(bucket: Bucket, deploymentID?: string): Promise<TagsFile[]> {
  return (await bucket.listKeys(deploymentID ? `tags/${deploymentID}/` : 'tags/')).flatMap((key) => {
    const [, upload, code] = LAB_FILE.exec(key) ?? [];
    return upload ? [{ key, code, lab: true, uploads: [upload], uploadOf: (id: string) => (id === upload ? upload : undefined) }] : [];
  });
}

/** The drop boxes of the owner's shares, oldest share first. Only the owner and an admin may read them. */
async function dropBoxes(bucket: Bucket, deploymentID?: string): Promise<TagsFile[]> {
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
 * photo not in that upload are skipped, and so is a file that doesn't parse or
 * holds more than 20 rows per photo of the upload. For a photo one helper
 * tagged in several files, the later share wins, and lab tagging wins over a
 * share unless the share's tags are newer. Helpers come by code.
 */
export async function helperObservations(
  bucket: Bucket,
  media: Media[],
  species: Species[],
  observations: Observation[],
  deploymentID?: string,
): Promise<HelperTags[]> {
  const animals = new Map<string, string>();
  for (const o of observations) if (o.observationType === 'animal' && o.scientificName?.trim()) animals.set(fold(o.scientificName), o.scientificName.trim());
  // The lab's spelling wins over an older one in the owner's rows.
  for (const s of species) if (s.observationType === 'animal') animals.set(fold(s.scientificName), s.scientificName);
  const photos = new Map(media.map((m) => [m.mediaID, m]));
  const photosIn = new Map<string, number>();
  for (const m of media) photosIn.set(m.deploymentID, (photosIn.get(m.deploymentID) ?? 0) + 1);
  const [shared, lab] = await Promise.all([dropBoxes(bucket, deploymentID), labFiles(bucket, deploymentID)]);
  const read = await limited([...shared, ...lab], DOWNLOADS, async (file) => {
    const text = (await bucket.getText(file.key)) ?? '';
    const size = file.uploads.reduce((n, id) => n + (photosIn.get(id) ?? 0), 0);
    // Lines are counted before parsing: 5 MiB of tiny rows would otherwise build millions of row objects.
    if (lines(text) > MAX_ROWS_PER_PHOTO * size + 1) return { file, rows: [] };
    try {
      const rows = parseTable('observations', text).map((o) => ({
        ...o,
        scientificName: o.observationType === 'animal' ? (animals.get(fold(o.scientificName ?? '')) ?? '') : o.observationType === 'human' ? (o.scientificName ?? '').trim() : '',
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
      const at = lastTagged(given);
      if (before && file.lab && ms(at) < ms(lastTagged(before))) continue;
      const kept = tidy(given.sort((a, b) => observationNumber(a.observationID) - observationNumber(b.observationID)));
      const tags = kept.map((o) => ({ observationType: o.observationType as ObservationType, scientificName: o.scientificName, count: Number(o.count) || 1 }));
      // Only an event in the owner's own upload means anything to the owner.
      const event = (o: Observation) => (file.lab && o.eventID?.startsWith(`${photo.deploymentID}-`) ? o.eventID : '');
      theirs.set(mediaID, tagRows(photo, tags, file.code, { timestamp: at }).map((row, i) => ({ ...row, eventID: event(kept[i]) })));
    }
  }
  return [...helpers].sort(([a], [b]) => a.localeCompare(b)).map(([code, theirs]) => ({ code, observations: [...theirs.values()].flat() }));
}

/**
 * The package's observations with helpers' included (FORMAT.md, Reading tags
 * with helpers' included): the owner's rows win photo by photo, then the helper
 * who tagged it last.
 */
export function withHelperTags(rows: PackageRows, helpers: HelperTags[]): Observation[] {
  const own = new Set(rows.observations.map((o) => o.mediaID));
  const best = new Map<string, Observation[]>();
  for (const { observations } of helpers) {
    for (const [mediaID, theirs] of byPhoto(observations)) {
      if (own.has(mediaID)) continue;
      const before = best.get(mediaID);
      if (!before || ms(lastTagged(theirs)) > ms(lastTagged(before))) best.set(mediaID, theirs);
    }
  }
  return [...rows.observations, ...[...best.values()].flat()];
}
