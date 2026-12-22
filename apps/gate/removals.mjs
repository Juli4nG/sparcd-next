// Removed uploads (GATE.md, Removed uploads). An admin takes an upload out of
// what people see, or brings it back. Nothing in the package changes: each
// change is an event added to the owner's removals.json, which only the gate
// writes.

import { refusal } from './people.mjs';
import { REMOVALS, ownBucket } from './rules.mjs';
import { discardBody, readCapped } from './upstream.mjs';

const REMOVALS_MAX_BYTES = 1024 * 1024;
const ATTEMPTS = 3;
const UPLOADING = /^uploading:\d+$/;

const isEvent = (e) => e !== null && typeof e === 'object' && typeof e.deploymentID === 'string'
  && typeof e.removed === 'boolean' && typeof e.by === 'string' && typeof e.at === 'string';

/** The events of a removals.json, oldest first, or null for one that isn't that shape. */
export function parseRemovals(bytes) {
  try {
    const { events } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return Array.isArray(events) && events.every(isEvent) ? events : null;
  } catch {
    return null;
  }
}

/** The uploads whose latest event takes them out. */
export function removedOf(events) {
  const latest = new Map();
  for (const e of events) latest.set(e.deploymentID, e.removed);
  return new Set([...latest].filter(([, removed]) => removed).map(([id]) => id));
}

/** `{ events, etag }` of an owner's removals.json: no events and no ETag when there is none, null events for one that is unusable. */
export async function readRemovals(upstream, bucket) {
  const res = await upstream.send(upstream.url(bucket, REMOVALS));
  if (!res.ok) {
    await discardBody(res);
    if (res.status === 404) return { events: [], etag: null };
    throw new Error(`GET ${bucket}/${REMOVALS} → ${res.status}`);
  }
  const etag = res.headers.get('etag');
  const bytes = await readCapped(res, REMOVALS_MAX_BYTES);
  return { events: bytes && parseRemovals(bytes), etag };
}

/** `change(owner, deploymentID, removed, by)` records an admin's change and returns the owner's removed uploads. */
export function makeRemovals({ upstream, people, labTagging, inNamespace, now = Date.now }) {
  return {
    async change(owner, deploymentID, removed, by) {
      if (!people.get(owner)) throw refusal(404, `there is no person ${owner}`);
      if (typeof removed !== 'boolean') throw refusal(400, 'removed is true or false');
      const bucket = ownBucket(owner);
      if (!inNamespace(bucket)) throw refusal(403, `${bucket} is outside BUCKET_ALLOW`);
      const row = await labTagging.storedUpload(bucket, deploymentID);
      if (row === null) throw refusal(409, `${owner}'s list of uploads can't be read`);
      if (row === undefined) throw refusal(404, `${owner} has no upload ${deploymentID}`);
      // Removed mid-upload, its photos would keep arriving into an upload nobody sees.
      if (removed && (row.deploymentTags ?? '').split('|').some((tag) => UPLOADING.test(tag.trim()))) {
        throw refusal(409, 'this upload is still uploading. Try again once it has finished');
      }
      for (let attempt = 1; ; attempt += 1) {
        const { events, etag } = await readRemovals(upstream, bucket);
        if (!events) throw refusal(409, `${owner}'s ${REMOVALS} can't be read`);
        const before = removedOf(events);
        // Asked twice, or by two admins at once: the second finds it done.
        if (before.has(deploymentID) === removed) return [...before];
        const after = [...events, { deploymentID, removed, by, at: new Date(now()).toISOString() }];
        const body = `${JSON.stringify({ events: after }, null, 2)}\n`;
        // Past the cap the gate couldn't read the file back, and every upload of this person would close to others.
        if (Buffer.byteLength(body) > REMOVALS_MAX_BYTES) throw refusal(409, `${owner}'s ${REMOVALS} is full`);
        const guard = etag ? { ifMatch: etag } : { ifNoneMatch: '*' };
        if (await upstream.put(bucket, REMOVALS, body, guard)) {
          labTagging.forget(bucket, 'deployments.csv');
          return [...removedOf(after)];
        }
        if (attempt === ATTEMPTS) throw refusal(409, 'someone else changed these uploads at the same time. Try again');
      }
    },
  };
}
