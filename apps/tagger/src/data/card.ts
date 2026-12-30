import {
  applyFilePublic,
  helperObservations,
  humanPhotos,
  readPackage,
  instant,
  isShared,
  labTagsKey,
  limited,
  mergeDeployments,
  mergeMedia,
  newestFirst,
  parseLab,
  parseSpecies,
  readPackageCached,
  readPackageShown,
  replaceObservations,
  saveLabTags,
  S3Error,
  savePackage,
  tagRows,
  thumbKey,
  viewKey,
  type About,
  type Bucket,
  type Changes,
  type Deployment,
  type LabMember,
  type Media,
  type Observation,
  type PackageRows,
  type Session,
  type Species,
} from '@sparcd/bucket';
import { sendTags } from './share';
import { tagState, tagsFromRows, toBucketTags, type PhotoTag } from './tags';

export type ImageSize = 'thumb' | 'view' | 'original';

/**
 * One card's photos and tags, as any tagging screen needs them. `own` is false
 * for a card copied in from a share or another lab member's: those photos
 * aren't the person's, so the owner's filePublic rule doesn't apply. `imageUrl` is where each photo's
 * derived images come from, so a share can sign its own; `fresh` signs anew
 * after an image failed to load. `share` is set on an upload opened from a
 * share link: who shared it, when the link ends, and where its tags go back to.
 * `lab` is who uploaded another lab member's upload; tags on it are saved only
 * in their bucket.
 */
export type Card = {
  deployment: Deployment;
  photos: Media[];
  tags: Map<string, PhotoTag[]>;
  /** On a lab member's upload, the tags in this person's own file there, when `tags` may have others: an admin's own from a share. */
  stored?: Map<string, PhotoTag[]>;
  own: boolean;
  imageUrl: (mediaID: string, size: ImageSize, fresh?: boolean) => Promise<string>;
  /** Every tag stored with this card, those on its package's other cards too. Empty on a share. */
  observations: Observation[];
  share?: { bucket: string; id: string; by: string; ends: number };
  lab?: LabMember;
};

/**
 * `photos` counts photos and videos together; `videos` is how many of them are videos. `by` is whose upload it is, when not
 * the person's own, `mine` how many of its photos this person tagged, and `paused` set when its owner is paused, so nobody
 * may tag it (GATE.md, Lab tagging).
 */
export type CardSummary = {
  deployment: Deployment;
  photos: number;
  videos: number;
  tagged: number;
  untagged: number;
  untaggedVideos: number;
  by?: LabMember;
  mine?: number;
  paused?: boolean;
};

export { isShared };

/** The settings every tagging screen needs: who to credit in the package, and the species list. */
export async function loadSettings(session: Session): Promise<{ about: About; species: Species[] }> {
  const [lab, species] = await Promise.all([session.settings.getText('lab.json'), session.settings.getText('species.json')]);
  return { about: { personName: session.name, lab: parseLab(lab!) }, species: parseSpecies(species ?? '[]') };
}

/** The person's own cards, newest first. */
export const ownCards = (deployments: Deployment[]): Deployment[] =>
  deployments.filter((d) => !isShared(d)).sort(newestFirst);

export function summaryOf(deployment: Deployment, photos: Media[], tags: Map<string, PhotoTag[]>, by?: LabMember): CardSummary {
  const isVideo = (m: Media) => m.fileMediatype.startsWith('video/');
  const untagged = photos.filter((m) => tagState(tags.get(m.mediaID)) === 'untagged');
  return {
    deployment,
    photos: photos.length,
    videos: photos.filter(isVideo).length,
    tagged: photos.length - untagged.length,
    untagged: untagged.length,
    untaggedVideos: untagged.filter(isVideo).length,
    by,
  };
}

/** The person's own cards with their counts, newest first. */
export function cardSummaries(rows: PackageRows): CardSummary[] {
  const tags = tagsFromRows(rows.observations);
  const own = ownCards(rows.deployments);
  const photos = new Map(own.map((d) => [d.deploymentID, [] as Media[]]));
  for (const m of rows.media) photos.get(m.deploymentID)?.push(m);
  return own.map((d) => summaryOf(d, photos.get(d.deploymentID)!, tags));
}

/** Each of the person's own uploads' counts, for the list of photos to tag. */
export const readCards = (bucket: Bucket): Promise<CardSummary[]> => readPackageShown(bucket, true).then(cardSummaries);

export const byTime = (a: Media, b: Media) =>
  instant(a.timestamp) - instant(b.timestamp) || (a.fileName ?? '').localeCompare(b.fileName ?? '', 'en', { numeric: true });

const hour = () => Math.floor(Date.now() / 3_600_000);

