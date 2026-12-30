import { parseTable, sameRows, serializeTable, sortTable, type PackageRows, type Table } from './csv';
import { buildDatapackage } from './datapackage';
import { newShareId, thumbKey } from './ids';
import { helperObservations } from './lab';
import { shareTables, type ShareRecipe } from './rows';
import type { Lab } from './settings';
import type { Bucket, Reads } from './storage';
import { formatInZone } from './times';

export type About = { personName: string; lab: Lab };

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** One writer per bucket across this browser's tabs (the Uploader and the Tagger share an origin). */
export const exclusive = <T>(bucket: Bucket, fn: () => Promise<T>): Promise<T> =>
  globalThis.navigator?.locks ? (navigator.locks.request(`sparcd-next:${bucket.name}`, fn) as Promise<T>) : fn();

async function readFile<T extends Table>(bucket: Bucket, table: T) {
  const text = await bucket.getText(`${table}.csv`);
  return { text, rows: text === null ? ([] as unknown as PackageRows[T]) : parseTable(table, text) };
}

export async function readTable<T extends Table>(bucket: Bucket, table: T): Promise<PackageRows[T]> {
  return (await readFile(bucket, table)).rows;
}

export async function readPackage(bucket: Bucket): Promise<PackageRows> {
  const [deployments, media, observations] = await Promise.all([
    readTable(bucket, 'deployments'),
    readTable(bucket, 'media'),
    readTable(bucket, 'observations'),
  ]);
  return { deployments, media, observations };
}

/**
 * Rows of their own. The cache must keep exactly what storage holds, and screens and merges edit rows in
 * place, so rows never pass between the cache and anyone else. Every field is a string: a shallow copy is whole.
 */
const detach = <A extends object[]>(rows: A): A => rows.map((r) => ({ ...r })) as A;

const cachedTable = async <T extends Table>(bucket: Bucket, table: T): Promise<PackageRows[T]> => {
  const rows = await bucket.getCached(`${table}.csv`, (text) => parseTable(table, text));
  return (rows ? detach(rows) : []) as PackageRows[T];
};

/** `readPackage` for a screen that reads it again and again: a table that hasn't changed isn't downloaded or parsed again. */
export async function readPackageCached(bucket: Bucket): Promise<PackageRows> {
  const deployments = await cachedTable(bucket, 'deployments');
  // Someone with no uploads yet has no tables, and asking again for each would be a stream of 404s.
  if (!deployments.length) return { deployments, media: [], observations: [] };
  const [media, observations] = await Promise.all([cachedTable(bucket, 'media'), cachedTable(bucket, 'observations')]);
  return { deployments, media, observations };
}

type Change<T extends Table> = (current: PackageRows[T]) => PackageRows[T];
export type Changes = {
  /** `media` is media.csv as read under the lock, before this save's own media change. */
  deployments?: (current: PackageRows['deployments'], media: PackageRows['media']) => PackageRows['deployments'];
  /** `observations` is observations.csv as read under the lock: the same rows this save's own observations change gets. */
  media?: (current: PackageRows['media'], observations: PackageRows['observations']) => PackageRows['media'];
  observations?: Change<'observations'>;
  /** Called once the tables are stored, with only datapackage.json left to write. */
  stored?: () => void;
};

/**
 * The table as storage has it now, or null when it's missing. Storage is asked every time, but a file
 * unchanged since this page last read or wrote it isn't downloaded or parsed again (`getCached`).
 */
const storedTable = async <T extends Table>(bucket: Bucket, table: T): Promise<PackageRows[T] | null> => {
  const rows = await bucket.getCached(`${table}.csv`, (text) => parseTable(table, text));
  return rows && (detach(rows) as PackageRows[T]);
};

/**
 * Re-read, merge, write the whole file when the merge changed it. A missing file is written even without
 * a change. A tags-only save changes only observations.csv, and on a big package media.csv is megabytes.
 * The merge gets its own copy, so one that edits rows in place still differs from what was read.
 */
async function saveTable<T extends Table>(bucket: Bucket, table: T, change?: Change<T>, read = storedTable(bucket, table)) {
  const current = await read;
  const base = current ?? ([] as unknown as PackageRows[T]);
  const rows = change ? change(detach(base) as PackageRows[T]) : base;
  if (current === null || !sameRows(table, current, rows)) {
    const sorted = sortTable(table, rows);
    await bucket.putCached(`${table}.csv`, serializeTable(table, sorted), detach(sorted));
  }
  return rows;
}

