import {
  helperObservations,
  humanPhotos,
  labTagsKey,
  limited,
  newestFirst,
  parseTable,
  readLab,
  readPackageCached,
  S3Error,
  withHelperTags,
  type Deployment,
  type HelperTags,
  type LabMember,
  type Media,
  type PackageRows,
  type Session,
  type Species,
} from '@sparcd/bucket';
import { inOrder, queueOf, type Filters } from '../queue';
import { bucketImages, byTime, cardSummaries, loadSettings, ownCards, readCards, summaryOf, type Card, type CardSummary } from './card';
import { draftKey, readDraft } from './draft';
import { tagsFromRows, type PhotoTag } from './tags';

/** What this person may tag of someone else's upload, and their own tags on it. */
export type LabUpload = { deployment: Deployment; photos: Media[]; tags: Map<string, PhotoTag[]> };

/**
 * The uploads of one package that the person with this `code` may tag (FORMAT.md, Lab tagging): public photos nobody
 * else has tagged, without those anyone else tagged Human. Photos they tagged themselves, or whose tags in `unsaved` still
 * wait to be saved, stay theirs.
 */
export function labUploads(rows: PackageRows, helpers: HelperTags[], code: string, unsaved = new Set<string>()): LabUpload[] {
  const tags = tagsFromRows(helpers.find((h) => h.code === code)?.observations ?? []);
  const others = [rows.observations, ...helpers.filter((h) => h.code !== code).map((h) => h.observations)];
  const human = humanPhotos(...others);
  const taken = new Set(others.flatMap((list) => list.map((o) => o.mediaID)));
  const photos = new Map<string, Media[]>();
  for (const m of rows.media) {
    const mine = tags.has(m.mediaID) || unsaved.has(m.mediaID);
    if (m.filePublic !== 'true' || !m.filePath.startsWith(`Media/${m.mediaID}/`) || human.has(m.mediaID) || (taken.has(m.mediaID) && !mine)) continue;
    const list = photos.get(m.deploymentID);
    if (list) list.push(m);
    else photos.set(m.deploymentID, [m]);
  }
  return ownCards(rows.deployments).flatMap((deployment) => {
    const left = photos.get(deployment.deploymentID);
    return left ? [{ deployment, photos: left, tags }] : [];
  });
}

const PEOPLE = 4;

/** Paused people, by code. Only an admin reads their uploads (GATE.md, `/-/lab`), and the gate takes nobody's tags into them. */
async function pausedPeople(session: Session): Promise<Set<string>> {
  if (!session.admin) return new Set();
  const res = await session.gate('/-/admin/people');
  if (!res.ok) throw new S3Error(res.status, `/-/admin/people ${res.status}`);
  const people = (await res.json()) as { code: string; status: string }[];
  return new Set(people.filter((p) => p.status === 'paused').map((p) => p.code));
}

/** `failed` names the people whose uploads couldn't be read; the others' are still here. */
export type LabCards = { cards: CardSummary[]; failed: LabMember[] };

/**
 * Everyone else's uploads, newest first. Each counts all its photos; the untagged ones are those nobody has tagged, which
 * are what's left for this person, and `mine` is how many this person tagged there.
 */
export async function readLabCards(session: Session, species: Species[]): Promise<LabCards> {
  const { tagging, people } = await readLab(session);
  if (!tagging) return { cards: [], failed: [] };
  const paused = await pausedPeople(session);
  const failed: LabMember[] = [];
  const cards = await limited(people, PEOPLE, async (by) => {
    try {
      const rows = await readPackageCached(by.bucket);
      const helpers = await helperObservations(by.bucket, rows.media, species, rows.observations, undefined, session.admin);
      const left = new Map(labUploads(rows, helpers, session.code).map((u) => [u.deployment.deploymentID, summaryOf(u.deployment, u.photos, u.tags)]));
      return cardSummaries(rows)
        .filter((c) => c.photos > 0)
        .map((c) => {
          const theirs = left.get(c.deployment.deploymentID);
          const untagged = theirs?.untagged ?? 0;
          return { ...c, tagged: c.photos - untagged, untagged, untaggedVideos: theirs?.untaggedVideos ?? 0, by, mine: theirs?.tagged ?? 0, paused: paused.has(by.code) };
        });
    } catch {
      failed.push(by);
      return [];
    }
  });
  return { cards: cards.flat().sort((a, b) => newestFirst(a.deployment, b.deployment)), failed };
}

