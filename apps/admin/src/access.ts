import type { Access, Person } from './gate';
import { rangeOf, readSites } from './siteList';

/** What a person is in the lab, from what their record lets them do (GATE.md, People and buckets). */
export type Kind = 'volunteer' | 'tagger' | 'partner';

export const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: 'volunteer', label: 'Volunteer', hint: "Uploads photos and tags their own. Also sees and tags others' uploads at the sites you pick." },
  { kind: 'tagger', label: 'Tagger', hint: "Tags others' uploads at the sites you pick. Uploads nothing." },
  { kind: 'partner', label: 'Partner', hint: 'Read-only. Sees the sites you pick in the Explorer, and uploads and tags nothing.' },
];

/** A record that uploads is a Volunteer's, also one from before Taggers that only views its areas; saving makes it tag them. */
export const kindOf = ({ canUpload, areaAccess }: Pick<Access, 'canUpload' | 'areaAccess'>): Kind =>
  canUpload ? 'volunteer' : areaAccess === 'tag' ? 'tagger' : 'partner';

export const recordOf = (kind: Kind): Pick<Access, 'canUpload' | 'areaAccess'> => ({ canUpload: kind === 'volunteer', areaAccess: kind === 'partner' ? 'view' : 'tag' });

export type Site = { id: string; name: string };
/** The sites of one area, or of none: `area` null holds the sites with no area. */
export type SiteGroup = { area: string | null; sites: Site[] };

/** The lab's exact site list as groups by area, A to Z, then the sites with no area. */
export function labSites(sitesText: string | null): SiteGroup[] {
  const groups = new Map<string | null, Site[]>();
  for (const row of readSites(sitesText).rows) {
    const area = rangeOf(row.deploymentGroups) || null;
    const site = { id: row.locationID.trim(), name: row.locationName.trim() || row.locationID.trim() };
    groups.set(area, [...(groups.get(area) ?? []), site]);
  }
  const byName = (a: Site, b: Site) => a.name.localeCompare(b.name);
  const named = [...groups].filter(([area]) => area !== null).sort(([a], [b]) => a!.localeCompare(b!));
  const none = groups.get(null);
  return [...named, ...(none ? [[null, none] as const] : [])].map(([area, sites]) => ({ area, sites: [...sites].sort(byName) }));
}

/** What a person was given besides their own uploads: whole areas, and sites one by one. */
export type Given = Pick<Access, 'areas' | 'sites'>;

export const siteOn = (given: Given, { area }: SiteGroup, id: string) => (area !== null && given.areas.includes(area)) || given.sites.includes(id);

/** An area's box: on when the whole area is given, which covers sites added to it later; mixed when only some of its sites are. */
export function areaState(given: Given, group: SiteGroup): 'on' | 'mixed' | 'off' {
  if (group.area !== null && given.areas.includes(group.area)) return 'on';
  return group.sites.some((s) => given.sites.includes(s.id)) ? 'mixed' : 'off';
}

const without = (list: string[], gone: string[]) => list.filter((x) => !gone.includes(x));

/** Ticking an area gives the whole of it in place of any of its sites; unticking takes all of it away. */
export function toggleArea(given: Given, group: SiteGroup & { area: string }): Given {
  const sites = without(
    given.sites,
    group.sites.map((s) => s.id),
  );
  return areaState(given, group) === 'on' ? { areas: without(given.areas, [group.area]), sites } : { areas: [...given.areas, group.area], sites };
}

/**
 * Unticking one site of a whole area leaves the rest of its sites, one by one. Ticking the last site of an area gives the
 * whole area, as its box then shows.
 */
export function toggleSite(given: Given, group: SiteGroup, id: string): Given {
  const ids = group.sites.map((s) => s.id);
  if (group.area !== null && given.areas.includes(group.area))
    return { areas: without(given.areas, [group.area]), sites: [...given.sites, ...ids.filter((s) => s !== id && !given.sites.includes(s))] };
  if (given.sites.includes(id)) return { ...given, sites: without(given.sites, [id]) };
  const sites = [...given.sites, id];
  return group.area !== null && ids.every((s) => sites.includes(s)) ? { areas: [...given.areas, group.area], sites: without(sites, ids) } : { ...given, sites };
}

/** What was given that the site list no longer has, so it can be cleared before saving. */
export function goneFrom(given: Given, groups: SiteGroup[]): Given {
  const areas = new Set(groups.flatMap((g) => (g.area === null ? [] : [g.area])));
  const sites = new Set(groups.flatMap((g) => g.sites.map((s) => s.id)));
  return { areas: given.areas.filter((a) => !areas.has(a)), sites: given.sites.filter((s) => !sites.has(s)) };
}

const list = (names: string[]) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const MOST = 3;

/** Areas, then sites by name, the first few named. */
function givenText({ areas, sites }: Given, names: Map<string, string>): string {
  const all = [...areas, ...sites.map((id) => names.get(id) ?? id)];
  return all.length <= MOST ? list(all) : `${all.slice(0, MOST - 1).join(', ')} and ${all.length - MOST + 1} more`;
}

const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const dayText = (d: string) => day.format(new Date(`${d}T00:00:00Z`));

function datesText({ dataFrom, dataTo }: Pick<Access, 'dataFrom' | 'dataTo'>): string {
  if (dataFrom && dataTo) return ` · Photos from ${dayText(dataFrom)} to ${dayText(dataTo)}`;
  if (dataFrom) return ` · Photos from ${dayText(dataFrom)} on`;
  return dataTo ? ` · Photos up to ${dayText(dataTo)}` : '';
}

/**
 * One line on what a person may do, for their row on People, with `names` the lab's site names by ID. With lab.json's
 * `labTagging` on, everyone who uploads sees and tags everyone's uploads, whatever they were given, and on any day
 * (GATE.md, Lab tagging). Taggers and partners see only what they were given either way.
 */
export function accessSummary(p: Person, labTagging: boolean, names: Map<string, string>): string {
  if (p.admin) return 'Sees and tags everything';
  const kind = kindOf(p);
  const label = KINDS.find((k) => k.kind === kind)!.label;
  const given = p.areas.length + p.sites.length > 0;
  if (kind === 'volunteer') {
    if (labTagging) return `${label} · Sees and tags everyone's`;
    if (!given) return `${label} · Uploads, and tags their own`;
    return `${label} · Also ${p.areaAccess === 'tag' ? 'sees and tags' : 'sees'} ${givenText(p, names)}${datesText(p)}`;
  }
  if (!given) return `${label} · No sites yet`;
  return `${label} · ${kind === 'tagger' ? 'Tags' : 'Sees'} ${givenText(p, names)}${datesText(p)}`;
}
