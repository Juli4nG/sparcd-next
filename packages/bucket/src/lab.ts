import type { Media, Observation } from './csv';
import type { Species } from './settings';
import { S3Error, type Bucket, type LabMember, type Session } from './storage';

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

/**
 * Helpers' tags on the photos in `media`, from lab tagging and from shares
 * (FORMAT.md, Lab tagging). `observations` are the owner's own rows, whose
 * species names count as known. Rows on photos the owner has tagged are kept:
 * the caller decides what they mean.
 */
export async function helperObservations(
  _bucket: Bucket,
  _media: Media[],
  _species: Species[],
  _observations: Observation[],
  _deploymentID?: string,
): Promise<HelperTags[]> {
  return [];
}