/** The last read's cards with this one's over them: a person whose package couldn't be read this time keeps what was shown. */
export function keepShown(shown: LabCards | null, next: LabCards): LabCards {
  const failed = new Set(next.failed.map((p) => p.code));
  const kept = shown?.cards.filter((c) => c.by && failed.has(c.by.code)) ?? [];
  if (!kept.length) return next;
  return { ...next, cards: [...next.cards, ...kept].sort((a, b) => newestFirst(a.deployment, b.deployment)) };
}

/**
 * The person's own tags on an upload as they saved them. `helperObservations` keeps only what the owner may adopt, and an
 * edit writes a photo's whole set again, so an edit on top of those would drop, say, a species the lab has since removed.
 */
async function ownLabTags(owner: LabMember, deploymentID: string, code: string): Promise<Map<string, PhotoTag[]>> {
  const text = await owner.bucket.getText(labTagsKey(deploymentID, code));
  return tagsFromRows(text === null ? [] : parseTable('observations', text));
}

/** Someone else's upload. Null when it isn't there, or nothing in it is left for this person. */
export async function loadLabCard(session: Session, owner: string, deploymentID: string, species: Species[]): Promise<Card | null> {
  const [{ tagging, people }, paused] = await Promise.all([readLab(session), pausedPeople(session)]);
  const lab = tagging && !paused.has(owner) && people.find((p) => p.code === owner);
  if (!lab) return null;
  const rows = await readPackageCached(lab.bucket);
  const [helpers, saved] = await Promise.all([
    helperObservations(lab.bucket, rows.media, species, rows.observations, deploymentID, session.admin),
    ownLabTags(lab, deploymentID, session.code),
  ]);
  const unsaved = new Set(Object.keys(readDraft(draftKey(session.code, deploymentID, owner))));
  const upload = labUploads(rows, helpers, session.code, unsaved).find((u) => u.deployment.deploymentID === deploymentID);
  if (!upload) return null;
  const { deployment } = upload;
  const tags = new Map([...upload.tags, ...saved]);
  const photos = [...upload.photos].sort(byTime);
  return {
    deployment,
    photos,
    tags: new Map(photos.flatMap((m) => (tags.has(m.mediaID) ? [[m.mediaID, tags.get(m.mediaID)!]] : []))),
    own: false,
    imageUrl: bucketImages(lab.bucket, new Map(photos.map((m) => [m.mediaID, m.filePath]))),
    site: {
      cards: new Set(rows.deployments.filter((d) => d.locationID === deployment.locationID).map((d) => d.deploymentID)),
      observations: withHelperTags(rows, helpers),
    },
    lab,
  };
}

/**
 * The queue: the uploads with untagged photos that Home's list and filters let through, in Home's order. My uploads reads
 * nothing of the lab's. Everyone's can still tag the person's own when the lab's can't be read, so it fails only with nothing
 * left and some of the lab unread. A Tagger's holds only the lab's: the gate takes no tags on their own, from when they uploaded.
 */
export async function readQueue(session: Session, filters: Filters): Promise<CardSummary[] | 'failed'> {
  const lab = filters.list === 'mine' ? null : loadSettings(session).then(({ species }) => readLabCards(session, species)).catch(() => null);
  const [own, others] = await Promise.all([session.tagger ? [] : readCards(session.bucket), lab]);
  const left = queueOf(inOrder(own, others?.cards), filters, session.code);
  return left.length || !lab || (others && !others.failed.length) ? left : 'failed';
}
