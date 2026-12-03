// A synthetic multi-person model for performance tests: made-up names,
// IDs and coordinates only.

import type { Deployment, Media, Observation, PackageRows } from '@sparcd/bucket';
import { buildModel, type LoadedPerson, type Model } from '../../src/data';

const SPECIES = ['Genus alpha', 'Genus beta', 'Genus gamma', 'Genus delta', 'Genus epsilon', 'Genus zeta', 'Genus eta', 'Genus theta'];
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** A person whose package is `uploads` together. */
export const asPerson = (code: string, name: string, uploads: PackageRows[]): LoadedPerson => ({
  code,
  name,
  bucket: `sparcd-next-${code}`,
  rows: {
    deployments: uploads.flatMap((u) => u.deployments),
    media: uploads.flatMap((u) => u.media),
    observations: uploads.flatMap((u) => u.observations),
  },
  checkedAt: 0,
});

/** `people` people of `perPerson` photos each, in uploads of 2,000, at 5 cameras each. */
export function bigPeople(people: number, perPerson: number): LoadedPerson[] {
  return Array.from({ length: people }, (_, c) => {
    const uuid = `perf${pad(c, 3)}`;
    const uploads = Array.from({ length: Math.ceil(perPerson / 2000) }, (_, u) => {
      const site = `P${pad(c, 3)}-${u % 5}`;
      const folder = `${uuid}/${u}/`;
      const deployments: Deployment[] = [
        {
          deploymentID: folder,
          locationID: site,
          locationName: `Site ${site}`,
          latitude: String(10 + c * 0.05 + (u % 5) * 0.01),
          longitude: String(-100 - c * 0.05 - (u % 5) * 0.01),
          deploymentStart: '',
          deploymentEnd: '',
          deploymentGroups: `area:${site.slice(0, 3)}`,
        },
      ];
      const media: Media[] = [];
      const observations: Observation[] = [];
      const count = Math.min(2000, perPerson - u * 2000);
      for (let i = 0; i < count; i++) {
        const n = c * perPerson + u * 2000 + i;
        // Spread over 2013–2025, to the second, as camera timestamps are.
        const timestamp = `${2013 + (n % 13)}-${pad(1 + (n % 12))}-${pad(1 + ((n >> 3) % 28))}T${pad((n >> 5) % 24)}:${pad((n >> 2) % 60)}:${pad(n % 60)}`;
        const mediaID = `${folder}IMG_${pad(i, 5)}.JPG`;
        media.push({ mediaID, deploymentID: folder, filePath: `Media/${mediaID}/a.jpg`, filePublic: 'true', fileName: `IMG_${pad(i, 5)}.JPG`, timestamp, fileMediatype: 'image/jpeg' });
        const scientificName = n % 3 === 0 ? '' : SPECIES[n % SPECIES.length];
        observations.push({
          observationID: `${n}`,
          mediaID,
          deploymentID: folder,
          eventStart: timestamp,
          eventEnd: timestamp,
          observationLevel: 'media',
          observationType: scientificName ? 'animal' : 'blank',
          scientificName,
          count: scientificName ? String(1 + (n % 3)) : '',
        });
      }
      return { deployments, media, observations };
    });
    return asPerson(uuid, `Person ${pad(c, 2)}`, uploads);
  });
}

export const bigModel = (people: number, perPerson: number): Model => buildModel(bigPeople(people, perPerson), []);
