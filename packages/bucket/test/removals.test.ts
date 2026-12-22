import { describe, expect, it } from 'vitest';
import { readPackageShown, removedUploads, withoutRemoved, type Bucket, type Removal } from '../src';

const ONE = 'juniper-draw_2026-11-17';
const TWO = 'mesa-top_2026-11-18';
const event = (deploymentID: string, removed: boolean, at: string): Removal => ({ deploymentID, removed, by: 'eve', at });

const DEPLOYMENTS = `deploymentID,locationID,latitude,longitude,deploymentStart,deploymentEnd\n${ONE},juniper-draw,1,2,2026-11-17T00:00:00-07:00,2026-11-17T01:00:00-07:00\n${TWO},mesa-top,1,2,2026-11-18T00:00:00-07:00,2026-11-18T01:00:00-07:00\n`;
const MEDIA = `mediaID,deploymentID,timestamp,filePath,filePublic\n${'a'.repeat(64)},${ONE},2026-11-17T00:10:00-07:00,Media/a/x.jpg,true\n${'b'.repeat(64)},${TWO},2026-11-18T00:10:00-07:00,Media/b/x.jpg,true\n`;
const OBSERVATIONS = `observationID,deploymentID,mediaID,observationType\no1,${ONE},${'a'.repeat(64)},animal\no2,${TWO},${'b'.repeat(64)},blank\n`;

/** A bucket holding these files, read the way the apps read them. */
const bucketOf = (files: Record<string, string>) =>
  ({
    name: 'sparcd-next-ana',
    getCached: async <T>(key: string, parse: (text: string) => T) => (key in files ? parse(files[key]) : null),
  }) as unknown as Bucket;

describe('removed uploads', () => {
  it('the latest event of each upload decides', () => {
    const removed = removedUploads([event(ONE, true, '1'), event(TWO, true, '2'), event(ONE, false, '3'), event(TWO, false, '4'), event(TWO, true, '5')]);
    expect([...removed.keys()]).toEqual([TWO]);
    expect(removed.get(TWO)!.at).toBe('5');
  });

  it('leave out their deployments, photos and tags, and nothing else', () => {
    const rows = {
      deployments: [{ deploymentID: ONE }, { deploymentID: TWO }],
      media: [{ deploymentID: ONE }, { deploymentID: TWO }],
      observations: [{ deploymentID: TWO }, { deploymentID: ONE }],
    } as never;
    expect(withoutRemoved(rows, new Set([TWO]))).toEqual({ deployments: [{ deploymentID: ONE }], media: [{ deploymentID: ONE }], observations: [{ deploymentID: ONE }] });
    expect(withoutRemoved(rows, new Set())).toBe(rows);
  });

  it('are left out for whoever reads removals.json, and read as stored by whoever gets a list without them', async () => {
    const files = { 'deployments.csv': DEPLOYMENTS, 'media.csv': MEDIA, 'observations.csv': OBSERVATIONS, 'removals.json': JSON.stringify({ events: [event(ONE, true, '1')] }) };
    const shown = await readPackageShown(bucketOf(files), true);
    expect(shown.deployments.map((d) => d.deploymentID)).toEqual([TWO]);
    expect(shown.media.map((m) => m.deploymentID)).toEqual([TWO]);
    expect(shown.observations.map((o) => o.observationID)).toEqual(['o2']);
    expect((await readPackageShown(bucketOf(files), false)).deployments).toHaveLength(2);
    // None removed yet: there is no file.
    const { 'removals.json': _, ...none } = files;
    expect((await readPackageShown(bucketOf(none), true)).deployments).toHaveLength(2);
  });
});
