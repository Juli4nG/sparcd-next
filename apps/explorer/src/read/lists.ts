// Reading the lab: which lists there are, then each person's, downloading only
// the ones that changed. One package that can't be read never keeps the others out.

import { REMOVALS, S3Error, limited, readLab, type Bucket, type LabMember, type Session } from '@sparcd/bucket';

/** One file as it was last downloaded. The same object as before means it hasn't changed. */
export type File = { etag: string; text: string };

/** One person's files by key: their lists, and helpers' tags. None for someone with no uploads. */
export type Package = { code: string; name: string; bucket: string; seesAll: boolean; files: Map<string, File> };

export type Lab = { members: LabMember[]; lab: string; species: string; sites: string };

export type Lists = {
  lab: Lab;
  /** Who reads, by person code. */
  reader: string;
  people: Package[];
  /** Names of the people whose files couldn't be read. */
  failed: string[];
  /** Of those, the buckets that didn't refuse: what is here of them may still be what they hold. */
  unreached: string[];
  /** Differs whenever anything the model is made from does. */
  version: string;
};

/** Packages read at once, and one package's files. */
const PEOPLE_IN_FLIGHT = 10;
const FILES_IN_FLIGHT = 6;

const TABLES = ['deployments.csv', 'media.csv', 'observations.csv'];
const TAGS = /^(shared\/[^/]+\/)?tags\/.+\.csv$/;

/** The gate says no, rather than the network or the storage. */
export const refuses = (err: unknown) => err instanceof S3Error && (err.status === 401 || err.status === 403);

export const pathOf = (bucket: string, key: string) => `${bucket}/${key}`;

/** Whose packages this person may read, theirs first, and the lab's settings. */
export async function readWho(session: Session): Promise<Lab> {
  const [others, lab, species, sites] = await Promise.all([
    readLab(session),
    session.settings.getText('lab.json'),
    session.settings.getText('species.json'),
    // The gate refuses a partner a list it can't filter (GATE.md). Their own uploads still show.
    session.settings.getText('sites.csv').catch((err) => {
      if (refuses(err)) return null;
      throw err;
    }),
  ]);
  return { members: [{ name: session.name, code: session.code, bucket: session.bucket }, ...others.people], lab: lab!, species: species ?? '[]', sites: sites ?? '' };
}

type Meter = { expect: (bytes: number) => void; got: (bytes: number) => void };

/** `had` gives what is here already of a path. `onProgress` hears how much of the download is done, or null while that isn't known. */
export async function readLists(session: Session, lab: Lab, had: (path: string) => File | undefined, onProgress: (done: number | null) => void): Promise<Lists> {
  let [expected, got, listed] = [0, 0, 0];
  const meter: Meter = {
    expect: (bytes) => {
      expected += bytes;
      listed++;
    },
    got: (bytes) => {
      got += bytes;
      onProgress(listed === lab.members.length && expected ? got / expected : null);
    },
  };
  const failed: string[] = [];
  const unreached: string[] = [];
  const read = await limited(lab.members, PEOPLE_IN_FLIGHT, async ({ code, name, bucket }) => {
    const seesAll = session.admin || code === session.code;
    try {
      const files = seesAll ? await readWhole(bucket, had, meter) : await readShown(bucket, had);
      return { code, name, bucket: bucket.name, seesAll, files };
    } catch (err) {
      failed.push(name);
      if (!refuses(err)) unreached.push(bucket.name);
      return null;
    }
  });
  // What a package given up on is still downloading counts for nothing now.
  onProgress = () => {};
  const people = read.filter((p) => p !== null && p.files.size > 0) as Package[];
  const version = JSON.stringify([
    lab.lab,
    lab.species,
    lab.sites,
    failed,
    people.map((p) => [p.code, p.name, [...p.files].map(([key, { etag }]) => [key, etag]).sort(([a], [b]) => (a < b ? -1 : 1))]),
  ]);
  return { lab, reader: session.code, people, failed, unreached, version };
}

type Had = (path: string) => File | undefined;

async function get(files: Map<string, File>, bucket: Bucket, key: string, had: Had, onBytes?: (bytes: number) => void): Promise<'same' | void> {
  const before = had(pathOf(bucket.name, key));
  const now = await bucket.getIfChanged(key, before?.etag ?? null, onBytes);
  if (now === null) return;
  files.set(key, now === 'same' ? before! : now);
  if (now === 'same') return now;
}

/** The person's own package, or anyone's for an admin: one listing says what is there and how big it is. */
async function readWhole(bucket: Bucket, had: Had, meter: Meter): Promise<Map<string, File>> {
  const files = new Map<string, File>();
  const there = (await bucket.listFiles()).filter(({ key }) => TABLES.includes(key) || key === 'shares.json' || key === REMOVALS || TAGS.test(key));
  const wanted = there.some(({ key }) => key === TABLES[0]) ? there : [];
  meter.expect(wanted.reduce((n, { size }) => n + size, 0));
  await limited(wanted, FILES_IN_FLIGHT, async ({ key, size }) => {
    if ((await get(files, bucket, key, had, meter.got)) === 'same') meter.got(size);
  });
  return files;
}

/** Someone else's package as the gate shows it to this login, which may list only helpers' tags there. */
async function readShown(bucket: Bucket, had: Had): Promise<Map<string, File>> {
  const files = new Map<string, File>();
  const [deployments, ...rest] = TABLES;
  await get(files, bucket, deployments, had);
  // Someone with no uploads yet has no other files.
  if (!/\n./.test(files.get(deployments)?.text ?? '')) return new Map();
  const tags = async () =>
    limited(await bucket.listKeys('tags/'), FILES_IN_FLIGHT, async (key) => {
      try {
        await get(files, bucket, key, had);
      } catch (err) {
        // The gate refuses a file it can't filter (GATE.md, Lab tagging); the other helpers' still count.
        if (!refuses(err)) throw err;
      }
    });
  await Promise.all([...rest.map((key) => get(files, bucket, key, had)), tags()]);
  return files;
}
