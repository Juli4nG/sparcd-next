import { expect, it } from 'vitest';
import type { PackageRows } from '@sparcd/bucket';
import { uploadsOf } from '../src/uploadList';

const rows = {
  deployments: [
    { deploymentID: 'a_2026-10-01', deploymentEnd: '2026-10-01T10:00:00-07:00' },
    { deploymentID: 'b_2026-11-02', deploymentEnd: '2026-11-02T10:00:00-07:00', deploymentTags: 'uploading:4' },
    { deploymentID: 's-1', deploymentGroups: 'share:s', deploymentEnd: '2026-12-01T10:00:00-07:00' },
  ],
  media: [
    { mediaID: '1', deploymentID: 'a_2026-10-01', fileMediatype: 'image/jpeg' },
    { mediaID: '2', deploymentID: 'a_2026-10-01', fileMediatype: 'video/mp4' },
    { mediaID: '3', deploymentID: 'b_2026-11-02', fileMediatype: 'image/jpeg' },
    { mediaID: 'copy', deploymentID: 's-1', fileMediatype: 'image/jpeg' },
  ],
  observations: [],
} as unknown as PackageRows;

it('lists every own upload newest first, with its counts, whether it is still uploading, and the event that removed it', () => {
  const removal = { deploymentID: 'a_2026-10-01', removed: true, by: 'eve', at: '2026-12-20T18:00:00.000Z' };
  const list = uploadsOf('ana', rows, [{ mediaID: '1' }, { mediaID: '1' }] as never, [removal]);
  expect(list.map((u) => [u.deployment.deploymentID, u.photos, u.videos, u.tagged, u.uploading, u.removal])).toEqual([
    ['b_2026-11-02', 1, 0, 0, true, undefined],
    ['a_2026-10-01', 2, 1, 1, false, removal],
  ]);
  const back = uploadsOf('ana', rows, [], [removal, { ...removal, removed: false, at: '2026-12-21T18:00:00.000Z' }]);
  expect(back.every((u) => u.removal === undefined)).toBe(true);
});
