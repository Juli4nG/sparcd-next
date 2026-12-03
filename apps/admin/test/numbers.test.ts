import { expect, it } from 'vitest';
import type { PackageRows } from '@sparcd/bucket';
import { inLanes, numbersOf, percent, totalOf } from '../src/numbers';

const rows = {
  deployments: [{ deploymentID: 'a_2026-10-01' }, { deploymentID: 'b_2026-11-02' }],
  media: [
    { mediaID: '1', fileMediatype: 'image/jpeg' },
    { mediaID: '2', fileMediatype: 'video/mp4' },
    { mediaID: '3', fileMediatype: 'image/jpeg' },
  ],
  observations: [{ mediaID: '1' }, { mediaID: '1' }, { mediaID: 'gone' }],
} as unknown as PackageRows;

it('counts each photo once, whoever tagged it', () => {
  const n = numbersOf(rows, [...rows.observations, ...rows.observations.slice(0, 1)]);
  expect(n).toEqual({ uploads: 2, photos: 3, videos: 1, tagged: 1, last: '2026-11-02' });
  expect(totalOf([n, { ...n, last: '2026-12-01' }])).toEqual({ uploads: 4, photos: 6, videos: 2, tagged: 2, last: '2026-12-01' });
  expect(numbersOf({ deployments: [], media: [] }, []).last).toBe('');
});

it('shows 0% and 100% only when exact', () => {
  const at = (tagged: number, photos: number) => percent({ uploads: 1, videos: 0, last: '', tagged, photos });
  expect([at(0, 0), at(0, 9), at(1, 5000), at(4999, 5000), at(5, 5), at(1, 3)]).toEqual(['', '0%', '1%', '99%', '100%', '33%']);
});

it('runs everything with no more than its lanes at once', async () => {
  let busy = 0;
  let most = 0;
  const done: number[] = [];
  await inLanes([1, 2, 3, 4, 5], 2, async (n) => {
    most = Math.max(most, ++busy);
    await Promise.resolve();
    busy--;
    done.push(n);
  });
  expect(most).toBe(2);
  expect(done.sort()).toEqual([1, 2, 3, 4, 5]);
});
