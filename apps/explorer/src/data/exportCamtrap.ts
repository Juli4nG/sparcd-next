// The photos in view as one Camtrap DP 1.0 package, in the same form as a
// person's own (FORMAT.md). Positions are the ones the page shows, and the
// description says so. Text that a spreadsheet would run as a formula is
// guarded here, as in every other download.

import {
  buildDatapackage,
  serializeTable,
  type Deployment,
  type Lab,
  type Media,
  type Observation,
} from '@sparcd/bucket';
import { precisionWords, shownPosition, type Display } from './coords';
import { formulaSafe } from './export';
import type { FilterResult } from './filters';
import type { Model } from './model';
import type { LoadedPerson } from './people';

export type CamtrapFacts = {
  /** Lowercase letters, digits and dashes. */
  name: string;
  title: string;
  lab: Lab;
  created: Date;
  contributor: string;
  /** The filters in plain words. */
  filters: string;
};

/** Every field formula-safe, apart from the numbers, whose minus sign is no formula. */
const safe = <T extends object>(row: T): T =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, /^-?\d+(\.\d+)?$/.test(v) ? v : formulaSafe(v)])) as T;

/**
 * Half a rounding step each way at the equator, rounded up to one digit, as
 * FORMAT.md gives it for rounded positions. UTM steps are as many metres.
 */
const uncertaintyOf = (digits: number) => (digits === 5 ? '1' : String(8 * 10 ** (4 - digits)));

function coordinateNote(d: Display): string {
  return `${precisionWords(d.coords, d.precision)}${d.precision.digits === null ? '' : ', or coarser where the lab rounds them'}.`;
}

/**
 * The package's files. Every deployment with camera effort in view is kept,
 * since a camera that ran and saw none of the species picked is real data;
 * every media row in view, and every observation row of those photos except a
 * species the filters leave out. Two people's uploads can share a deployment
 * ID (the same site on the same date), and both can hold the same photo, so
 * with several people open every ID starts with its person's code.
 */
export function camtrapPackage(model: Model, people: LoadedPerson[], result: FilterResult, display: Display, facts: CamtrapFacts): Record<string, string> {
  const inView = new Set(result.photos);
  const ran = new Set<number>();
  for (const i of result.effort) ran.add(model.photos[i].upload);
  const shown = new Set(result.detections);
  const photoOf = new Map(model.photos.map((p, i) => [`${p.person}|${p.mediaID}`, i]));
  const uploadOf = new Map(model.uploads.map((u, i) => [`${u.person}|${u.id}`, i]));
  const detectionOf = new Map(model.detections.map((d, i) => [`${d.person}|${d.row}`, i]));

  const deployments: Deployment[] = [];
  const media: Media[] = [];
  const observations: Observation[] = [];
  people.forEach(({ code, rows }, pi) => {
    const id = (own: string) => (people.length > 1 ? `${code}-${own}` : own);
    for (const d of rows.deployments) {
      const upload = uploadOf.get(`${pi}|${d.deploymentID}`)!;
      if (!ran.has(upload)) continue;
      const { position } = model.sites[model.uploads[upload].site];
      const at = position && shownPosition(position, display);
      deployments.push(
        safe({
          ...d,
          deploymentID: id(d.deploymentID),
          latitude: at ? String(at.lat) : '',
          longitude: at ? String(at.lon) : '',
          coordinateUncertainty: coarser(d.coordinateUncertainty, at?.precision.digits ?? null),
        }),
      );
    }
    for (const m of rows.media) {
      if (!inView.has(photoOf.get(`${pi}|${m.mediaID}`)!)) continue;
      media.push(safe({ ...m, mediaID: id(m.mediaID), deploymentID: id(m.deploymentID) }));
    }
    rows.observations.forEach((o, row) => {
      if (!inView.has(photoOf.get(`${pi}|${o.mediaID}`)!) || !shown.has(detectionOf.get(`${pi}|${row}`)!)) return;
      observations.push(safe({ ...o, observationID: id(o.observationID), mediaID: id(o.mediaID), deploymentID: id(o.deploymentID) }));
    });
  });

  const names = model.people.map((p) => p.name).join(', ');
  const base = buildDatapackage({ name: facts.name, personName: facts.contributor, lab: facts.lab, deployments, observations, created: facts.created });
  const datapackage = {
    ...base,
    title: facts.title,
    description: `Photos in view in SPARC'd Explorer from ${names}. ${facts.filters}. ${coordinateNote(display)}`,
    contributors: [{ title: facts.contributor, role: 'contributor' }],
  };
  return {
    'deployments.csv': serializeTable('deployments', deployments),
    'media.csv': serializeTable('media', media),
    'observations.csv': serializeTable('observations', observations),
    'datapackage.json': `${JSON.stringify(datapackage, null, 2)}\n`,
  };
}

/** A position's own uncertainty, or the display rounding's when that is larger. */
function coarser(own = '', digits: number | null): string {
  if (digits === null) return own;
  const shown = uncertaintyOf(digits);
  return Number(own) > Number(shown) ? own : shown;
}
