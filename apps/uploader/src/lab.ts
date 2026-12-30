import { S3Error, helperObservations, limited, parseSpecies, readLab, readPackageShown, uploadingCount, type Deployment, type LabMember, type Session } from '@sparcd/bucket';
import { ownUploads, type Counts } from './uploads';

/**
 * Someone else's upload in Everyone's: tagged counts everyone's tags, and `mine` is how many of its photos this person tagged.
 * `taggable` when this person may tag it: `/-/lab` says they tag, and its owner isn't paused, whom nobody may tag (GATE.md, Lab tagging).
 */
export type LabUpload = { deployment: Deployment; counts: Counts; by: LabMember; mine: number; taggable: boolean };

/** `failed` names the people whose uploads couldn't be read. */
export type LabUploads = { uploads: LabUpload[]; failed: LabMember[] };

const PEOPLE = 4;

/** Paused people, by code. Only an admin reads their uploads (GATE.md, `/-/lab`), and the gate takes nobody's tags into them. */
async function pausedPeople(session: Session): Promise<Set<string>> {
  if (!session.admin) return new Set();
  const res = await session.gate('/-/admin/people');
  if (!res.ok) throw new S3Error(res.status, `/-/admin/people ${res.status}`);
  const people = (await res.json()) as { code: string; status: string }[];
  return new Set(people.filter((p) => p.status === 'paused').map((p) => p.code));
}

/**
 * The uploads of everyone else `/-/lab` lists, as the Tagger counts them (FORMAT.md, Lab tagging): a photo is tagged once
 * the owner or anyone helping has tagged it. Someone who sees an area but doesn't tag it gets them all with no way to tag.
 */
export async function readLabUploads(session: Session): Promise<LabUploads> {
  const { tagging, people } = await readLab(session);
  if (!people.length) return { uploads: [], failed: [] };
  const [species, paused] = await Promise.all([session.settings.getText('species.json').then((t) => parseSpecies(t ?? '[]')), pausedPeople(session)]);
  const failed: LabMember[] = [];
  const uploads = await limited(people, PEOPLE, async (by) => {
    try {
      const rows = await readPackageShown(by.bucket, session.admin);
      const helpers = await helperObservations(by.bucket, rows.media, species, rows.observations, undefined, session.admin, session.code);
      const tagged = new Set([rows.observations, ...helpers.map((h) => h.observations)].flat().map((o) => o.mediaID));
      const mine = new Set(helpers.find((h) => h.code === session.code)?.observations.map((o) => o.mediaID));
      const list = new Map(
        ownUploads(rows.deployments).map((d): [string, LabUpload] => [d.deploymentID, { deployment: d, counts: { files: 0, videos: 0, tagged: 0 }, by, mine: 0, taggable: tagging && !paused.has(by.code) }]),
      );
      for (const m of rows.media) {
        const u = list.get(m.deploymentID);
        if (!u) continue;
        u.counts.files++;
        if (m.fileMediatype.startsWith('video/')) u.counts.videos++;
        // One a helper tagged Human comes as not public, without that tag (GATE.md, Lab tagging).
        if (tagged.has(m.mediaID) || m.filePublic !== 'true') u.counts.tagged++;
        if (mine.has(m.mediaID)) u.mine++;
      }
      // An upload still being written has its deployment before any of its photos. An admin sees it with its count.
      return [...list.values()].filter((u) => u.counts.files > 0 || (session.admin && uploadingCount(u.deployment) !== undefined));
    } catch {
      failed.push(by);
      return [];
    }
  });
  return { uploads: uploads.flat(), failed };
}

const reads = new WeakMap<Session, Promise<LabUploads>>();

/** `readLabUploads` once for each sign-in while the page is open: Home goes and comes back around each upload. */
export function readLabUploadsOnce(session: Session): Promise<LabUploads> {
  return reads.get(session) ?? reads.set(session, readLabUploads(session)).get(session)!;
}
