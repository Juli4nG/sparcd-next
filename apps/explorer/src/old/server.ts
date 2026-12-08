// Reading the old SPARC'd storage straight from the browser with the old
// login: ListBuckets, ListObjectsV2 and GetObject, nothing else. The gate is
// not involved, and nothing is ever written there.

import { AwsClient } from 'aws4fetch';
import { cached, keep } from './cache';

export class OldError extends Error {
  constructor(readonly status: number) {
    super(`old SPARC'd storage ${status}`);
  }
}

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
  /** Off once the server refuses an If-None-Match: its CORS may allow only the signing headers. */
  private conditional = true;

  /** `session` ends at the old sign-out: requests stop, and replies still landing aren't kept. */
  constructor(
    readonly endpoint: string,
    readonly login: string,
    password: string,
    private readonly session: AbortSignal,
  ) {
    this.aws = new AwsClient({ accessKeyId: login, secretAccessKey: password, service: 's3', region: 'us-east-1' });
  }

  private url(bucket?: string, key?: string, query: Record<string, string> = {}): string {
    const path = bucket ? `/${encode(bucket)}${key ? `/${key.split('/').map(encode).join('/')}` : ''}` : '/';
    const q = Object.entries(query).map(([k, v]) => `${encode(k)}=${encode(v)}`);
    return this.endpoint.replace(/\/+$/, '') + path + (q.length ? `?${q.join('&')}` : '');
  }

  private async get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(await this.aws.sign(url, { method: 'GET', headers }), { cache: 'no-store', signal: this.session });
  }

  /** Throws `OldError` 403 for a login the server refuses. */
  async listBuckets(): Promise<string[]> {
    const res = await this.get(this.url());
    if (!res.ok) throw new OldError(res.status);
    return xmlValues(await res.text(), 'Name');
  }

  /** The "folders" right under `prefix`. */
  async listFolders(bucket: string, prefix: string): Promise<string[]> {
    const folders: string[] = [];
    let token = '';
    do {
      const query: Record<string, string> = { 'list-type': '2', prefix, delimiter: '/', ...(token ? { 'continuation-token': token } : {}) };
      const res = await this.get(this.url(bucket, undefined, query));
      if (!res.ok) throw new OldError(res.status);
      const xml = await res.text();
      folders.push(...xmlValues(xml, 'Prefix').filter((p) => p !== prefix));
      [token = ''] = xmlValues(xml, 'NextContinuationToken');
    } while (token);
    return folders;
  }

  /**
   * An object's text, or null when it isn't there. Kept on this device by
   * its ETag, so an object that hasn't changed isn't downloaded again.
   */
  async getText(bucket: string, key: string): Promise<string | null> {
    const id = `${this.endpoint}|${bucket}/${key}`;
    const had = await cached(id);
    const url = this.url(bucket, key);
    let res: Response | null = null;
    if (had && this.conditional) {
      try {
        res = await this.get(url, { 'if-none-match': had.etag });
      } catch {
        this.conditional = false;
      }
    }
    res ??= await this.get(url);
    if (res.status === 304) return had!.text;
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new OldError(res.status);
    }
    const text = await res.text();
    const etag = res.headers.get('etag');
    if (etag) void keep(id, { etag, text }, this.session);
    return text;
  }

  /** A link to an object that works for an hour, for an `<img>`. */
  async presign(bucket: string, key: string): Promise<string> {
    const url = new URL(this.url(bucket, key));
    url.searchParams.set('X-Amz-Expires', '3600');
    return (await this.aws.sign(url.toString(), { method: 'GET', aws: { signQuery: true } })).url;
  }
}
