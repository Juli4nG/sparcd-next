import { parseTable, readShares, type Bucket, type Media, type Observation } from '@sparcd/bucket';
import { tagsFromRows, type PhotoTag } from './tags';

/** One helper's tags on the owner's photos, by mediaID, ready to adopt: each carries the helper's code as `by`. */
export type Helper = { code: string; tags: Map<string, PhotoTag[]> };

// A helper writes these files, so only tags the owner could have made are kept.
const TYPES = new Set(['animal', 'human', 'unknown', 'blank']);
const usable = (o: Observation) => TYPES.has(o.observationType) && (o.observationType === 'blank' || /^[1-9]\d{0,2}$/.test(o.count ?? ''));

/**
 * Tags helpers sent back for the owner's shares, by the owner's deploymentID.
 * Every share counts, ended ones too, so finished work stays. A tag is credited
 * to the code in its file's name, never the file's own classifiedBy; rows for a
 * photo not in that upload are skipped, and so is a file that doesn't parse.
 * When an upload was shared more than once, the later share wins for a photo both cover.
 */
export async function readHelpers(bucket: Bucket, media: Media[], deploymentID?: string): Promise<Map<string, Helper[]>> {
  const uploadOf = new Map(media.map((m) => [m.mediaID, m.deploymentID]));
  const shares = (await readShares(bucket)).filter((s) => !deploymentID || s.deploymentIDs.includes(deploymentID));
  const files = await Promise.all(
    shares.map(async (share) => {
      const name = new RegExp(`^shared/${share.id}/tags/([a-z][a-z0-9]{1,19})\\.csv$`);
      const keys = (await bucket.listKeys(`shared/${share.id}/tags/`)).filter((k) => name.test(k));
      return Promise.all(
        keys.map(async (key) => {
          let rows: Observation[];
          try {
            rows = parseTable('observations', (await bucket.getText(key)) ?? '');
          } catch {
            return [];
          }
          // The share numbers its uploads `<share id>-<n>`; the owner's own ID is recipe.deploymentIDs[n-1].
          const ownRows = rows.flatMap((o) => {
            const n = o.deploymentID.startsWith(`${share.id}-`) ? Number(o.deploymentID.slice(share.id.length + 1)) : NaN;
            const upload = Number.isInteger(n) && n > 0 ? share.deploymentIDs[n - 1] : undefined;
            return upload && uploadOf.get(o.mediaID) === upload && usable(o) ? [o] : [];
          });
          return [{ code: name.exec(key)![1], rows: ownRows }];
        }),
      );
    }),
  );

  const byUpload = new Map<string, Map<string, Map<string, PhotoTag[]>>>();
  for (const { code, rows } of files.flat(2)) {
    for (const [mediaID, tags] of tagsFromRows(rows)) {
      const upload = uploadOf.get(mediaID)!;
      const helpers = byUpload.get(upload) ?? byUpload.set(upload, new Map()).get(upload)!;
      const mine = helpers.get(code) ?? helpers.set(code, new Map()).get(code)!;
      mine.set(mediaID, tags.map(({ eventID: _, ...t }) => ({ ...t, by: code })));
    }
  }
  return new Map(
    [...byUpload].map(([upload, helpers]) => [upload, [...helpers].sort(([a], [b]) => a.localeCompare(b)).map(([code, tags]) => ({ code, tags }))]),
  );
}
