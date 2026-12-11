import { S3Error, helperObservations, limited, parseSpecies, readLab, readPackageCached, type Deployment, type LabMember, type Session } from '@sparcd/bucket';
import { ownUploads, type Counts } from './uploads';

/**
 * Someone else's upload in Everyone's: tagged counts everyone's tags, and `mine` is how many of its photos this person tagged.
 * `paused` when its owner is paused, which nobody may tag (GATE.md, Lab tagging).
 */
export type LabUpload = { deployment: Deployment; counts: Counts; by: LabMember; mine: number; paused: boolean };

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
 * Everyone else's uploads, as the Tagger counts them (FORMAT.md, Lab tagging): a photo is tagged once the owner or
 * anyone helping has tagged it. Empty when the lab doesn't tag together.
 */
export async function readLabUploads(session: Session): Promise<LabUploads> {
  const { tagging, people } = await readLab(session);
  if (!tagging) return { uploads: [], failed: [] };
  const [species, paused] = await Promise.all([session.settings.getText('species.json').then((t) => parseSpecies(t ?? '[]')), pausedPeople(session)]);
  const failed: LabMember[] = [];
  const uploads = await limited(people, PEOPLE, async (by) => {
    try {
      const rows = await readPackageCached(by.bucket);
      const helpers = await helperObservations(by.bucket, rows.media, species, rows.observations, undefined, session.admin);
      const tagged = new Set([rows.observations, ...helpers.map((h) => h.observations)].flat().map((o) => o.mediaID));
      const mine = new Set(helpers.find((h) => h.code === session.code)?.observations.map((o) => o.mediaID));
      const list = new Map(
        ownUploads(rows.deployments).map((d): [string, LabUpload] => [d.deploymentID, { deployment: d, counts: { files: 0, videos: 0, tagged: 0 }, by, mine: 0, paused: paused.has(by.code) }]),
      );
      for (const m of rows.media) {
        const u = list.get(m.deploymentID);
        if (!u) continue;
        u.counts.files++;
        if (m.fileMediatype.startsWith('video/')) u.counts.videos++;
        if (tagged.has(m.mediaID)) u.counts.tagged++;
        if (mine.has(m.mediaID)) u.mine++;
      }
      // An upload still being written has its deployment before any of its photos.
      return [...list.values()].filter((u) => u.counts.files > 0);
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
