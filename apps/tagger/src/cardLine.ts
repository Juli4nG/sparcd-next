import type { Deployment } from '@sparcd/bucket';
import { isShared } from './data/card';

const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** "28 September 2026" from "2026-09-28". */
export const longDate = (iso: string) => day.format(new Date(`${iso}T00:00:00Z`));

/** The mountain range: the first of the deploymentGroups that isn't a share marker, without its "area:" label. */
export const rangeOf = (groups: string | undefined) =>
  ((groups ?? '')
    .split('|')
    .map((g) => g.trim())
    .find((g) => g && !g.startsWith('share:')) ?? '').replace(/^[a-z]+:\s*/i, '');

/** Liz's card description: "Mountain range – Site name – Site ID – date". Home shows the photo count in its own column. */
export function cardLine(parts: { range: string; name: string; id: string; date: string }): string {
  return [parts.range, parts.name, parts.id, longDate(parts.date)].filter(Boolean).join(' – ');
}

/** The day the card came out of the camera. A shared upload's ID doesn't carry it, so its last photo's day stands in. */
const dayOf = (d: Deployment) => (isShared(d) ? d.deploymentEnd.slice(0, 10) : d.deploymentID.slice(-10));

/** The card's line; without the range on a phone, where the site name matters more. */
export const deploymentLine = (d: Deployment, withRange = true) =>
  cardLine({ range: withRange ? rangeOf(d.deploymentGroups) : '', name: d.locationName ?? '', id: d.locationID ?? '', date: dayOf(d) });

const utc = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`);

/** An upload shared with the person: "Ana's photos – North Slope – April 1 – 3, 2026", from its first and last photo. Its site isn't shared. */
export const sharedLine = (d: Deployment, by: string) =>
  [by && `${by}'s photos`, rangeOf(d.deploymentGroups), day.formatRange(utc(d.deploymentStart), utc(d.deploymentEnd))].filter(Boolean).join(' – ');

const shortDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** "Owl Canyon, Nov 18": short enough for a button. */
export const shortLine = (d: Deployment) => `${d.locationName || d.locationID}, ${shortDay.format(new Date(`${dayOf(d)}T00:00:00Z`))}`;
