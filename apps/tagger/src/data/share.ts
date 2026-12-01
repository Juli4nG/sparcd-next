import {
  instant,
  isMediaId,
  isPersonCode,
  parseTable,
  readShares,
  readTable,
  serializeTable,
  type Bucket,
  type Deployment,
  type Observation,
  type PackageRows,
  type Session,
} from '@sparcd/bucket';
import { byTime, isShared, type Card } from './card';
import { tagState, tagsFromRows } from './tags';

export class LinkGone extends Error {}

export const BROKEN_LINK = "This link doesn't work any more. Ask the person who shared it for a new one.";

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
  if (
    !deployments.length ||
    deployments.some((d) => !d.deploymentID || !isShared(d) || !Number.isFinite(instant(`${d.deploymentStart.slice(0, 10)}T00:00:00Z`)))
  )
    throw new LinkGone();
  if (!thumbsData || typeof thumbsData !== 'object' || Array.isArray(thumbsData)) throw new LinkGone();
  const thumbs = new Map(Object.entries(thumbsData) as [string, string][]);
  for (const value of thumbs.values()) if (!imagePath.test(pathOf(value))) throw new LinkGone();
  const deploymentIDs = new Set(deployments.map((d) => d.deploymentID));
  for (const m of media) {
    if (
      !deploymentIDs.has(m.deploymentID) ||
      !isMediaId(m.mediaID) ||
      !Number.isFinite(instant(m.timestamp)) ||
      !imagePath.test(pathOf(m.filePath)) ||
      !thumbs.has(m.mediaID)
    )
      throw new LinkGone();
  }

  const mine = await readTable(session.bucket, 'observations');
  const views = new Map(media.map((m) => [m.mediaID, m.filePath]));
  const title = dp.contributors?.[0]?.title;
  return {
    deployment: deployments[0],
    photos: media.sort(byTime),
    tags: tagsFromRows(mine.filter((o) => views.has(o.mediaID))),
    own: false,
    // A share has no originals: its view.jpg stands in for zoom.
    imageUrl: async (mediaID, size) => (size === 'thumb' ? thumbs : views).get(mediaID)!,
    site: { cards: new Set(), observations: [] },
    share: { bucket, id, by: typeof title === 'string' && title ? title : owner, ends: linkEnds(url) },
  };
}

/** The owner's drop box for one helper's tags: inside the share's folder, but not part of its package. */
export const dropKey = (shareId: string, code: string): string => `shared/${shareId}/tags/${code}.csv`;

let outbox: Promise<void> = Promise.resolve();

/**
 * Sends the helper's rows for a share's photos to the owner, one file at a
 * time in save order. A failure is dropped: every save sends the whole file again.
 */
export function sendTags(bucket: Bucket, code: string, share: { bucket: string; id: string }, rows: Observation[]): Promise<void> {
  outbox = outbox.then(() => bucket.other(share.bucket).putText(dropKey(share.id, code), serializeTable('observations', rows))).catch(() => {});
  return outbox;
}

const LINKS_KEY = 'sparcd-next.tagger.shareLinks';

export const shareIdOf = (d: Deployment) => /share:([a-z2-7]+)/.exec(d.deploymentGroups ?? '')?.[1] ?? '';

/** Share links opened in this browser, by share id, so a shared upload can be reopened from Home. */
function savedLinks(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LINKS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export function rememberLink(shareId: string, url: string): void {
  try {
    localStorage.setItem(LINKS_KEY, JSON.stringify({ ...savedLinks(), [shareId]: url }));
  } catch {
    // Only a convenience: the upload still opens from the link itself.
  }
}

export type SharedSummary = { deployment: Deployment; tagged: number; link?: string };

/** Uploads copied in from shares, newest first, with how many of their photos the person has tagged. */
export function sharedSummaries(rows: PackageRows): SharedSummary[] {
  const links = savedLinks();
  const tags = tagsFromRows(rows.observations);
  return rows.deployments
    .filter(isShared)
    .sort((a, b) => instant(b.deploymentEnd) - instant(a.deploymentEnd))
    .map((deployment) => ({
      deployment,
      tagged: rows.media.filter((m) => m.deploymentID === deployment.deploymentID && tagState(tags.get(m.mediaID)) !== 'untagged').length,
      link: links[shareIdOf(deployment)],
    }));
}
