import { useSyncExternalStore } from 'react';
import {
  S3Error,
  exclusive,
  instant,
  isMediaId,
  isPersonCode,
  parseTable,
  readPackageCached,
  readShares,
  readTable,
  serializeTable,
  type Bucket,
  type Deployment,
  type Media,
  type PackageRows,
  type Session,
} from '@sparcd/bucket';
import { byTime, isShared, type Card } from './card';
import { tagState, tagsFromRows } from './tags';

export class LinkGone extends Error {}

/** A share that opens but leaves this person nothing to tag; the message says why. */
export class NothingToTag extends Error {}

export const BROKEN_LINK = "This link doesn't work any more. Ask the person who shared it for a new one.";

// What Camtrap DP 1.0 allows in fileMediatype.
const MEDIATYPE = /^(image|video|audio)\/[\w.+-]+$/;
// A timestamp as the package format writes it; Date.parse alone takes far looser text.
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const isInstant = (t = '') => INSTANT.test(t) && Number.isFinite(instant(t));
const degrees = (t = '', limit: number) => /^-?\d+(\.\d+)?$/.test(t) && Math.abs(Number(t)) <= limit;

/** The fragment keeps the signed URL out of server logs. */
export const shareLink = (datapackageUrl: string): string => `${location.origin}/tag/#share=${encodeURIComponent(datapackageUrl)}`;

