// Each data check as one plain sentence with one action.

import { NO_LOCATION_KEY, locationGroupKey, type DataCheck, type Model } from '@/data';
import { fmtN, monthSpan, whoCount } from './format';

/** Where an action takes the workspace: these locations, optionally split and in a view. */
export type CheckTarget = { locations: string[]; separate?: boolean; view?: 'locations' | 'photos'; message: string };

export type CheckAction = { label: string; target: CheckTarget };

/** One check as one sentence and, when there is something to show, one action. `key` names it for a location's flag to open it. */
export type CheckLine = { text: string; action?: CheckAction; key?: string };

/** What names a check for the flags in the Locations table; null for checks no flag points at. */
export function checkKey(check: DataCheck): string | null {
  switch (check.kind) {
    case 'no-location':
      return 'no-location';
    case 'moved':
      return `moved:${check.locationId}`;
    case 'near-duplicate-ids':
      return `similar:${check.ids.join('|')}`;
    default:
      return null;
  }
}

export const andList = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const span = (first: string | null, last: string | null) =>
  first && last ? monthSpan(first, last) : 'no dated photos';

export function describeCheck(model: Model, check: DataCheck): CheckLine {
  const key = checkKey(check);
  const line = sentence(model, check);
  return key ? { ...line, key } : line;
}

function sentence(model: Model, check: DataCheck): CheckLine {
  switch (check.kind) {
    case 'no-location': {
      const years = check.years.length ? ` from ${andList(check.years.map(String))}` : '';
      const one = check.photos === 1;
      const untagged =
        check.untagged === 0
          ? ''
          : one
            ? ', and it is untagged'
            : `, and ${fmtN(check.untagged)} of them ${check.untagged === 1 ? 'is' : 'are'} untagged`;
      return {
        text: `${fmtN(check.photos)} ${one ? 'photo' : 'photos'}${years} ${one ? 'has' : 'have'} no location${untagged}.`,
        action: {
          label: one ? 'Show this photo' : 'Show these photos',
          target: { locations: [NO_LOCATION_KEY], view: 'photos', message: 'Showing photos with no location' },
        },
      };
    }
    case 'shared-location': {
      const id = check.ids.join(' / ');
      const n = check.spans.length;
      const spans = check.spans.map((s) => `${model.people[s.person].name} has ${span(s.first, s.last)}`);
      return {
        text: `${id} has photos from ${whoCount(model.people, check.spans.map((s) => s.person))}: ${spans.join(', ')}.`,
        action: {
          label: n === 2 ? 'Show both' : `Show all ${n}`,
          target: { locations: check.ids.map(locationGroupKey), separate: true, view: 'locations', message: `Showing ${id}` },
        },
      };
    }
    case 'moved':
      return {
        text: `${check.locationId} sits at ${check.pairs} positions, so the camera probably moved.`,
        action: {
          label: 'Show each position',
          target: { locations: [locationGroupKey(check.locationId)], separate: true, view: 'locations', message: `Showing ${check.locationId}` },
        },
      };
    case 'near-duplicate-ids':
      return {
        text: `${andList(check.ids)} look like the same location.`,
        action: {
          label: check.ids.length === 2 ? 'Show both IDs' : `Show all ${check.ids.length} IDs`,
          target: { locations: check.ids.map(locationGroupKey), view: 'locations', message: `Showing ${andList(check.ids)}` },
        },
      };
    case 'no-coordinates': {
      const site = model.sites[check.site];
      return {
        text: `${site.locationId}${site.name ? ` (${site.name})` : ''} has no coordinates, so it can't be placed on the map.`,
        action: {
          label: 'Show it',
          target: { locations: [site.key], view: 'locations', message: `Showing ${site.locationId}` },
        },
      };
    }
    case 'in-both':
      return {
        text: `${check.photos === 1 ? '1 photo was' : `${fmtN(check.photos)} photos were`} in both old SPARC'd and Next; each counted once.`,
      };
    case 'old-sites':
      return { text: `${check.n === 1 ? "1 old site code isn't" : `${fmtN(check.n)} old site codes aren't`} on the lab's site list.` };
    case 'old-species':
      return { text: `${check.n === 1 ? "1 old species name isn't" : `${fmtN(check.n)} old species names aren't`} on the lab's species list.` };
    case 'old-untimed':
      return { text: `${check.n === 1 ? '1 old photo was' : `${fmtN(check.n)} old photos were`} left out: ${check.n === 1 ? 'its time' : 'their times'} couldn't be read.` };
    case 'bad-timestamps': {
      const n = check.photos.length;
      const upload = model.uploads[check.upload];
      const sites = [...new Set(check.photos.map((p) => model.sites[model.photos[p].site].key))];
      return {
        text: `${n === 1 ? '1 photo' : `${fmtN(n)} photos`} in upload ${upload.id} ${n === 1 ? 'has a date' : 'have dates'} that can't be read, so ${n === 1 ? 'it is' : 'they are'} left out of dates and activity.`,
        action: {
          label: n === 1 ? 'Show its location' : 'Show their location',
          target: { locations: sites, view: 'photos', message: `Showing upload ${upload.id}` },
        },
      };
    }
  }
}
