import { AwsClient } from 'aws4fetch';
import { forgetLists, forgetOldKept, forgetOldLogin } from './kept';

export type Config = {
  gate: boolean;
  endpoint: string;
  region: string;
  settingsBucket?: string;
  bucketPrefix?: string;
};

export class S3Error extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'S3Error';
  }
}

/** The gate's 403 for a request signed over 15 minutes from its own time (GATE.md). It says nothing about the password. */
export const isClockError = (err: unknown) => err instanceof S3Error && err.status === 403 && err.message.includes('x-amz-date outside the window');

type Bytes = Uint8Array<ArrayBuffer>;

const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 500;

const encode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const queryString = (query: Record<string, string>) => {
  const pairs = Object.entries(query).map(([k, v]) => (v === '' ? encode(k) : `${encode(k)}=${encode(v)}`));
  return pairs.length ? `?${pairs.join('&')}` : '';
};

export async function sha256Hex(bytes: Bytes): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function ok(res: Response, ...allowed: number[]): Promise<Response> {
  if (res.ok || allowed.includes(res.status)) return res;
  throw new S3Error(res.status, `S3 ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

/** Null for an object that isn't there; its unread error body would keep the request open. */
async function missing(res: Response): Promise<null> {
  await res.body?.cancel();
  return null;
}

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const xmlValues = (xml: string, tag: string): string[] =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) =>
    m[1].replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, e: string) =>
      e[0] !== '#' ? XML_ENTITIES[e] : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))),
    ),
  );

export type SendOptions = {
  method?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  body?: Bytes;
  /** Hex SHA-256 of `body`, when the caller already has it. */
  sha256?: string;
  /** Sent once, for a call that must not happen twice, such as one that makes a password. */
  once?: boolean;
};

class Connection {
  readonly aws: AwsClient;
  /** What `getCached` last made of each object, by path, with the ETag it came with. */
  readonly cache = new Map<string, { etag: string; value: unknown }>();
  /** The gate takes lists compressed and stores them plain (GATE.md, Compressed lists). Storage without a gate would keep them compressed. */
  gzipLists = false;

  constructor(
    readonly endpoint: string,
    region: string,
    login: string,
    password: string,
  ) {
    this.aws = new AwsClient({ accessKeyId: login, secretAccessKey: password, service: 's3', region, retries: 0 });
  }

  url(path: string, query: Record<string, string> = {}): string {
    return this.endpoint.replace(/\/+$/, '') + path + queryString(query);
  }

  /** Signs every header (the gate wants content-type signed) and a real body hash; retries network errors, 429, 5xx, and a 408: the gate saying the body stalled on its way there. */
  async send(path: string, { method = 'GET', query, headers, body, sha256, once }: SendOptions = {}): Promise<Response> {
    const hash = sha256 ?? (await sha256Hex(body ?? new Uint8Array()));
    const attempts = once ? 1 : MAX_ATTEMPTS;
    for (let attempt = 1; ; attempt++) {
      const request = await this.aws.sign(this.url(path, query), {
        method,
        body,
        headers: { ...headers, 'x-amz-content-sha256': hash },
        aws: { allHeaders: true },
      });
      try {
        // A re-read before a merge has to reach storage, never a browser cache.
        const res = await fetch(request, { cache: 'no-store' });
        if ((res.status < 500 && res.status !== 429 && res.status !== 408) || attempt === attempts) return res;
        await res.body?.cancel();
      } catch (err) {
        if (attempt === attempts) throw err;
      }
      await sleep(Math.random() * BASE_BACKOFF_MS * 2 ** attempt);
    }
  }
}

export type PutOptions = { contentType: string; sha256?: string };

/**
 * Storage's own tag. Caddy ends a compressed answer's tag in `-gzip` or `-zstd`, which storage
 * wouldn't match, and takes it off a request's If-None-Match again, which breaks the signature.
 */
export const etagOf = (res: Response) => res.headers.get('etag')?.replace(/-(gzip|zstd|br)(?="$)/, '') ?? null;

/** Says a list is sent compressed (GATE.md, Compressed lists). */
const LIST_ENCODING = 'x-amz-sparcd-list-encoding';
/** Shorter lists aren't worth compressing. */
const GZIP_FROM = 64 * 1024;
const gzip = async (text: string): Promise<Bytes> =>
  new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

const contentTypeOf = (key: string) => (key.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/json');

export class Bucket {
  constructor(
    private readonly connection: Connection,
    readonly name: string,
  ) {}

  /** Another bucket under the same sign-in: a share owner's, for the helper's tags file. */
  other(name: string): Bucket {
    return new Bucket(this.connection, name);
  }

  private path(key?: string): string {
    return `/${encode(this.name)}${key ? `/${key.split('/').map(encode).join('/')}` : ''}`;
  }

  /** Null when the object doesn't exist. */
  async getText(key: string): Promise<string | null> {
    const res = await ok(await this.connection.send(this.path(key)), 404);
    return res.status === 404 ? missing(res) : res.text();
  }

  /** True when the gate refuses this person the object, rather than it being there or not. */
  async refuses(key: string): Promise<boolean> {
    const res = await this.connection.send(this.path(key), { method: 'HEAD' });
    if (res.status !== 403) await ok(res, 404);
    return res.status === 403;
  }

  /** An object with its ETag, for `putTextIf`. Null when it doesn't exist. */
  async getTagged(key: string): Promise<{ text: string; etag: string } | null> {
    const res = await ok(await this.connection.send(this.path(key)), 404);
    return res.status === 404 ? missing(res) : { text: await res.text(), etag: etagOf(res)! };
  }

  /**
   * An object's text with its ETag, 'same' when it's still the one with `etag`, or null when it doesn't exist.
   * `onBytes` hears the size of each piece as it comes in.
   */
  async getIfChanged(key: string, etag: string | null, onBytes: (n: number) => void = () => {}): Promise<{ text: string; etag: string } | 'same' | null> {
    const res = await ok(await this.connection.send(this.path(key), { headers: etag === null ? undefined : { 'if-none-match': etag } }), 304, 404);
    if (res.status === 304) return 'same';
    if (res.status === 404) return missing(res);
    const decoder = new TextDecoder();
    const reader = res.body!.getReader();
    let text = '';
    for (let piece = await reader.read(); !piece.done; piece = await reader.read()) {
      onBytes(piece.value.length);
      text += decoder.decode(piece.value, { stream: true });
    }
    return { text: text + decoder.decode(), etag: etagOf(res)! };
  }

  /**
   * `parse` of an object's text, or null when it doesn't exist. Storage is asked every time, but
   * an object that hasn't changed isn't downloaded or parsed again and gives the same value.
   */
  async getCached<T>(key: string, parse: (text: string) => T): Promise<T | null> {
    const { cache } = this.connection;
    const path = this.path(key);
    const had = cache.get(path);
    const res = await ok(await this.connection.send(path, { headers: had && { 'if-none-match': had.etag } }), 304, 404);
    if (res.status === 304) return had!.value as T;
    cache.delete(path);
    if (res.status === 404) return missing(res);
    const value = parse(await res.text());
    const etag = etagOf(res);
    if (etag) cache.set(path, { etag, value });
    return value;
  }

  /** Stores text only if the object is still the one with `etag`, or still absent when it's null. False when it isn't. */
  async putTextIf(key: string, text: string, etag: string | null): Promise<boolean> {
    const headers = { 'content-type': contentTypeOf(key), ...(etag === null ? { 'if-none-match': '*' } : { 'if-match': etag }) } as Record<string, string>;
    const res = await ok(await this.connection.send(this.path(key), { method: 'PUT', headers, body: new TextEncoder().encode(text) }), 412);
    return res.status !== 412;
  }

  /**
   * `putText`, and `value` becomes what `getCached` gives for `key`: the next read of it is a 304,
   * with nothing to download or parse, unless someone else wrote it since. `key` is one of the person's
   * own lists: the gate takes those compressed, and big ones are sent that way.
   */
  async putCached<T>(key: string, text: string, value: T): Promise<void> {
    const path = this.path(key);
    const headers = { 'content-type': contentTypeOf(key) };
    let res: Response | null = null;
    if (this.connection.gzipLists && text.length > GZIP_FROM) {
      res = await this.connection.send(path, { method: 'PUT', headers: { ...headers, [LIST_ENCODING]: 'gzip' }, body: await gzip(text) });
      // An older gate, put back since this page signed in, refuses the header by name.
      if (res.status === 403 && (await res.clone().text()).includes(LIST_ENCODING)) {
        this.connection.gzipLists = false;
        res = null;
      }
    }
    res ??= await this.connection.send(path, { method: 'PUT', headers, body: new TextEncoder().encode(text) });
    await ok(res);
    const etag = etagOf(res);
    if (etag) this.connection.cache.set(path, { etag, value });
    else this.connection.cache.delete(path);
  }

  /** `.csv` goes up as `text/csv; charset=utf-8`, anything else as `application/json`. */
  async putText(key: string, text: string): Promise<void> {
    await this.putObject(key, new TextEncoder().encode(text), { contentType: contentTypeOf(key) });
  }

  /**
   * One PUT. Everything under `Media/` is write-once (`If-None-Match: *`), and
   * an existing photo answers `'exists'`. There is no multipart: Ceph ignores
   * If-None-Match on CompleteMultipartUpload, and photos fit one PUT.
   */
  async putObject(key: string, body: Blob | Bytes, opts: PutOptions): Promise<'stored' | 'exists'> {
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(await body.arrayBuffer());
    const res = await ok(
      await this.connection.send(this.path(key), {
        method: 'PUT',
        headers: { 'content-type': opts.contentType, ...(key.startsWith('Media/') && { 'if-none-match': '*' }) },
        body: bytes,
        sha256: opts.sha256,
      }),
      412,
    );
    return res.status === 412 ? 'exists' : 'stored';
  }

  async listKeys(prefix: string): Promise<string[]> {
    return (await this.list({ prefix })).flatMap((xml) => xmlValues(xml, 'Key'));
  }

  /** Every object but the photos, with its size: their folder, `Media/`, sorts before every other name. */
  async listFiles(): Promise<{ key: string; size: number }[]> {
    return (await this.list({ 'start-after': 'Media0' })).flatMap((xml) => {
      const sizes = xmlValues(xml, 'Size');
      return xmlValues(xml, 'Key').map((key, i) => ({ key, size: Number(sizes[i]) }));
    });
  }

  private async list(query: Record<string, string>): Promise<string[]> {
    const pages: string[] = [];
    let token = '';
    do {
      const page = { 'list-type': '2', ...query, ...(token ? { 'continuation-token': token } : {}) };
      const xml = await (await ok(await this.connection.send(this.path(), { query: page }))).text();
      pages.push(xml);
      [token = ''] = xmlValues(xml, 'NextContinuationToken');
    } while (token);
    return pages;
  }

  /**
   * A presigned GET URL. `hourStable` floors X-Amz-Date to the hour so `<img>`
   * sources stay identical, and browser-cached, within the hour.
   */
  async presignGet(key: string, { expiresSeconds = 7200, hourStable = false } = {}): Promise<string> {
    const url = this.connection.url(this.path(key), { 'X-Amz-Expires': String(expiresSeconds) });
    const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    const datetime = hourStable ? hour.toISOString().replace(/[:-]|\.\d{3}/g, '') : undefined;
    return (await this.connection.aws.sign(url, { method: 'GET', aws: { signQuery: true, datetime } })).url;
  }
}

/** What reading a package takes of a bucket. */
export type Reads = Pick<Bucket, 'name' | 'getText' | 'getCached' | 'listKeys'>;

/** `/config.json` at the origin; absent means a gate at this origin. */
export async function loadConfig(origin: string = location.origin): Promise<Config> {
  const res = await fetch(new URL('/config.json', origin));
  if (res.status === 404) return { gate: true, endpoint: origin, region: 'us-east-1' };
  return (await ok(res)).json();
}

/** Someone else in the lab whose package this person may read. */
export type LabMember = { name: string; code: string; bucket: Bucket };

export type Session = {
  name: string;
  code: string;
  bucket: Bucket;
  settings: Bucket;
  /** May read every person's package and use the Admin app. Always false without a gate. */
  admin: boolean;
  /** May upload, tag and share. False for a Tagger and for a login that only views data (GATE.md, `canUpload`). */
  canUpload: boolean;
  /** A Tagger: tags other people's uploads at the areas and sites given it, and uploads nothing (GATE.md, People and buckets). */
  tagger: boolean;
  /** Has areas or sites of other people's uploads given it (GATE.md, Area access). */
  granted: boolean;
  /** May make share links. Lab settings can keep them to admins; without a gate, or with one from before that, anyone may. */
  canShare: boolean;
  /** A signed call to one of the gate's own endpoints, such as `/-/lab`. */
  gate: (path: string, options?: SendOptions) => Promise<Response>;
  /** Signs requests as this sign-in, for the gate's extra upload ports. */
  signer: AwsClient;
  /** Makes this session again in a worker, with `sessionFrom`. It holds the password. */
  parts: SessionParts;
};

type Who = {
  name: string;
  code: string;
  bucket: string;
  settingsBucket: string;
  admin?: boolean;
  canUpload?: boolean;
  canShare?: boolean;
  areaAccess?: 'view' | 'tag';
  areas?: string[];
  sites?: unknown[];
  gzipLists?: boolean;
};
export type SessionParts = { config: Config; login: string; password: string; who: Who };

/**
 * The one saved sign-in, written in one step: in localStorage when kept on this computer, else in this tab's
 * sessionStorage. `rev` is the logout revision it was made under; a Logout anywhere raises the revision, so an
 * older record, such as a reopened tab's copy, never signs anyone in again.
 */
export type SavedSignIn = { login: string; password: string; keep: boolean; rev: number };
const SIGNIN_KEY = 'sparcd-next.signin';
const LOGOUT_KEY = 'sparcd-next.logout';

/** The browser's storage, or null under Node or when the browser blocks it. */
function store(kind: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return globalThis[kind] ?? null;
  } catch {
    return null;
  }
}

/** Goes up at every Logout in this browser, so whatever was kept under a lower one is stale. */
export function logoutRev(): number {
  try {
    return Number(store('localStorage')?.getItem(LOGOUT_KEY)) || 0;
  } catch {
    return 0;
  }
}

function read(kind: 'localStorage' | 'sessionStorage'): SavedSignIn | null {
  try {
    const saved = JSON.parse(store(kind)?.getItem(SIGNIN_KEY) ?? 'null') as SavedSignIn | null;
    if (!saved) return null;
    if (saved.rev === logoutRev()) return saved;
    // Made before a Logout, such as a duplicated or reopened tab's copy: it never signs in, so it goes.
    if (saved.rev < logoutRev()) store(kind)?.removeItem(SIGNIN_KEY);
    return null;
  } catch {
    return null;
  }
}

/** The saved sign-in, if no Logout came after it. This tab's own comes first. */
const saved = (): SavedSignIn | null => read('sessionStorage') ?? read('localStorage');

/** The sign-in a restore would use now. */
export const savedSignIn = saved;

const same = (a: SavedSignIn | null, b: SavedSignIn) => a?.login === b.login && a.password === b.password && a.rev === b.rev;

/** Saves a sign-in that just worked: on this computer until Logout when `keep`, else for this tab only. One account per browser, so it replaces any other. */
export function saveSignIn(login: string, password: string, keep: boolean): void {
  const record: SavedSignIn = { login: login.trim().toLowerCase(), password: password.trim(), keep, rev: logoutRev() };
  const before = read('localStorage');
  try {
    store(keep ? 'localStorage' : 'sessionStorage')?.setItem(SIGNIN_KEY, JSON.stringify(record));
    store(keep ? 'sessionStorage' : 'localStorage')?.removeItem(SIGNIN_KEY);
  } catch {}
  // The kept lists are the kept sign-in's own.
  if (!keep || before?.login !== record.login) forgetLists();
}

/** Forgets this tab's own copy, and its old SPARC'd login, for a tab that another account or a Logout elsewhere has signed out. */
export function forgetTabSignIn(): void {
  try {
    store('sessionStorage')?.removeItem(SIGNIN_KEY);
  } catch {}
  forgetOldLogin();
}

/** Removes `record` where it's stored, and nothing else: a stale tab's failure must not drop another's sign-in. True when it did. */
export function forgetSignIn(record: SavedSignIn): boolean {
  let forgot = false;
  for (const kind of ['sessionStorage', 'localStorage'] as const) {
    if (!same(read(kind), record)) continue;
    try {
      store(kind)?.removeItem(SIGNIN_KEY);
      forgot = true;
    } catch {}
  }
  if (forgot) {
    forgetLists();
    forgetOldLogin();
    forgetOldKept();
  }
  return forgot;
}

/** Calls `then` when a Logout in another tab raises the logout revision. Returns the way to stop. */
export function onLogout(then: () => void): () => void {
  const listen = (e: StorageEvent) => e.key === LOGOUT_KEY && then();
  addEventListener('storage', listen);
  return () => removeEventListener('storage', listen);
}

/** Throws `S3Error` with status 403 for a wrong login or password. */
export async function signIn(config: Config, login: string, password: string): Promise<Session> {
  login = login.trim().toLowerCase();
  password = password.trim();
  const connection = new Connection(config.endpoint, config.region, login, password);
  let who: Who;
  if (config.gate) {
    who = await (await ok(await connection.send('/-/whoami'))).json();
  } else {
    who = { name: login, code: login, bucket: `${config.bucketPrefix}${login}`, settingsBucket: config.settingsBucket! };
    await ok(await connection.send(`/${encode(who.bucket)}`, { query: { 'list-type': '2', 'max-keys': '1' } }));
  }
  return sessionFrom({ config, login, password, who });
}

/** The session a sign-in made, from its `parts`, without asking the gate again. */
export function sessionFrom(parts: SessionParts): Session {
  const { config, login, password, who } = parts;
  const connection = new Connection(config.endpoint, config.region, login, password);
  connection.gzipLists = who.gzipLists === true;
  return {
    name: who.name,
    code: who.code,
    bucket: new Bucket(connection, who.bucket),
    settings: new Bucket(connection, who.settingsBucket),
    admin: who.admin === true,
    canUpload: who.canUpload !== false,
    tagger: who.canUpload === false && who.areaAccess === 'tag',
    granted: !!(who.areas?.length || who.sites?.length),
    canShare: who.canShare !== false,
    gate: async (path, options) => (config.gate ? connection.send(path, options) : new Response(null, { status: 404 })),
    signer: connection.aws,
    parts,
  };
}

/**
 * Signs in again from the saved sign-in, or returns null. It writes nothing back. It holds only if the saved
 * sign-in is still the one it started from, so a Logout or another account while it runs wins; else it starts over.
 * `kept` says it came from this computer rather than this tab, and `password` is the one it used.
 */
export async function restoreSession(config: Config): Promise<{ session: Session; password: string; kept: boolean } | null> {
  for (let record = saved(); record; ) {
    let session: Session | null = null;
    try {
      session = await signIn(config, record.login, record.password);
    } catch (err) {
      if (!(err instanceof S3Error && err.status === 403) || isClockError(err)) throw err;
      forgetSignIn(record);
    }
    const now = saved();
    if (same(now, record)) return session && { session, password: record.password, kept: record.keep };
    record = now;
  }
  // A tab closed in the middle of its Logout, or asleep during another's, may have left them.
  forgetLists();
  forgetOldLogin();
  return null;
}

/** Logout: every saved sign-in in this browser stops working, in every tab and on the next visit. */
export function signOut(): void {
  try {
    const local = store('localStorage');
    local?.setItem(LOGOUT_KEY, String(logoutRev() + 1));
    local?.removeItem(SIGNIN_KEY);
  } catch {}
  forgetTabSignIn();
  forgetLists();
  forgetOldKept();
}
