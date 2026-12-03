import { helperObservations, readPackage, type Bucket, type Media, type Observation, type PackageRows, type Species } from '@sparcd/bucket';

export type Numbers = { uploads: number; photos: number; videos: number; tagged: number; last: string };

/** `observations` are the owner's tags and their helpers'. A photo someone marked as empty counts as tagged. */
export function numbersOf({ deployments, media }: Pick<PackageRows, 'deployments' | 'media'>, observations: Observation[]): Numbers {
  const tagged = new Set(observations.map((o) => o.mediaID));
  return {
    uploads: deployments.length,
    photos: media.length,
    videos: media.filter((m: Media) => m.fileMediatype.startsWith('video/')).length,
    tagged: media.filter((m: Media) => tagged.has(m.mediaID)).length,
    last: deployments.map((d) => d.deploymentID.slice(-10)).sort().at(-1) ?? '',
  };
}

export const totalOf = (rows: Numbers[]): Numbers =>
  rows.reduce(
    (t, n) => ({
      uploads: t.uploads + n.uploads,
      photos: t.photos + n.photos,
      videos: t.videos + n.videos,
      tagged: t.tagged + n.tagged,
      last: n.last > t.last ? n.last : t.last,
    }),
    { uploads: 0, photos: 0, videos: 0, tagged: 0, last: '' },
  );

/** Whole percent, with 100 only when every photo is tagged and 0 only when none is. */
export const percent = ({ tagged, photos }: Numbers): string => {
  if (!photos || !tagged) return photos ? '0%' : '';
  if (tagged === photos) return '100%';
  return `${Math.min(99, Math.max(1, Math.round((tagged / photos) * 100)))}%`;
};

export async function readNumbers(bucket: Bucket, species: Species[]): Promise<Numbers> {
  const rows = await readPackage(bucket);
  const helpers = await helperObservations(bucket, rows.media, species, rows.observations);
  return numbersOf(rows, [...rows.observations, ...helpers.flatMap((h) => h.observations)]);
}

/** Runs `work` on every item, `lanes` at a time. `work` handles its own failures. */
export async function inLanes<T>(items: T[], lanes: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: lanes }, lane));
}
