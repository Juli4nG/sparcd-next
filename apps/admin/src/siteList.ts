import { isLocationId, parseCsv, toCsv } from '@sparcd/bucket';

const COLUMNS = ['locationID', 'locationName', 'latitude', 'longitude', 'deploymentGroups'];

export type SiteRow = Record<string, string>;
/** The exact list with every column it has, in the file's order. */
export type SiteList = { columns: string[]; rows: SiteRow[] };
export type SiteForm = { locationID: string; locationName: string; latitude: string; longitude: string; range: string };

export function readSites(text: string | null): SiteList {
  if (!text?.trim()) return { columns: COLUMNS, rows: [] };
  // A row after the last one, so a list with no sites still says which columns it has.
  const columns = Object.keys(parseCsv(`${text.trimEnd()}\n,`)[0]);
  return { columns, rows: parseCsv(text) };
}

export const writeSites = ({ columns, rows }: SiteList): string => toCsv(columns, rows);

const pairs = (groups: string) => groups.split('|').map((g) => g.trim()).filter(Boolean);
const AREA = /^area:\s*/i;

export const rangeOf = (groups = ''): string => pairs(groups).find((g) => AREA.test(g))?.replace(AREA, '') ?? '';

/** The lab's areas, A to Z. */
export const rangesOf = ({ rows }: SiteList): string[] => [...new Set(rows.map((r) => rangeOf(r.deploymentGroups)).filter(Boolean))].sort();

/** A new area's name, or the area already on the list that it is apart from case and spaces. */
export function sameRange(ranges: string[], typed: string): string {
  const key = (name: string) => name.replace(/\s+/g, '').toLowerCase();
  return ranges.find((r) => key(r) === key(typed)) ?? typed.trim();
}

/** The groups with this range; any other group stays. */
export function withRange(groups: string, range: string): string {
  if (rangeOf(groups) === range) return groups;
  return [...(range ? [`area:${range}`] : []), ...pairs(groups).filter((g) => !AREA.test(g))].join(' | ');
}

export const formOf = (row: SiteRow): SiteForm => ({
  locationID: row.locationID.trim(),
  locationName: row.locationName.trim(),
  latitude: row.latitude.trim(),
  longitude: row.longitude.trim(),
  range: rangeOf(row.deploymentGroups),
});

/** `creek-bend` from "Creek Bend". */
export const siteId = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');

const inRange = (text: string, limit: number) => /^-?\d+(\.\d+)?$/.test(text) && Math.abs(Number(text)) <= limit;

/** "31.84213, -110.61942", as a map app copies a position. */
export function splitPosition(text: string): { latitude: string; longitude: string } | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  return m && { latitude: m[1], longitude: m[2] };
}

/** What stops this site being saved, or null. `editing` is the ID of the site being changed. */
export function siteProblem({ rows }: SiteList, next: SiteForm, editing?: string): string | null {
  if (!next.locationName) return 'Give the site a name.';
  if (editing === undefined) {
    if (!isLocationId(next.locationID)) return 'The Site ID uses lowercase letters, digits and single hyphens, such as creek-bend.';
    if (rows.some((r) => r.locationID.trim() === next.locationID)) return `The Site ID ${next.locationID} is already on the list.`;
  }
  const before = rows.find((r) => r.locationID.trim() === editing);
  if (before?.locationName.trim() !== next.locationName && rows.some((r) => r !== before && r.locationName.trim().toLowerCase() === next.locationName.toLowerCase()))
    return `${next.locationName} is already on the list.`;
  if (!inRange(next.latitude, 90)) return 'Latitude is a number from -90 to 90, such as 31.84213.';
  if (!inRange(next.longitude, 180)) return 'Longitude is a number from -180 to 180, such as -110.61942.';
  if (next.range.includes('|')) return "The range can't contain the | sign.";
  return null;
}

export function putSite(list: SiteList, next: SiteForm, editing?: string): SiteList {
  const { range, ...fields } = next;
  // Values that only differ by the spaces around them stay as the file has them.
  const merge = (row: SiteRow): SiteRow => ({
    ...row,
    ...Object.fromEntries(Object.entries(fields).filter(([k, v]) => (row[k] ?? '').trim() !== v)),
    deploymentGroups: withRange(row.deploymentGroups ?? '', range),
  });
  const columns = list.columns.includes('deploymentGroups') || !range ? list.columns : [...list.columns, 'deploymentGroups'];
  const rows = editing === undefined ? [...list.rows, merge({})] : list.rows.map((r) => (r.locationID.trim() === editing ? merge(r) : r));
  return { columns, rows };
}

export const removeSite = (list: SiteList, locationID: string): SiteList => ({
  ...list,
  rows: list.rows.filter((r) => r.locationID.trim() !== locationID),
});
