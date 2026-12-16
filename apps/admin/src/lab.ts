import { parseLab, type Lab } from '@sparcd/bucket';

type ShareLinks = NonNullable<Lab['shareLinks']>;

/** The part of lab.json this app edits. `decimals` is null when positions are exact. */
export type LabForm = { title: string; timeZone: string; decimals: number | null; volunteerSites: boolean; labTagging: boolean; shareLinks: ShareLinks };

export const EMPTY_LAB = '{ "title": "", "timeZone": "America/Phoenix", "shareLicenses": [] }';

export function formOfLab(lab: Lab): LabForm {
  return {
    title: lab.title ?? '',
    timeZone: lab.timeZone ?? 'America/Phoenix',
    decimals: lab.sitePositionDecimals ?? null,
    volunteerSites: lab.volunteerSites ?? true,
    labTagging: lab.labTagging ?? false,
    shareLinks: lab.shareLinks ?? 'everyone',
  };
}

/** lab.json with the form's changes; a field left alone stays exactly as stored, present or not. */
export function mergeLab(text: string, form: LabForm): string {
  const lab = parseLab(text);
  const before = formOfLab(lab);
  const title = form.title.trim();
  const { sitePositionDecimals, ...rest } = lab;
  const decimals = form.decimals ?? undefined;
  const next: Lab = {
    ...(form.decimals === null ? rest : lab),
    ...(title !== before.title && { title }),
    ...(form.timeZone !== before.timeZone && { timeZone: form.timeZone }),
    ...(decimals !== sitePositionDecimals && decimals !== undefined && { sitePositionDecimals: decimals }),
    ...(form.volunteerSites !== before.volunteerSites && { volunteerSites: form.volunteerSites }),
    ...(form.labTagging !== before.labTagging && { labTagging: form.labTagging }),
    ...(form.shareLinks !== before.shareLinks && { shareLinks: form.shareLinks }),
  };
  return JSON.stringify(next) === JSON.stringify(lab) ? text : `${JSON.stringify(next, null, 2)}\n`;
}

export function labProblem(form: LabForm): string | null {
  if (!form.title.trim()) return 'Give the lab a name.';
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: form.timeZone });
  } catch {
    return `${form.timeZone} is not a time zone.`;
  }
  return null;
}

export const SHARE_LINKS: [ShareLinks, string][] = [
  ['everyone', 'Everyone'],
  ['admins', 'Admins only'],
];

/** About how far a rounded position can be off, from FORMAT.md's table in plain units. */
export const ROUNDING: [number | null, string][] = [
  [null, 'Off: exact positions'],
  [5, 'Within 1 meter'],
  [4, 'Within 8 meters'],
  [3, 'Within 80 meters'],
  [2, 'Within 800 meters'],
  [1, 'Within 8 kilometers'],
  [0, 'Within 80 kilometers'],
];