/**
 * Hour-stable signed URLs, so `<img>` sources repeat within the hour and the browser cache hits.
 * `originals` maps the person's own photos to their stored file; a row copied from a share has
 * no original to show, so its view.jpg stands in.
 */
export function bucketImages(bucket: Bucket, originals: Map<string, string>): Card['imageUrl'] {
  const cache = new Map<string, { hour: number; url: Promise<string> }>();
  return (mediaID, size, fresh) => {
    const key = size === 'thumb' ? thumbKey(mediaID) : size === 'view' ? viewKey(mediaID) : (originals.get(mediaID) ?? viewKey(mediaID));
    const hit = cache.get(key);
    if (!fresh && hit?.hour === hour()) return hit.url;
    const url = bucket.presignGet(key, { hourStable: !fresh });
    cache.set(key, { hour: hour(), url });
    url.catch(() => cache.get(key)?.url === url && cache.delete(key));
    return url;
  };
}

/** Null when the person has no such card. */
export async function loadCard(session: Session, deploymentID: string): Promise<Card | null> {
  const rows = await readPackageShown(session.bucket, true);
  const deployment = rows.deployments.find((d) => d.deploymentID === deploymentID);
  if (!deployment) return null;
  const photos = rows.media.filter((m) => m.deploymentID === deploymentID).sort(byTime);
  const ids = new Set(photos.map((m) => m.mediaID));
  const observations = rows.observations.filter((o) => ids.has(o.mediaID));
  return {
    deployment,
    photos,
    tags: tagsFromRows(observations),
    own: !isShared(deployment),
    imageUrl: bucketImages(session.bucket, new Map(photos.filter(isOwnRow).map((m) => [m.mediaID, m.filePath]))),
    observations: rows.observations,
  };
}

/** A row copied from a share points at a signed `https://` URL; the person's own photos are `Media/...` keys. */
const isOwnRow = (m: Media) => !/^https?:\/\//.test(m.filePath);

const CHECKS = 8;
let turn = 0;

/** Those of `some` that aren't public or that someone else tagged Human, as stored now: an admin reads their files all the same. */
async function humanNow(bucket: Bucket, deploymentID: string, code: string, some: string[]): Promise<string[]> {
  const rows = await readPackage(bucket);
  // The gate goes by the tags files on the upload, not by what came through a share.
  const helpers = await helperObservations(bucket, rows.media, [], rows.observations, deploymentID, false);
  const human = humanPhotos(...helpers.filter((h) => h.code !== code).map((h) => h.observations));
  const open = new Set(rows.media.filter((m) => m.filePublic === 'true').map((m) => m.mediaID));
  return some.filter((id) => !open.has(id) || human.has(id));
}

/** What a page does about photos whose stored tags may have changed since it read them. */
export type Guard = {
  /** Given the stored tags of every photo about to be saved, under the lock and before any write, names those to leave as stored. */
  check: (now: Map<string, PhotoTag[]>) => Set<string>;
  /** The tags are stored, but for those of the photos in `refused`. The save may still fail on datapackage.json. */
  landed: (refused: string[]) => void;
};

const NO_GUARD: Guard = { check: () => new Set(), landed: () => {} };

const tagsNow = (stored: Observation[], ids: string[]): Map<string, PhotoTag[]> => {
  const some = new Set(ids);
  const tags = tagsFromRows(stored.filter((o) => some.has(o.mediaID)));
  return new Map(ids.map((id) => [id, tags.get(id) ?? []]));
};

/**
 * Tags on another lab member's upload. The gate refuses the whole file for one photo it no longer offers, such as one
 * someone else tagged Human since this page read the list, so that photo is found and left out, and the rest are saved.
 */
async function saveOffered({ deployment: { deploymentID } }: Card, bucket: Bucket, { code, admin }: Session, ids: string[], rows: Observation[], guard: Guard): Promise<string[]> {
  const withdrawn = new Set<string>();
  // The gate offers a photo's files and takes tags on it by the same rule (GATE.md, Lab tagging).
  const refusedOf = async (some: string[]) =>
    admin ? humanNow(bucket, deploymentID, code, some) : (await limited(some, CHECKS, async (id) => ((await bucket.refuses(thumbKey(id))) ? [id] : []))).flat();
  // With the whole upload refused, as when tagging is off or the gate can't read someone's tags on it, every tag waits for it to
  // come back. The card may have no other photo to tell that by: it leaves out those already tagged.
  const othersOffered = async () => {
    const { media } = await readPackageCached(bucket);
    const others = media.filter((m) => m.deploymentID === deploymentID && m.filePublic === 'true' && !ids.includes(m.mediaID)).map((m) => m.mediaID);
    // Spread over the upload, and others at each try: someone may have tagged many of them Human since.
    const step = Math.ceil(others.length / CHECKS);
    const at = turn++ % (step || 1);
    const some = admin ? others : others.filter((_, i) => i % step === at);
    return (await refusedOf(some)).length < some.length;
  };
  for (;;) {
    const left = ids.filter((id) => !withdrawn.has(id));
    if (!left.length) return ids;
    try {
      await saveLabTags(bucket, deploymentID, code, left, rows.filter((r) => !withdrawn.has(r.mediaID)), (stored) => guard.check(tagsNow(stored, left)));
      return [...withdrawn];
    } catch (err) {
      if (!(err instanceof S3Error && err.status === 403) || (await bucket.refuses(labTagsKey(deploymentID, code)))) throw err;
      const refused = await refusedOf(left);
      if (!refused.length || (refused.length === left.length && !(await othersOffered()))) throw err;
      for (const id of refused) withdrawn.add(id);
    }
  }
}

