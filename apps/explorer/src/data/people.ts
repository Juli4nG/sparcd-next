// Reading people's packages: the person's own and everyone's the gate lets
// them read. One package that can't be read never keeps the others out.

import {
  helperObservations,
  humanPhotos,
  isShared,
  limited,
  parseLab,
  parseSpecies,
  readLab,
  readPackageCached,
  withHelperTags,
  type HelperTags,
  type Lab,
  type LabMember,
  type Media,
  type PackageRows,
  type Session,
  type Species,
} from '@sparcd/bucket';

/**
 * One person's package as the Explorer counts it, helpers' tags included. A
 * collection read from the old SPARC'd storage has `old`, with the URL of the
 * server its photos are on.
 */
export type LoadedPerson = { code: string; name: string; bucket: string; rows: PackageRows; old?: { storage: string } };

export type LabSettings = { lab: Lab; species: Species[] };

export type LabRead = { settings: LabSettings; people: LoadedPerson[]; /** Names of the people whose packages couldn't be read. */ failed: string[] };

/** Packages read at once. */
const PEOPLE_IN_FLIGHT = 4;

/**
 * The rows that count. Copies from a share are their owner's photos, so they
 * are left out with their photos. Someone who may not see a photo doesn't get
 * its rows either: the gate refuses them another person's photo that isn't
 * public, that anyone tagged Human, or whose file isn't its own.
 */
export function countedRows(rows: PackageRows, helpers: HelperTags[], seesAll: boolean): PackageRows {
  const deployments = rows.deployments.filter((d) => !isShared(d));
  const uploads = new Set(deployments.map((d) => d.deploymentID));
  const people = humanPhotos(rows.observations, ...helpers.map((h) => h.observations));
  const offered = (m: Media) => m.filePublic === 'true' && !people.has(m.mediaID) && m.filePath.startsWith(`Media/${m.mediaID}/`);
  const media = rows.media.filter((m) => uploads.has(m.deploymentID) && (seesAll || offered(m)));
  const kept = new Set(media.map((m) => m.mediaID));
  return { deployments, media, observations: withHelperTags(rows, helpers).filter((o) => kept.has(o.mediaID)) };
}

async function readPerson({ code, name, bucket }: LabMember, species: Species[], seesAll: boolean): Promise<LoadedPerson> {
  const rows = await readPackageCached(bucket);
  const helpers = await helperObservations(bucket, rows.media, species, rows.observations, undefined, seesAll);
  return { code, name, bucket: bucket.name, rows: countedRows(rows, helpers, seesAll) };
}

// Rows of a table that didn't change are the very objects read before; helpers' tags are made again, field for field.
const sameRow = (a: object, b: object) =>
  a === b || (Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => (b as Record<string, unknown>)[k] === v));
const sameRows = (a: object[], b: object[]) => a.length === b.length && a.every((row, i) => sameRow(row, b[i]));

/** A read brought just what is shown already: the model needn't be built again. */
export function sameRead(settings: LabSettings | null, loaded: LoadedPerson[], next: { settings: LabSettings; people: LoadedPerson[] }): boolean {
  const { people } = next;
  return (
    JSON.stringify(settings) === JSON.stringify(next.settings) &&
    loaded.length === people.length &&
    loaded.every((p, i) => {
      const q = people[i];
      const { rows } = p;
      return p.code === q.code && p.name === q.name && p.bucket === q.bucket && sameRows(rows.deployments, q.rows.deployments) && sameRows(rows.media, q.rows.media) && sameRows(rows.observations, q.rows.observations);
    })
  );
}

/**
 * Everyone's packages, this person's first. A person whose package can't be
 * read is left out and named in `failed`. Nothing is kept on the device:
 * other people's rows last only as long as the sign-in.
 */
export async function openLab(session: Session, onProgress?: (done: number, total: number) => void): Promise<LabRead> {
  const [lab, labText, speciesText] = await Promise.all([
    readLab(session),
    session.settings.getText('lab.json'),
    session.settings.getText('species.json'),
  ]);
  const settings = { lab: parseLab(labText!), species: parseSpecies(speciesText ?? '[]') };
  const members: LabMember[] = [{ name: session.name, code: session.code, bucket: session.bucket }, ...lab.people];

  let done = 0;
  const failed: string[] = [];
  const read = await limited(members, PEOPLE_IN_FLIGHT, async (member) => {
    try {
      return await readPerson(member, settings.species, session.admin || member.code === session.code);
    } catch {
      failed.push(member.name);
      return null;
    } finally {
      onProgress?.(++done, members.length);
    }
  });
  return { settings, people: read.filter((p) => p !== null), failed };
}
