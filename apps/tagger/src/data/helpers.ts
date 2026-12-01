import { parseTable, readShares, type Bucket, type Media, type Observation, type Species } from '@sparcd/bucket';
import { tagsFromRows, type PhotoTag } from './tags';

/** One helper's tags on the owner's photos, by mediaID, ready to adopt: each carries the helper's code as `by`. */
export type Helper = { code: string; tags: Map<string, PhotoTag[]> };

// A helper writes these files, so only tags the owner could have made are kept: an animal must be
// on the lab's list, or one the owner has tagged already, which keeps work on a species the lab
// renamed or dropped since. Names match ignoring case and outer spaces, and take the owner's spelling.
const TYPES = new Set(['animal', 'human', 'unknown', 'blank']);
const fold = (name: string) => name.trim().toLowerCase();
// By now an animal carries the owner's name for it, or none when the owner doesn't know it.
const usable = (o: Observation) =>
  TYPES.has(o.observationType) && (o.observationType === 'blank' || /^[1-9]\d{0,2}$/.test(o.count ?? '')) && !(o.observationType === 'animal' && !o.scientificName);
/**
 * What one helper did on an upload, for Home: the owner's own tags win, so only
 * photos the owner hasn't tagged are waiting, and the line says why the numbers differ.
 */
export function helperNote({ code, tags }: Helper, untagged: (mediaID: string) => boolean): string {
  const n = tags.size;
  const waiting = [...tags.keys()].filter(untagged).length;
  const done = `${code} tagged ${n.toLocaleString()}`;
  if (waiting === n) return `${done}, all waiting for you`;
  if (!waiting) return `${done}, all of them you'd tagged already`;
  return `${done}: ${waiting.toLocaleString()} waiting for you, ${(n - waiting).toLocaleString()} you'd tagged already`;
}

const MAX_TAGS = 10;
const MAX_ROWS_PER_PHOTO = 20;
const DOWNLOADS = 4;

/** Each species once, the first kept; Nothing only when it's alone; at most 10. */
function tidy(tags: PhotoTag[]): PhotoTag[] {
  const seen = new Set<string>();
  const once = tags.filter((t) => !seen.has(t.key) && seen.add(t.key));
  const real = once.filter((t) => t.observationType !== 'blank');
  return (real.length ? real : once).slice(0, MAX_TAGS);
}

function lines(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** `job` on every item, at most `limit` at a time, results in the items' order. */
async function limited<T, R>(items: T[], limit: number, job: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await job(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * Tags helpers sent back for the owner's shares, by the owner's deploymentID, keeping animals on the
 * lab's `species` list or among the owner's own `observations`.
 * Every share counts, ended ones too, so finished work stays. A tag is credited
 * to the code in its file's name, never the file's own classifiedBy; rows for a
 * photo not in that upload are skipped, and so is a file that doesn't parse or
 * holds more than 20 rows per photo of the upload.
 * When an upload was shared more than once, the later share wins for a photo both cover.
 */
export async function readHelpers(
  bucket: Bucket,
  media: Media[],
  species: Species[],
  observations: Observation[],
  deploymentID?: string,
): Promise<Map<string, Helper[]>> {
  const animals = new Map<string, string>();
  for (const o of observations) if (o.observationType === 'animal' && o.scientificName?.trim()) animals.set(fold(o.scientificName), o.scientificName.trim());
  // The lab's spelling wins over an older one in the owner's rows.
  for (const s of species) if (s.observationType === 'animal') animals.set(fold(s.scientificName), s.scientificName);
  const uploadOf = new Map(media.map((m) => [m.mediaID, m.deploymentID]));
  const photosIn = new Map<string, number>();
  for (const m of media) photosIn.set(m.deploymentID, (photosIn.get(m.deploymentID) ?? 0) + 1);
  const shares = (await readShares(bucket)).filter((s) => !deploymentID || s.deploymentIDs.includes(deploymentID));
  const listed = await Promise.all(
    shares.map(async (share) => {
      const name = new RegExp(`^shared/${share.id}/tags/([a-z][a-z0-9]{1,19})\\.csv$`);
      const keys = (await bucket.listKeys(`shared/${share.id}/tags/`)).filter((k) => name.test(k));
      return keys.map((key) => ({ share, key, code: name.exec(key)![1] }));
    }),
  );
  const files = await limited(listed.flat(), DOWNLOADS, async ({ share, key, code }) => {
    const text = (await bucket.getText(key)) ?? '';
    const photos = share.deploymentIDs.reduce((n, id) => n + (photosIn.get(id) ?? 0), 0);
    // Lines are counted before parsing: 5 MiB of tiny rows would otherwise build millions of row objects.
    if (lines(text) > MAX_ROWS_PER_PHOTO * photos + 1) return { code, rows: [] };
    let rows: Observation[];
    try {
      rows = parseTable('observations', text).map((o) => ({
        ...o,
        scientificName: o.observationType === 'animal' ? (animals.get(fold(o.scientificName ?? '')) ?? '') : (o.scientificName ?? '').trim(),
      }));
    } catch {
      return { code, rows: [] };
    }
    // The share numbers its uploads `<share id>-<n>`; the owner's own ID is recipe.deploymentIDs[n-1].
    const ownRows = rows.filter((o) => {
      const n = o.deploymentID.startsWith(`${share.id}-`) ? Number(o.deploymentID.slice(share.id.length + 1)) : NaN;
      const upload = Number.isInteger(n) && n > 0 ? share.deploymentIDs[n - 1] : undefined;
      return upload && uploadOf.get(o.mediaID) === upload && usable(o);
    });
    return { code, rows: ownRows };
  });

  const byUpload = new Map<string, Map<string, Map<string, PhotoTag[]>>>();
  for (const { code, rows } of files) {
    for (const [mediaID, tags] of tagsFromRows(rows)) {
      const upload = uploadOf.get(mediaID)!;
      const helpers = byUpload.get(upload) ?? byUpload.set(upload, new Map()).get(upload)!;
      const mine = helpers.get(code) ?? helpers.set(code, new Map()).get(code)!;
      mine.set(mediaID, tidy(tags).map(({ eventID: _, ...t }) => ({ ...t, by: code })));
    }
  }
  return new Map(
    [...byUpload].map(([upload, helpers]) => [upload, [...helpers].sort(([a], [b]) => a.localeCompare(b)).map(([code, tags]) => ({ code, tags }))]),
  );
}
