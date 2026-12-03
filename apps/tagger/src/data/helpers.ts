import { helperObservations, type Bucket, type Media, type Observation, type Species } from '@sparcd/bucket';
import { tagsFromRows, type PhotoTag } from './tags';

/** One helper's tags on the owner's photos, by mediaID, ready to adopt: each carries the helper's code as `by`. */
export type Helper = { code: string; tags: Map<string, PhotoTag[]> };

/**
 * What one helper did on an upload, for Home: the owner's own tags win, so only
 * photos the owner hasn't tagged are waiting, and the line says why the numbers differ.
 * `stored` is the owner's tags on a photo; those taken from the helper carry their code.
 */
export function helperNote({ code, tags }: Helper, stored: (mediaID: string) => PhotoTag[] | undefined): string {
  const n = tags.size;
  const own = [...tags.keys()].map(stored).filter((list) => list?.length);
  const waiting = n - own.length;
  const used = own.filter((list) => list!.some((t) => t.by === code)).length;
  const already = own.length - used;
  const done = `${code} tagged ${n.toLocaleString()}`;
  if (waiting === n) return `${done}, all waiting for you`;
  if (used === n) return `${done}, and you used them all`;
  if (already === n) return `${done}, all of them you'd tagged already`;
  const parts = [
    waiting && `${waiting.toLocaleString()} waiting for you`,
    used && `${used.toLocaleString()} you used`,
    already && `${already.toLocaleString()} you'd tagged already`,
  ];
  return `${done}: ${parts.filter(Boolean).join(', ')}`;
}

/** Tags helpers made on the owner's photos, by the owner's deploymentID (see helperObservations). */
export async function readHelpers(
  bucket: Bucket,
  media: Media[],
  species: Species[],
  observations: Observation[],
  deploymentID?: string,
): Promise<Map<string, Helper[]>> {
  const byUpload = new Map<string, Helper[]>();
  for (const helper of await helperObservations(bucket, media, species, observations, deploymentID)) {
    const rows = new Map<string, Observation[]>();
    for (const o of helper.observations) (rows.get(o.deploymentID) ?? rows.set(o.deploymentID, []).get(o.deploymentID)!).push(o);
    for (const [upload, theirs] of rows) {
      const tags = new Map([...tagsFromRows(theirs)].map(([id, list]) => [id, list.map((t) => ({ ...t, by: helper.code }))]));
      byUpload.set(upload, [...(byUpload.get(upload) ?? []), { code: helper.code, tags }]);
    }
  }
  return byUpload;
}
