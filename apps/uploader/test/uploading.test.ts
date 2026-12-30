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
const upload = (u: Partial<UploadSave>): UploadSave => ({ site, deploymentID: ID, comments: 'by the creek', cameraModel: 'Acme-T1', added: [], planned: [], before: null, finished: false, ...u });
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

  it('adds no row, and no count, for a run with nothing left to put in it', () => {
    expect(uploadDeployments([other], [row('a', 9, other.deploymentID)], upload({ planned: [row('a', 9)] }))).toEqual([other]);
    expect(uploadDeployments([other], [], upload({ finished: true }))).toEqual([other]);
    const untagged = { ...other, deploymentID: ID };
    expect(uploadDeployments([untagged], [row('a', 9)], upload({ comments: '', planned: [row('a', 9)] }))).toEqual([untagged]);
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

  it('only widens a row without the count, even on a run’s last save', () => {
    // Its dates are wider than its photos', as a row may have from before.
    const wide = { ...other, deploymentID: ID, deploymentStart: '2026-11-16T01:00:00-07:00', deploymentEnd: '2026-11-16T23:00:00-07:00' };
    const media = [row('a', 9)];
    expect(uploadDeployments([wide], media, upload({ comments: '', planned: [], finished: true }))).toEqual([wide]);
    const d = uploadDeployments([wide], media, upload({ planned: [row('b', 0)], added: [row('b', 0)], finished: true }));
    expect(dates(d)).toEqual(['00', '23']);
    expect(tags(d)).toBeUndefined();
  });

  it('leaves a finished row no photo landed in where it is, without its count, for the run to take away or keep', () => {
    const planned = [row('a', 6)];
    const opened = uploadDeployments([other], [], upload({ planned }));
    const kept = [other, { ...opened[1], deploymentTags: '' }];
    expect(uploadDeployments(opened, [], upload({ planned, finished: true }))).toEqual(kept);
    // A row without the count stays as it is.
    expect(uploadDeployments(kept, [], upload({ planned, finished: true }))).toEqual(kept);
  });

  it('never narrows the dates of a row the run found, even when none of its photos landed', () => {
    const wide = { ...other, deploymentID: ID, deploymentStart: '2026-11-16T01:00:00-07:00', deploymentEnd: '2026-11-16T23:00:00-07:00' };
    const planned = [row('b', 10)];
    const opened = uploadDeployments([other, wide], [row('a', 9)], upload({ planned, before: wide }));
    expect([tags(opened), ...dates(opened)]).toEqual(['uploading:2', '01', '23']);
    // b couldn't be uploaded at all.
    const d = uploadDeployments(opened, [row('a', 9)], upload({ planned, before: wide, finished: true }));
    expect([tags(d), ...dates(d)]).toEqual(['', '01', '23']);
    expect(d).toHaveLength(2);
    // Photos that landed outside them still widen them.
    const late = { ...row('b', 10), timestamp: '2026-11-17T02:00:00-07:00' };
    const later = uploadDeployments(opened, [row('a', 9)], upload({ planned, added: [late], before: wide, finished: true }));
    expect(later.find((x) => x.deploymentID === ID)).toMatchObject({ deploymentStart: wide.deploymentStart, deploymentEnd: late.timestamp, deploymentTags: '' });
  });

  it('writes a row for the package to describe when a fresh bucket’s first save never landed', () => {
    const d = uploadDeployments([], [], upload({ planned: [row('a', 6)], finished: true }));
    expect(d).toMatchObject([{ deploymentID: ID, deploymentStart: '2026-11-16T06:00:00-07:00' }]);
    expect(tags(d)).toBeUndefined();
  });

  it('puts the count and dates back at the next save of a run still going when another run to the upload finishes', () => {
    const big = [row('a', 6), row('b', 7), row('c', 8), row('d', 9), row('e', 23)];
    const small = [row('f', 12)];
    let d = uploadDeployments([], [], upload({ planned: big }));
    const found = d[0];
    d = uploadDeployments(d, [], upload({ planned: small, before: found }));
    d = uploadDeployments(d, [], upload({ planned: big, added: big.slice(0, 2) }));
    // The small run finishes first: no count, and dates no narrower than the row it found.
    d = uploadDeployments(d, big.slice(0, 2), upload({ planned: small, added: small, before: found, finished: true }));
    expect([tags(d), ...dates(d)]).toEqual(['', '06', '23']);
    const sofar = [...big.slice(0, 2), ...small];
    d = uploadDeployments(d, sofar, upload({ planned: big, added: big.slice(2, 4) }));
    expect([tags(d), ...dates(d)]).toEqual(['uploading:6', '06', '23']);
    d = uploadDeployments(d, [...sofar, ...big.slice(2, 4)], upload({ planned: big, added: big.slice(4), finished: true }));
    expect([tags(d), ...dates(d)]).toEqual(['', '06', '23']);
  });

  it('keeps an earlier run’s count when a file that couldn’t be read may be what it still waits on', () => {
    const planned = [row('a', 6), row('b', 9), row('c', 12)];
    const before = uploadDeployments([], [], upload({ planned }));
    const media = [row('a', 6), row('b', 9)];
    expect(uploadDeployments(before, media, upload({ finished: true, unread: true }))).toEqual(before);
    expect(tags(uploadDeployments(before, media, upload({ finished: true })))).toBe('');
    // Everything it counted is in, so a file this run couldn't read isn't one of them.
    expect(tags(uploadDeployments(before, [...media, row('c', 12)], upload({ finished: true, unread: true })))).toBe('');
  });

  it('adds a later folder’s notes under the ones the upload has, once however many saves say them', () => {
    const notes = (d: Deployment[]) => d.find((x) => x.deploymentID === ID)?.deploymentComments;
    const planned = [row('b', 10)];
    const old = { ...uploadDeployments([], [], upload({ planned: [row('a', 9)] }))[0], deploymentTags: '', deploymentComments: 'strap was broken' };
    const later = upload({ planned, comments: 'broken' });
    let d = uploadDeployments([old, other], [row('a', 9)], later);
    expect(notes(d)).toBe('strap was broken\nbroken');
    d = uploadDeployments(d, [row('a', 9)], { ...later, added: planned });
    d = uploadDeployments(d, [row('a', 9), ...planned], { ...later, finished: true });
    expect(notes(d)).toBe('strap was broken\nbroken');
    expect(tags(d)).toBe('');
    expect(d.find((x) => x.deploymentID === other.deploymentID)).toBe(other);
  });

  it('takes notes given with photos the upload already has, and leaves its notes alone when none are given', () => {
    const media = [row('a', 9)];
    const old = { ...uploadDeployments([], [], upload({ planned: media }))[0], deploymentTags: '', deploymentComments: '' };
    const [d] = uploadDeployments([old], media, upload({ comments: 'battery\nand lens', finished: true }));
    expect(d.deploymentComments).toBe('battery\nand lens');
    expect(uploadDeployments([d], media, upload({ comments: '', finished: true }))).toEqual([d]);
  });
});
