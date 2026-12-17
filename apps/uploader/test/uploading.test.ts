import { describe, expect, it } from 'vitest';
import type { Deployment, Media } from '@sparcd/bucket';
import { uploadDeployments, type UploadSave } from '../src/send/photos';

const ID = 'x_2026-11-17';
const site = { locationID: 'x', locationName: 'X', latitude: 31.5, longitude: -110.5, coordinateUncertainty: '', deploymentGroups: 'area:East' };
const row = (c: string, hour: number, deploymentID = ID): Media => ({
  mediaID: c.repeat(64),
  deploymentID,
  timestamp: `2026-11-16T${String(hour).padStart(2, '0')}:00:00-07:00`,
  filePath: `Media/${c.repeat(64)}/IMG_${c}.JPG`,
  filePublic: 'true',
  fileMediatype: 'image/jpeg',
});
const upload = (u: Partial<UploadSave>): UploadSave => ({ site, deploymentID: ID, comments: 'by the creek', cameraModel: 'Acme-T1', added: [], planned: [], finished: false, ...u });
const tags = (d: Deployment[]) => d.find((x) => x.deploymentID === ID)?.deploymentTags;
const dates = (d: Deployment[]) => {
  const x = d.find((y) => y.deploymentID === ID)!;
  return [x.deploymentStart.slice(11, 13), x.deploymentEnd.slice(11, 13)];
};
const other: Deployment = { deploymentID: 'y_2026-11-01', latitude: '31', longitude: '-110', deploymentStart: '2026-10-30T06:00:00-07:00', deploymentEnd: '2026-10-31T06:00:00-07:00' };

describe('uploadDeployments', () => {
  it('writes a new upload’s row before any of its photos, with the count planned and their dates', () => {
    const planned = [row('a', 9), row('b', 6), row('c', 12)];
    const [d] = uploadDeployments([], [], upload({ planned }));
    expect(d).toMatchObject({ deploymentID: ID, locationName: 'X', deploymentGroups: 'area:East', cameraModel: 'Acme-T1', deploymentComments: 'by the creek', deploymentTags: 'uploading:3' });
    expect(dates([d])).toEqual(['06', '12']);
  });

  it('counts the photos already in the upload with those planned, and nothing planned that is already in media.csv', () => {
    const old = { ...uploadDeployments([], [], upload({ planned: [row('a', 9)] }))[0], deploymentTags: '' };
    // b is in another upload already, as when another tab stored it since the plan.
    const media = [row('a', 9), row('b', 10, other.deploymentID)];
    const d = uploadDeployments([old, other], media, upload({ planned: [row('b', 10), row('c', 11), row('d', 7)] }));
    expect(tags(d)).toBe('uploading:3');
    expect(dates(d)).toEqual(['07', '11']);
    expect(d.find((x) => x.deploymentID === other.deploymentID)).toBe(other);
  });

  it('keeps the count steady across a run’s saves, and the larger count when another run wrote one', () => {
    const planned = [row('a', 9), row('b', 10), row('c', 11)];
    const first = uploadDeployments([], [], upload({ planned }));
    const checkpoint = uploadDeployments(first, [], upload({ planned, added: [row('a', 9), row('b', 10)] }));
    expect(tags(checkpoint)).toBe('uploading:3');
    const later = uploadDeployments(checkpoint, [row('a', 9), row('b', 10)], upload({ planned }));
    expect(tags(later)).toBe('uploading:3');
    expect(tags(uploadDeployments([{ ...first[0], deploymentTags: 'uploading:40' }], [], upload({ planned })))).toBe('uploading:40');
    expect(tags(uploadDeployments([{ ...first[0], deploymentTags: 'uploading:2' }], [], upload({ planned })))).toBe('uploading:3');
  });

  it('keeps the other tags as they are', () => {
    const planned = [row('a', 9)];
    const old = { ...uploadDeployments([], [], upload({ planned }))[0], deploymentTags: 'bait:food | uploading:1 | dry' };
    expect(tags(uploadDeployments([old], [], upload({ planned: [row('a', 9), row('b', 10)] })))).toBe('bait:food | dry | uploading:2');
    expect(tags(uploadDeployments([old], [row('a', 9)], upload({ finished: true })))).toBe('bait:food | dry');
  });

  it('adds no row for a run with nothing left to put in it', () => {
    expect(uploadDeployments([other], [row('a', 9, other.deploymentID)], upload({ planned: [row('a', 9)] }))).toEqual([other]);
    expect(uploadDeployments([other], [], upload({ finished: true }))).toEqual([other]);
  });

  it('takes the count away once finished, with the dates of the photos that landed', () => {
    const planned = [row('a', 6), row('b', 9), row('c', 12)];
    const before = uploadDeployments([other], [], upload({ planned }));
    // c couldn't be uploaded at all.
    const d = uploadDeployments(before, [row('a', 6)], upload({ planned, added: [row('b', 9)], finished: true }));
    expect(tags(d)).toBe('');
    expect(dates(d)).toEqual(['06', '09']);
    expect(d).toHaveLength(2);
  });

  it('takes away a finished upload’s row that no photo landed in, unless it is the only one', () => {
    const planned = [row('a', 6)];
    const before = uploadDeployments([other], [], upload({ planned }));
    expect(uploadDeployments(before, [], upload({ planned, finished: true }))).toEqual([other]);
    const alone = uploadDeployments([], [], upload({ planned }));
    expect(uploadDeployments(alone, [], upload({ planned, finished: true }))).toEqual([{ ...alone[0], deploymentTags: '' }]);
  });
});
