import { helperObservations, limited, parseSpecies, readLab, readPackageCached, type Deployment, type LabMember, type Session } from '@sparcd/bucket';
import { ownUploads, type Counts } from './uploads';

/** Someone else's upload in Everyone's: tagged counts everyone's tags, and `mine` is how many of its photos this person tagged. */
export type LabUpload = { deployment: Deployment; counts: Counts; by: LabMember; mine: number };

/** `failed` names the people whose uploads couldn't be read. */
export type LabUploads = { uploads: LabUpload[]; failed: LabMember[] };

const PEOPLE = 4;

/**
 * Everyone else's uploads, as the Tagger counts them (FORMAT.md, Lab tagging): a photo is tagged once the owner or
 * anyone helping has tagged it. Empty when the lab doesn't tag together.
 */
export async function readLabUploads(session: Session): Promise<LabUploads> {
  const [{ tagging, people }, species] = await Promise.all([readLab(session), session.settings.getText('species.json').then((t) => parseSpecies(t ?? '[]'))]);
  if (!tagging) return { uploads: [], failed: [] };
  const failed: LabMember[] = [];
  const uploads = await limited(people, PEOPLE, async (by) => {
    try {
      const rows = await readPackageCached(by.bucket);
      const helpers = await helperObservations(by.bucket, rows.media, species, rows.observations, undefined, session.admin);
      const tagged = new Set([rows.observations, ...helpers.map((h) => h.observations)].flat().map((o) => o.mediaID));
      const mine = new Set(helpers.find((h) => h.code === session.code)?.observations.map((o) => o.mediaID));
      const list = new Map(ownUploads(rows.deployments).map((d): [string, LabUpload] => [d.deploymentID, { deployment: d, counts: { files: 0, videos: 0, tagged: 0 }, by, mine: 0 }]));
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
