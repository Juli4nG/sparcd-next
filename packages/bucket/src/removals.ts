import type { PackageRows } from './csv';
import { readPackageCached } from './package';
import type { Bucket, Reads } from './storage';

/** Where an owner's removed uploads are recorded, by the gate alone (FORMAT.md, Removed uploads). */
export const REMOVALS = 'removals.json';

/** One admin's change to an upload: taken out (`removed`) or brought back. Events are only ever added. */
export type Removal = { deploymentID: string; removed: boolean; by: string; at: string };

const parseRemovals = (text: string): Removal[] => (JSON.parse(text) as { events: Removal[] }).events;

/** Every event, oldest first; none when no upload was ever removed. */
export const readRemovals = async (bucket: Pick<Reads, 'getCached'>): Promise<Removal[]> => (await bucket.getCached(REMOVALS, parseRemovals)) ?? [];

/** The uploads taken out now, each with the event that took it out: the latest event of each upload decides. */
export function removedUploads(events: Removal[]): Map<string, Removal> {
  const latest = new Map<string, Removal>();
  for (const e of events) latest.set(e.deploymentID, e);
  return new Map([...latest].filter(([, e]) => e.removed));
}

/** The rows without the uploads in `removed`, their photos and tags. */
export function withoutRemoved(rows: PackageRows, removed: ReadonlySet<string> | ReadonlyMap<string, unknown>): PackageRows {
  if (!removed.size) return rows;
  return {
    deployments: rows.deployments.filter((d) => !removed.has(d.deploymentID)),
    media: rows.media.filter((m) => !removed.has(m.deploymentID)),
    observations: rows.observations.filter((o) => !removed.has(o.deploymentID)),
  };
}

/**
 * The package as people see it: without removed uploads. Its owner and an admin read `removals.json` and leave them out
 * here; anyone else gets a deployments.csv from the gate that has none of them (GATE.md, Removed uploads), so
 * `readsRemovals` is false for them. Writes start from the stored rows, never these.
 */
export async function readPackageShown(bucket: Bucket, readsRemovals: boolean): Promise<PackageRows> {
  const [rows, events] = await Promise.all([readPackageCached(bucket), readsRemovals ? readRemovals(bucket) : []]);
  return withoutRemoved(rows, removedUploads(events));
}