/** When a signed URL stops working, from its own X-Amz-Date and X-Amz-Expires; NaN for anything else. */
export function linkEnds(url: string): number {
  const q = new URL(url).searchParams;
  const d = q.get('X-Amz-Date') ?? '';
  return Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(9, 11)}:${d.slice(11, 13)}:${d.slice(13, 15)}Z`) + Number(q.get('X-Amz-Expires')) * 1000;
}

export const linkEnded = (url: string, now = Date.now()): boolean => !(linkEnds(url) > now);

/**
 * The owner's live shares of one upload, newest first. Each link is signed
 * again to end when its share does, so a link made on another computer can be copied too.
 */
export async function liveLinks(bucket: Bucket, deploymentID: string, now = Date.now()): Promise<{ id: string; link: string; ends: number }[]> {
  const live = (await readShares(bucket)).filter((s) => s.deploymentIDs.includes(deploymentID) && Date.parse(s.expiresAt) - now > 60_000).reverse();
  return Promise.all(
    live.map(async (s) => {
      const ends = Date.parse(s.expiresAt);
      const url = await bucket.presignGet(`shared/${s.id}/datapackage.json`, { expiresSeconds: Math.floor((ends - now) / 1000) });
      return { id: s.id, link: shareLink(url), ends };
    }),
  );
}

async function get(url: string): Promise<Response> {
  const res = await fetch(url, { redirect: 'error', credentials: 'omit', cache: 'no-store' });
  if (res.status >= 500) throw new Error();
  if (!res.ok) throw new LinkGone();
  return res;
}

async function getJson(url: string): Promise<unknown> {
  const text = await (await get(url)).text();
  try {
    return JSON.parse(text);
  } catch {
    throw new LinkGone();
  }
}

/**
 * A shared upload from its signed datapackage.json URL, with the person's own
 * tags on it. The link comes from someone else, so every URL in it must stay
 * inside the owner's share folder and photos on this origin.
 */
export async function loadShareCard(session: Session, url: string, endpoint: string): Promise<Card & { share: NonNullable<Card['share']> }> {
  const origin = new URL(endpoint).origin;
  const pathOf = (value: unknown) => {
    if (typeof value !== 'string') throw new LinkGone();
    let target: URL;
    try {
      target = new URL(value);
    } catch {
      throw new LinkGone();
    }
    if (!/^https?:$/.test(target.protocol) || target.origin !== origin || target.username || target.password) throw new LinkGone();
    return target.pathname;
  };
  const match = /^\/(sparcd-next-([a-z0-9]+))\/shared\/([a-z2-7]{26})\/datapackage\.json$/.exec(pathOf(url));
  if (!match || !isPersonCode(match[2])) throw new LinkGone();
  const [, bucket, owner, id] = match;
  // Tagged here, the owner's own photos would move into the share's upload in their package.
  if (bucket === session.bucket.name) throw new NothingToTag('This link is to your own photos.');
  const folder = `/${bucket}/shared/${id}/`;
  const packagePath = (value: unknown) => {
    const path = pathOf(value);
    if (!path.startsWith(folder) || path === folder || path.includes('%')) throw new LinkGone();
  };
  const imagePath = new RegExp(`^/${bucket}/Media/[0-9a-f]{64}/(thumb|view)\\.jpg$`);

  const dp = (await getJson(url)) as { resources: { name: string; path: string }[]; sparcdThumbs: string; contributors?: { title?: unknown }[] } | null;
  if (!dp || !Array.isArray(dp.resources)) throw new LinkGone();
  packagePath(dp.sparcdThumbs);
  for (const resource of dp.resources) packagePath(resource?.path);
  const table = async <T extends 'deployments' | 'media'>(name: T) => {
    const resource = dp.resources.find((r) => r.name === name);
    if (!resource) throw new LinkGone();
    const text = await (await get(resource.path)).text();
    try {
      return parseTable(name, text);
    } catch {
      throw new LinkGone();
    }
  };
  const [deployments, media, thumbsData] = await Promise.all([table('deployments'), table('media'), getJson(dp.sparcdThumbs)]);
  // The ID comes from the link's own folder, so a share can't name one of the person's own uploads.
  const deploymentID = `${id}-1`;
  const [given] = deployments;
  if (
    deployments.length !== 1 ||
    given.deploymentID !== deploymentID ||
    !(given.deploymentGroups ?? '').split('|').some((g) => g.trim() === `share:${id}`) ||
    !isInstant(given.deploymentStart) ||
    !isInstant(given.deploymentEnd) ||
    !degrees(given.latitude, 90) ||
    !degrees(given.longitude, 180) ||
    !/^([1-9]\d*)?$/.test(given.coordinateUncertainty ?? '')
  )
    throw new LinkGone();
  // Copied into the person's package on their first tag, so it is rebuilt from checked fields.
  const deployment: Deployment = {
    deploymentID,
    locationID: '',
    locationName: '',
    latitude: given.latitude,
    longitude: given.longitude,
    coordinateUncertainty: given.coordinateUncertainty ?? '',
    deploymentStart: given.deploymentStart,
    deploymentEnd: given.deploymentEnd,
    deploymentGroups: given.deploymentGroups,
  };
  if (!thumbsData || typeof thumbsData !== 'object' || Array.isArray(thumbsData)) throw new LinkGone();
  const thumbs = new Map(Object.entries(thumbsData) as [string, string][]);
  for (const value of thumbs.values()) if (!imagePath.test(pathOf(value))) throw new LinkGone();
  // Copied into the person's package as they tag, so each row is rebuilt from the fields it needs.
  const shared = media
    .filter((m) => m.deploymentID === deploymentID && isMediaId(m.mediaID) && m.filePublic === 'true' && MEDIATYPE.test(m.fileMediatype))
    .map(
      (m): Media => ({
        mediaID: m.mediaID,
        deploymentID,
        timestamp: m.timestamp,
        filePath: m.filePath,
        filePublic: 'true',
        fileMediatype: m.fileMediatype,
        ...(m.fileName && { fileName: m.fileName }),
      }),
    );
  for (const m of shared) {
    if (!isInstant(m.timestamp) || !imagePath.test(pathOf(m.filePath)) || !thumbs.has(m.mediaID)) throw new LinkGone();
  }

  const [mine, own] = await Promise.all([readTable(session.bucket, 'observations'), readTable(session.bucket, 'media')]);
  // A photo the person already has in another upload stays as it is there:
  // tagged here, its rows and filePublic would change.
  const taken = new Set(own.filter((m) => m.deploymentID !== deploymentID).map((m) => m.mediaID));
  const photos = shared.filter((m) => !taken.has(m.mediaID));
  if (shared.length && !photos.length) throw new NothingToTag('These photos are already in your uploads.');
  const views = new Map(photos.map((m) => [m.mediaID, m.filePath]));
  const title = dp.contributors?.[0]?.title;
  return {
    deployment,
    photos: photos.sort(byTime),
    tags: tagsFromRows(mine.filter((o) => views.has(o.mediaID))),
    own: false,
    // A share has no originals: its view.jpg stands in for zoom.
    imageUrl: async (mediaID, size) => (size === 'thumb' ? thumbs : views).get(mediaID)!,
    observations: [],
    share: { bucket, id, by: typeof title === 'string' && title ? title : owner, ends: linkEnds(url) },
  };
}

/** The owner's drop box for one helper's tags: inside the share's folder, but not part of its package. */
export const dropKey = (shareId: string, code: string): string => `shared/${shareId}/tags/${code}.csv`;

let outbox: Promise<void> = Promise.resolve();
// The gate caches the owner's share list for 30 s, so it can refuse a share made just now.
const GATE_CACHE = 30_000;
/** When each share's drop box began refusing the helper's tags, and when it last did, until one gets through. */
const refusals = new Map<string, { first: number; last: number }>();
/** Shares whose last file of this helper's tags the gate found too big. */
const tooBig = new Set<string>();
const listeners = new Set<() => void>();
/** The second try waiting for each share whose last send failed. */
const retries = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Sends the helper's rows for a share to the owner, one file at a time across
 * this browser's tabs. The rows are read as each send starts, so the last file
 * sent has every tab's tags. A send that fails goes once more, past the gate's
 * cache; after that, the next save or opening of the link sends the whole file.
 */
export function sendTags(bucket: Bucket, code: string, share: { bucket: string; id: string }, again = true): Promise<void> {
  clearTimeout(retries.get(share.id));
  retries.delete(share.id);
  outbox = outbox.then(async () => {
    const owner = bucket.other(share.bucket);
    try {
      await exclusive(owner, async () => {
        const { observations } = await readPackageCached(bucket);
        await owner.putText(dropKey(share.id, code), serializeTable('observations', observations.filter((o) => o.deploymentID === `${share.id}-1`)));
      });
      const [was, big] = [refusals.delete(share.id), tooBig.delete(share.id)];
      if (was || big) listeners.forEach((l) => l());
    } catch (err) {
      const refused = err instanceof S3Error && err.status === 403;
      const big = refused && err.message.includes('a tags file is at most');
      if (again && !big) retries.set(share.id, setTimeout(() => void sendTags(bucket, code, share, false), GATE_CACHE + 1000));
      if (!refused) return;
      if (big) tooBig.add(share.id);
      else {
        const now = Date.now();
        refusals.set(share.id, { first: refusals.get(share.id)?.first ?? now, last: now });
      }
      listeners.forEach((l) => l());
    }
  });
  return outbox;
}

/**
 * `ended` once the share's time is up, or its drop box still refuses the helper's tags past the gate's
 * cache, as when the owner ended it early. A paused owner looks the same until a later save gets through.
 * `full` while the helper's tags are more than the gate takes.
 */
export const shareState = (share: { id: string; ends: number }, now = Date.now()): 'live' | 'ended' | 'full' => {
  const r = refusals.get(share.id);
  if (!(share.ends > now) || (r && r.last - r.first > GATE_CACHE)) return 'ended';
  return tooBig.has(share.id) ? 'full' : 'live';
};

export function useShareState(share: { id: string; ends: number }): ReturnType<typeof shareState> {
  return useSyncExternalStore(
    (changed) => {
      listeners.add(changed);
      // setTimeout takes at most about 24 days; a share lasts 7.
      const timer = setTimeout(changed, Math.min(share.ends - Date.now(), 2 ** 31 - 1));
      return () => {
        listeners.delete(changed);
        clearTimeout(timer);
      };
    },
    () => shareState(share),
  );
}

const LINKS_KEY = 'sparcd-next.tagger.shareLinks';

export const shareIdOf = (d: Deployment) => /share:([a-z2-7]+)/.exec(d.deploymentGroups ?? '')?.[1] ?? '';

/**
 * Share links opened in this browser and who shared each, by share id, so a shared upload can be
 * reopened from Home; with how many photos it held for each person who opened it here, by their code.
 */
function savedLinks(): Record<string, { url: string; by: string; photos?: Record<string, number> }> {
  try {
    return JSON.parse(localStorage.getItem(LINKS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function rememberLink(shareId: string, url: string, by: string, code: string, photos: number): void {
  try {
    const links = savedLinks();
    localStorage.setItem(LINKS_KEY, JSON.stringify({ ...links, [shareId]: { url, by, photos: { ...links[shareId]?.photos, [code]: photos } } }));
  } catch {
    // Only a convenience: the upload still opens from the link itself.
  }
}

/** `by` is who shared it, as the link named them, else their person code; `photos` is how many the link held, when it was opened in this browser. */
export type SharedSummary = { deployment: Deployment; tagged: number; by: string; link?: string; photos?: number };

// A photo copied in from a share points into its owner's bucket.
const ownerOf = (m: Media | undefined) => /\/sparcd-next-([a-z0-9]+)\/Media\//.exec(m?.filePath ?? '')?.[1] ?? '';

/** Uploads copied in from shares, newest first, with how many of their photos the person with this `code` has tagged. */
export function sharedSummaries(rows: PackageRows, code: string): SharedSummary[] {
  const links = savedLinks();
  const tags = tagsFromRows(rows.observations);
  return rows.deployments
    .filter(isShared)
    .sort((a, b) => instant(b.deploymentEnd) - instant(a.deploymentEnd))
    .map((deployment) => {
      const saved = links[shareIdOf(deployment)];
      const media = rows.media.filter((m) => m.deploymentID === deployment.deploymentID);
      return {
        deployment,
        tagged: media.filter((m) => tagState(tags.get(m.mediaID)) !== 'untagged').length,
        by: saved?.by ?? ownerOf(media[0]),
        link: saved?.url,
        photos: saved?.photos?.[code],
      };
    });
}
