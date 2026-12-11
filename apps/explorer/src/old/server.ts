// Reading the old SPARC'd storage straight from the browser with the old
// login: ListBuckets, ListObjectsV2 and GetObject, nothing else. The gate is
// not involved, and nothing is ever written there.

import { AwsClient } from 'aws4fetch';
import { etagOf } from '@sparcd/bucket';
import { cached, keep } from './cache';

export class OldError extends Error {
  constructor(readonly status: number) {
    super(`old SPARC'd storage ${status}`);
  }
}

/** The old server refused the login. */
export const isRefusal = (err: unknown) => err instanceof OldError && (err.status === 401 || err.status === 403);

/** No reply came (fetch throws a TypeError), or the server failed: what was asked for may still be there. */
export const isOutOfReach = (err: unknown) => err instanceof TypeError || (err instanceof OldError && err.status >= 500);

/** An object as read: its text and ETag; `'same'` when it still has the ETag asked with; null when it isn't there. */
export type Read = { text: string; etag: string } | 'same' | null;

/**
 * A listing page is a few kilobytes, so one this slow has stalled. Without a
 * deadline a stalled check would say "Checking…" forever over kept data.
 * File reads get none: a big media.csv on a slow line can take minutes.
 */
const LIST_MS = 30_000;

/** How long a photo link works. Signed on the hour, so it has an hour left at least. */
const LINK_SECONDS = 7200;

const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const xmlValues = (xml: string, tag: string): string[] =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) =>
    m[1].replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, e: string) =>
      e[0] !== '#' ? XML_ENTITIES[e] : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
    ),
  );

export class OldServer {
  private readonly aws: AwsClient;

  /** `session` ends at the old sign-out: requests stop, and replies still landing aren't kept. */
  constructor(
    readonly endpoint: string,
    readonly login: string,
    password: string,
    readonly session: AbortSignal,
  ) {
    this.aws = new AwsClient({ accessKeyId: login, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  }

  private url(bucket?: string, key?: string, query: Record<string, string> = {}): string {
    const path = bucket ? `/${encode(bucket)}${key ? `/${key.split('/').map(encode).join('/')}` : ''}` : '/';
    const q = Object.entries(query).map(([k, v]) => `${encode(k)}=${encode(v)}`);
    return this.endpoint.replace(/\/+$/, '') + path + (q.length ? `?${q.join('&')}` : '');
  }

  private async get(url: string, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<Response> {
    return fetch(await this.aws.sign(url, { method: 'GET', headers }), {
      cache: 'no-store',
      signal: signal ? AbortSignal.any([this.session, signal]) : this.session,
    });
  }

  /** Throws `OldError` 403 for a login the server refuses. */
  async listBuckets(): Promise<string[]> {
    const res = await this.get(this.url());
    if (!res.ok) throw new OldError(res.status);
    return xmlValues(await res.text(), 'Name');
  }

  /** What sits right under `prefix`: its "folders", and its objects by name with their ETags. */
  private async list(bucket: string, prefix: string, signal?: AbortSignal): Promise<{ folders: string[]; files: Map<string, string> }> {
    const folders: string[] = [];
    const files = new Map<string, string>();
    let token = '';
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix, delimiter: '/', ...(token ? { 'continuation-token': token } : {}) };
      const deadline = AbortSignal.timeout(LIST_MS);
      const res = await this.get(this.url(bucket, undefined, query), {}, signal ? AbortSignal.any([signal, deadline]) : deadline);
      if (!res.ok) throw new OldError(res.status);
      const xml = await res.text();
      folders.push(...xmlValues(xml, 'Prefix').filter((p) => p !== prefix));
      for (const [contents] of xml.matchAll(/<Contents>[\s\S]*?<\/Contents>/g)) {
        const [key] = xmlValues(contents, 'Key');
        const [etag] = xmlValues(contents, 'ETag');
        files.set(key.slice(prefix.length), etag);
      }
      [token = ''] = xmlValues(xml, 'NextContinuationToken');
    } while (token);
    return { folders, files };
  }

  /** The "folders" right under `prefix`. */
  async listFolders(bucket: string, prefix: string, signal?: AbortSignal): Promise<string[]> {
    return (await this.list(bucket, prefix, signal)).folders;
  }

  /** The objects right under `prefix`, by name, with their ETags. */
  async listFiles(bucket: string, prefix: string, signal?: AbortSignal): Promise<Map<string, string>> {
    return (await this.list(bucket, prefix, signal)).files;
  }

  /** An object, or `'same'` when `etag` is given and still its ETag. */
  async read(bucket: string, key: string, etag?: string | null, signal?: AbortSignal): Promise<Read> {
    const res = await this.get(this.url(bucket, key), etag ? { 'if-none-match': etag } : {}, signal);
    if (res.status === 304) return 'same';
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new OldError(res.status);
    }
    return { text: await res.text(), etag: etagOf(res)! };
  }

  /** An object's text, or null when it isn't there; kept on this device by its ETag. */
  async getText(bucket: string, key: string): Promise<string | null> {
    const id = `${this.endpoint}|${bucket}/${key}`;
    const had = await cached(id);
    const got = await this.read(bucket, key, had?.etag);
    if (got === 'same') return had!.text;
    if (got) void keep(id, got, this.session);
    return got?.text ?? null;
  }

  /**
   * A link to an object for an `<img>` or a fetch. Signed as of the hour, so
   * within it the link is the same and the browser reuses what it fetched.
   */
  async presign(bucket: string, key: string): Promise<string> {
    const url = new URL(this.url(bucket, key));
    url.searchParams.set('X-Amz-Expires', String(LINK_SECONDS));
    const datetime = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString().replace(/[:-]|\.\d{3}/g, '');
    return (await this.aws.sign(url.toString(), { method: 'GET', aws: { signQuery: true, datetime } })).url;
  }

  /** A photo, or with `range` part of it, by its `presign` link so the browser's cache serves the `<img>` too. */
  async photo(bucket: string, key: string, signal: AbortSignal, range?: string): Promise<Response> {
    const res = await fetch(await this.presign(bucket, key), { signal: AbortSignal.any([this.session, signal]), headers: range ? { range } : {} });
    if (!res.ok) {
      await res.body?.cancel();
      throw new OldError(res.status);
    }
    return res;
  }
}
