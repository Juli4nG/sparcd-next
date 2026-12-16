import type { Person } from './gate';
import { rangeOf, readSites } from './siteList';

/** One of the lab's areas: a Range or area on the Sites page, with how many sites have it. */
export type Area = { name: string; sites: number };

/** The lab's areas from its exact site list, by name. */
export function labAreas(sitesText: string | null): Area[] {
  const count = new Map<string, number>();
  for (const row of readSites(sitesText).rows) {
    const name = rangeOf(row.deploymentGroups);
    if (name) count.set(name, (count.get(name) ?? 0) + 1);
  }
  return [...count].map(([name, sites]) => ({ name, sites })).sort((a, b) => a.name.localeCompare(b.name));
}

const list = (names: string[]) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** One line on what a person may do, for their row on People. */
export function accessSummary(p: Person): string {
  if (p.admin) return 'Sees and tags everything';
  const upload = p.canUpload ? 'Uploads photos' : 'No uploading';
  if (!p.areas.length) return `${upload} · Sees their own`;
  return `${upload} · ${p.areaAccess === 'tag' ? 'Sees and tags' : 'Sees'} ${list(p.areas)}`;
}
