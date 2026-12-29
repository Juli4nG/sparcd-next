// The area a site's photos count under (GATE.md, Area access: the lab's site list as it is now, else the upload's own).

import { expect, it } from 'vitest';
import type { Session } from '@sparcd/bucket';
import { buildModel } from '../src/data';
import { areaOf } from '../src/data/model';
import { labAreas } from '../src/data/areas';
import { readWho } from '../src/read/lists';
import { S3Error } from '@sparcd/bucket';
import { deployment, fileNames, filter, media, modelOf, person } from './support/fixtures';

const at = (area: string) => deployment('site-a', 'Site A', 10, 20, area);
const ana = () =>
  person('Ana', 'ana')
    .upload('2024', { deployments: [at('Old Range')], media: [media('2024', 'before.jpg', 'site-a', '2024-01-10T08:00:00')] })
    .upload('2026', { deployments: [at('New Range')], media: [media('2026', 'after.jpg', 'site-a', '2026-01-10T08:00:00')] });
const without = (hidden: string) => ({ ranges: { hidden: [hidden] } });

it("counts all a listed site's uploads in the area the lab gives it now", () => {
  const areas = labAreas('locationID,locationName,latitude,longitude,deploymentGroups\nsite-a,Site A,10,20,area:New Range\n');
  const m = buildModel([ana().build()], [], undefined, areas);
  expect(m.sites.map((s) => s.range)).toEqual(['New Range']);
  expect(fileNames(m, filter(m, without('Old Range')).photos)).toEqual(['after.jpg', 'before.jpg']);
  expect(filter(m, without('New Range')).photos).toHaveLength(0);
});

it('reads the area group in any case, as the gate does', () => {
  expect(areaOf('trail | Area: North ')).toBe('North');
});

it("counts each upload at a site that isn't on the list in the area it was made with", () => {
  const m = modelOf(ana());
  expect(fileNames(m, filter(m, without('Old Range')).photos)).toEqual(['after.jpg']);
  expect(fileNames(m, filter(m, without('New Range')).photos)).toEqual(['before.jpg']);
});

it('reads the lab on when the gate refuses this login the site list', async () => {
  const session = (status: number) =>
    ({
      name: 'Pat', code: 'pat', bucket: {}, gate: async () => Response.json({ tagging: false, people: [] }),
      settings: { getText: async (key: string) => { if (key === 'sites.csv') throw new S3Error(status, key); return '{}'; } },
    }) as unknown as Session;
  expect((await readWho(session(403))).sites).toBe('');
  await expect(readWho(session(503))).rejects.toThrow();
});