/**
 * One package write for every photo in `ids`: re-read, replace those photos'
 * rows, then datapackage.json. Ownership is decided per photo: the person's own
 * photos get the filePublic rule, and tagged photos from a share get their card
 * and photo rows copied in, insert-only. Tags on another lab member's upload go
 * to the person's tags file in that member's bucket instead. `guard` may leave
 * photos tagged elsewhere since as they are stored. Resolves to the
 * photos whose tags weren't saved: withdrawn meanwhile, or in a share and now
 * in the person's own uploads.
 */
export async function saveTags(
  session: Session,
  about: About,
  card: Card,
  ids: string[],
  tagsOf: (id: string) => PhotoTag[],
  editedAt: (id: string) => string,
  guard: Guard = NO_GUARD,
): Promise<string[]> {
  const media = new Map(card.photos.map((m) => [m.mediaID, m]));
  const rows = ids.flatMap((id) => {
    const tags = tagsOf(id);
    return tagRows(media.get(id)!, toBucketTags(tags), session.code, { timestamp: editedAt(id) }).map((row, i) => ({
      ...row,
      eventID: tags[i].eventID ?? '',
      classifiedBy: tags[i].by ?? session.code,
    }));
  });
  if (card.lab) {
    const refused = await saveOffered(card, card.lab.bucket, session, ids, rows, guard);
    guard.landed(refused);
    return refused;
  }
  const copies = ids.map((id) => media.get(id)!).filter((m) => !isOwnRow(m) && tagsOf(m.mediaID).length);
  // A shared photo the person has uploaded themselves since the link opened: its tags there are theirs, and stay.
  let theirs = new Set<string>();
  let saving = new Set<string>();
  /** Each photo's time as stored now: a correction of video times may have moved it since this page read it. */
  let takenAt = new Map<string, string>();
  const elsewhere = (stored: Media[]) => {
    const some = new Set(ids);
    return new Set(stored.filter((m) => some.has(m.mediaID) && m.deploymentID !== card.deployment.deploymentID).map((m) => m.mediaID));
  };
  const rowChanges: Changes = {
    ...(copies.length && {
      deployments: (d: Deployment[], stored: Media[]) => {
        const own = elsewhere(stored);
        return copies.every((m) => own.has(m.mediaID)) ? d : mergeDeployments(d, [card.deployment], 'insert');
      },
    }),
    media: (current, observations) => {
      theirs = elsewhere(current);
      const merged = mergeMedia(current, copies.filter((m) => !theirs.has(m.mediaID)));
      const mine = ids.filter((id) => !theirs.has(id));
      const left = guard.check(tagsNow(observations, mine));
      saving = new Set(mine.filter((id) => !left.has(id)));
      takenAt = new Map(merged.filter((m) => saving.has(m.mediaID)).map((m) => [m.mediaID, m.timestamp]));
      return applyFilePublic(merged, rows, merged.filter((m) => saving.has(m.mediaID) && isOwnRow(m)).map((m) => m.mediaID));
    },
  };
  await savePackage(
    session.bucket,
    {
      ...rowChanges,
      observations: (o) =>
        replaceObservations(
          o,
          saving,
          rows
            .filter((r) => saving.has(r.mediaID))
            .map((r) => {
              const at = takenAt.get(r.mediaID) ?? r.eventStart;
              return { ...r, eventStart: at, eventEnd: at };
            }),
        ),
      stored: () => guard.landed([...theirs]),
    },
    about,
  );
  // Not awaited: the owner's copy never holds up or fails the helper's own save.
  if (card.share)
    void sendTags(session.bucket, session.code, card.share, (o) => o.deploymentID === card.deployment.deploymentID && media.has(o.mediaID));
  return [...theirs];
}