/**
 * The one write path for package files: deployments, media, observations
 * (each re-read under the lock before its merge), then datapackage.json. Photo files
 * must already be stored. Returns the rows as written.
 */
export function savePackage(bucket: Bucket, changes: Changes, about: About): Promise<PackageRows> {
  return exclusive(bucket, async () => {
    // Read first, so a deployment change can follow only the media rows this save really adds.
    const before = await storedTable(bucket, 'media');
    const change = changes.deployments;
    const deployments = await saveTable(bucket, 'deployments', change && ((d) => change(d, detach(before ?? []))));
    // One read for both changes: a photo whose tags a save leaves as stored must keep its filePublic too.
    const tagged = await storedTable(bucket, 'observations');
    const changeMedia = changes.media;
    const media = await saveTable(bucket, 'media', changeMedia && ((m) => changeMedia(m, detach(tagged ?? []))), Promise.resolve(before));
    const observations = await saveTable(bucket, 'observations', changes.observations, Promise.resolve(tagged));
    changes.stored?.();
    const datapackage = buildDatapackage({ name: bucket.name, ...about, deployments, observations });
    await bucket.putText('datapackage.json', json(datapackage));
    return { deployments, media, observations };
  });
}

const WEEK = 604_800;

/** The share recipes in `shares.json`, oldest first. */
export const readShares = async (bucket: Reads): Promise<ShareRecipe[]> =>
  (JSON.parse((await bucket.getText('shares.json')) ?? '{"shares":[]}') as { shares: ShareRecipe[] }).shares;

/**
 * Generates `shared/<id>/` from the owner's current rows and returns the signed URL of
 * its datapackage.json. The link to hand out is
 * `<origin>/tag/#share=<encodeURIComponent(url)>`.
 */
export function writeShare(bucket: Bucket, share: ShareRecipe, about: About): Promise<string> {
  return exclusive(bucket, async () => writeShareFiles(bucket, await readPackage(bucket), share, about));
}

async function writeShareFiles(bucket: Bucket, rows: PackageRows, share: ShareRecipe, about: About): Promise<string> {
  const dir = `shared/${share.id}`;
  const sign = (key: string) => bucket.presignGet(key, { expiresSeconds: WEEK });
  const media = rows.media.filter((m) => share.deploymentIDs.includes(m.deploymentID));
  const helpers = (await Promise.all(share.deploymentIDs.map((id) => helperObservations(bucket, media, [], rows.observations, id)))).flat();
  const tables = shareTables(rows, share, helpers.flatMap((h) => h.observations));
  const thumbs: Record<string, string> = {};
  for (const m of tables.media) {
    m.filePath = await sign(m.filePath);
    thumbs[m.mediaID] = await sign(thumbKey(m.mediaID));
  }
  const tableNames: Table[] = ['deployments', 'media', 'observations'];
  const sharePaths = {} as Record<Table, string>;
  for (const table of tableNames) {
    await bucket.putText(`${dir}/${table}.csv`, serializeTable(table, tables[table]));
    sharePaths[table] = await sign(`${dir}/${table}.csv`);
  }
  await bucket.putText(`${dir}/thumbs.json`, json(thumbs));
  const shareThumbs = await sign(`${dir}/thumbs.json`);
  const name = `${bucket.name}-share-${share.id}`;
  const datapackage = buildDatapackage({ name, ...about, ...tables, sharePaths, shareThumbs });
  await bucket.putText(`${dir}/datapackage.json`, json(datapackage));
  return sign(`${dir}/datapackage.json`);
}

/**
 * Shares one card for 7 days: writes its share package and appends a recipe to
 * `shares.json`, under the same lock as package saves. Returns the signed URL
 * of the share's datapackage.json.
 */
export function createShare(bucket: Bucket, deploymentID: string, about: About, now = Date.now()): Promise<string> {
  return exclusive(bucket, async () => {
    const at = (ms: number) => formatInZone(ms, about.lab.timeZone);
    const share: ShareRecipe = {
      id: newShareId(),
      createdAt: at(now),
      expiresAt: at(now + WEEK * 1000),
      deploymentIDs: [deploymentID],
      positionDecimals: 1,
      image: 'view',
    };
    const shares = await readShares(bucket);
    const url = await writeShareFiles(bucket, await readPackage(bucket), share, about);
    await bucket.putText('shares.json', json({ shares: [...shares, share] }));
    return url;
  });
}
