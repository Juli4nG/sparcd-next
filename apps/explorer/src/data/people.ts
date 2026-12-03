// Reading people's packages: the person's own and everyone's the gate lets
// them read. One package that can't be read never keeps the others out.

import {
  helperObservations,
  parseLab,
  parseSpecies,
  readLab,
  readPackage,
  type Deployment,
  type HelperTags,
  type Lab,
  type LabMember,
  type Media,
  type Observation,
  type PackageRows,
  type Session,
  type Species,
} from '@sparcd/bucket';
import type { ExplorerDb } from './cache';
import { createLimiter } from './limit';

/** One person's package as the Explorer counts it, helpers' tags included. */
export type LoadedPerson = { code: string; name: string; bucket: string; rows: PackageRows; checkedAt: number };

export type LabSettings = { lab: Lab; species: Species[] };

export type LabRead = { settings: LabSettings; people: LoadedPerson[]; /** Names of the people whose packages couldn't be read. */ failed: string[] };

/** Packages read at once. */
const PEOPLE_IN_FLIGHT = 4;

const isCopy = (d: Deployment) => /(^|\|)\s*share:/.test(d.deploymentGroups ?? '');

/**
 * The rows that count. Copies from a share are their owner's photos, so they
 * are left out with their photos. Someone who may not see a photo doesn't get
 * its rows either: the gate refuses them another person's photo that isn't
 * public, that anyone tagged Human, or whose file isn't its own.
 */
export function countedRows(rows: PackageRows, helpers: HelperTags[], seesAll: boolean): PackageRows {
  const deployments = rows.deployments.filter((d) => !isCopy(d));
  const uploads = new Set(deployments.map((d) => d.deploymentID));
  const people = new Set<string>();
  if (!seesAll) {
    for (const o of [...rows.observations, ...helpers.flatMap((h) => h.observations)]) if (o.observationType === 'human') people.add(o.mediaID);
  }
  const offered = (m: Media) => m.filePublic === 'true' && !people.has(m.mediaID) && m.filePath.startsWith(`Media/${m.mediaID}/`);
  const media = rows.media.filter((m) => uploads.has(m.deploymentID) && (seesAll || offered(m)));
  const kept = new Set(media.map((m) => m.mediaID));
  return { deployments, media, observations: tags(rows, helpers).filter((o) => kept.has(o.mediaID)) };
}

/** The tags that count: becomes `withHelperTags(rows, helpers)` from @sparcd/bucket. */
const tags = (rows: PackageRows, _helpers: HelperTags[]): Observation[] => rows.observations;

async function readPerson({ code, name, bucket }: LabMember, species: Species[], seesAll: boolean): Promise<LoadedPerson> {
  const rows = await readPackage(bucket);
  const helpers = await helperObservations(bucket, rows.media, species, rows.observations);
  return { code, name, bucket: bucket.name, rows: countedRows(rows, helpers, seesAll), checkedAt: Date.now() };
}

/**
 * Everyone's packages, this person's first. `onCached` gets what was read last
 * time, before anything is read. A person whose package can't be read now
 * keeps last time's rows, and is named in `failed`.
 */
export async function openLab(
  session: Session,
  db: ExplorerDb,
  { onCached, onProgress }: { onCached?: (read: LabRead) => void; onProgress?: (done: number, total: number) => void } = {},
): Promise<LabRead> {
  const [lab, labText, speciesText, cached] = await Promise.all([
    readLab(session),
    session.settings.getText('lab.json'),
    session.settings.getText('species.json'),
    db.cached(session.code),
  ]);
  const settings = { lab: parseLab(labText!), species: parseSpecies(speciesText ?? '[]') };
  const members: LabMember[] = [{ name: session.name, code: session.code, bucket: session.bucket }, ...lab.people];
  const before = members.flatMap((m) => cached.get(m.bucket.name) ?? []);
  if (before.length) onCached?.({ settings, people: before, failed: [] });

  const run = createLimiter(PEOPLE_IN_FLIGHT);
  let done = 0;
  const failed: string[] = [];
  const read = await Promise.all(
    members.map((member) =>
      run(async () => {
        try {
          return await readPerson(member, settings.species, session.admin || member.code === session.code);
        } catch {
          failed.push(member.name);
          return cached.get(member.bucket.name) ?? null;
        } finally {
          onProgress?.(++done, members.length);
        }
      }),
    ),
  );
  const people = read.filter((p) => p !== null);
  await db.keep(session.code, people);
  return { settings, people, failed };
}
