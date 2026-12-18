// The newest copy of everything backed up, as one encrypted file to keep away
// from the server, and what can be asked of a copy wherever it is. Nothing but
// Node's own modules here, so a computer that only keeps the files needs no
// install.

import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const MAGIC = Buffer.from('SPARCDBACKUP1\n');
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Backups run every hour, so an older one means runs are failing or stopped. */
const STALE_MS = 3 * 3600_000;

const fileKey = (dataKey) => Buffer.from(hkdfSync('sha256', dataKey, '', 'sparcd-next/backup-file/v1', 32));

const framed = (bytes) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return [length, bytes];
};

/**
 * The file in pieces: the marker, an IV, then AES-256-GCM over the index and
 * each stored file, every part behind its length. `read(sha256)` gives a stored
 * file's gzipped bytes.
 */
export async function* sealBackup(dataKey, { status, sets }, read) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', fileKey(dataKey), iv).setAAD(MAGIC);
  yield Buffer.concat([MAGIC, iv]);
  const hashes = [...new Set(sets.flatMap(({ set }) => Object.values(set.files).map((f) => f.sha256)))];
  for (const part of framed(Buffer.from(JSON.stringify({ status, sets, hashes })))) yield cipher.update(part);
  for (const sha256 of hashes) for (const part of framed(await read(sha256))) yield cipher.update(part);
  yield cipher.final();
  yield cipher.getAuthTag();
}

/** A sealed file's contents, as a source `copyOf`, `checkBackups` and a restore read from. */
export function openBackup(dataKey, bytes) {
  if (!bytes.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('this is not a SPARC\'d backup file');
  const start = MAGIC.length + IV_BYTES;
  const decipher = createDecipheriv('aes-256-gcm', fileKey(dataKey), bytes.subarray(MAGIC.length, start))
    .setAAD(MAGIC).setAuthTag(bytes.subarray(-TAG_BYTES));
  let plain;
  try {
    plain = Buffer.concat([decipher.update(bytes.subarray(start, -TAG_BYTES)), decipher.final()]);
  } catch {
    throw new Error('the backup file is damaged or cut short, or was made with another DATA_KEY');
  }
  let at = 0;
  const next = () => {
    const from = at + 4;
    at = from + plain.readUInt32BE(at);
    return plain.subarray(from, at);
  };
  const { status, sets, hashes } = JSON.parse(next().toString('utf8'));
  const files = new Map(hashes.map((sha256) => [sha256, next()]));
  return {
    status: async () => status,
    copies: async () => sets.map(({ who, at: time }) => ({ who, at: time })),
    set: async ({ who, at: time }) => sets.find((s) => s.who === who && s.at === time).set,
    file: async (sha256) => files.get(sha256),
  };
}

/** A saved file's bytes, refused unless they are the ones that were saved. */
export async function copyOf(source, sha256) {
  const bytes = gunzipSync(await source.file(sha256));
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`the saved copy ${sha256} is damaged`);
  return bytes;
}

const count = (n, one) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
export const describeSet = ({ files, rows, problems }) => [
  count(Object.keys(files).length, 'file'),
  ...(rows ? [count(rows['media.csv'] ?? 0, 'photo'), count(rows['observations.csv'] ?? 0, 'tag row')] : []),
  ...problems.map((p) => `PROBLEM: ${p}`),
].join('\t');

/** The last of each person's copies, oldest first in `copies` as names sort. */
export function newestCopies(copies) {
  const newest = new Map();
  for (const copy of [...copies].sort((a, b) => (a.at < b.at ? -1 : 1))) newest.set(copy.who, copy);
  return [...newest.values()].sort((a, b) => (a.who < b.who ? -1 : 1));
}

/** Says how the backups stand. True when the last run is recent and found nothing wrong. */
export async function checkBackups(source, say, now = Date.now()) {
  const status = await source.status();
  if (!status) {
    say('PROBLEM: no backup has run yet');
    return false;
  }
  const stale = now - Date.parse(status.at) > STALE_MS;
  say(`last run ${status.at}${stale ? '\tPROBLEM: over 3 hours ago' : ''}`);
  for (const copy of newestCopies(await source.copies())) {
    say(`${copy.who}\t${copy.at}\t${describeSet(await source.set(copy))}`);
  }
  for (const problem of status.problems) say(`PROBLEM: ${problem}`);
  return !stale && status.problems.length === 0;
}
