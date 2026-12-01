import type { Deployment, Site } from '@sparcd/bucket';

/**
 * Sites a volunteer added themselves live only in their own uploads, so they
 * are read back from deployments.csv. The person-code prefix tells them apart
 * from lab sites the lab has since dropped from its list.
 */
export function ownSites(deployments: Deployment[], code: string, labSites: Site[]): Site[] {
  const lab = new Set(labSites.map((s) => s.locationID));
  const own = new Map<string, Site>();
  for (const d of deployments) {
    const id = d.locationID ?? '';
    if (!id.startsWith(`${code}-`) || lab.has(id)) continue;
    own.set(id, {
      locationID: id,
      locationName: d.locationName ?? '',
      latitude: Number(d.latitude),
      longitude: Number(d.longitude),
      coordinateUncertainty: d.coordinateUncertainty ?? '',
      deploymentGroups: '',
    });
  }
  return [...own.values()];
}

/** `ana-creek-bend` for Ana's "Creek Bend": the code keeps it apart from lab sites and other people's. Empty when the name has no letters or digits. */
export function newSiteId(code: string, name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');
  return slug ? `${code}-${slug}` : '';
}

const degrees = (text: string, limit: number) => {
  const t = text.trim();
  return /^-?\d+(\.\d+)?$/.test(t) && Math.abs(Number(t)) <= limit ? Number(t) : undefined;
};

/** "31.84213, -110.61942", as a map app copies a position. */
export function splitPosition(text: string): { latitude: string; longitude: string } | undefined {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  return m ? { latitude: m[1], longitude: m[2] } : undefined;
}

export type SiteForm = { name: string; latitude: string; longitude: string };

/** "Owl Canyon", "owl  canyon" and "OwlCanyon" are one name. */
const sameName = (a: string, b: string) => a.replace(/\s+/g, '').toLowerCase() === b.replace(/\s+/g, '').toLowerCase();

/** The site the form describes, or what to fix in each field. `existing` is a site that already has the name. */
export function readSiteForm(form: SiteForm, code: string, taken: Site[]): { site?: Site; problems: Partial<SiteForm>; existing?: Site } {
  const locationName = form.name.trim();
  const locationID = newSiteId(code, locationName);
  const existing = locationName ? taken.find((s) => sameName(s.locationName, locationName)) : undefined;
  const latitude = degrees(form.latitude, 90);
  const longitude = degrees(form.longitude, 180);
  const problems: Partial<SiteForm> = {};
  if (!locationID) problems.name = 'Give the site a name with letters or numbers in it.';
  else if (existing) problems.name = `There is already a site called ${existing.locationName}. Use it, or give this one another name.`;
  else if (taken.some((s) => s.locationID === locationID)) problems.name = 'There is already a site with this ID. Choose it from the list, or use another name.';
  if (latitude === undefined) problems.latitude = 'A number from -90 to 90, like 31.84213.';
  if (longitude === undefined) problems.longitude = 'A number from -180 to 180, like -110.61942.';
  return latitude !== undefined && longitude !== undefined && !problems.name
    ? { site: { locationID, locationName, latitude, longitude, deploymentGroups: '' }, problems }
    : { problems, existing };
}
