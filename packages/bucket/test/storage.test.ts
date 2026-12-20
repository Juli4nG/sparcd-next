import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S3Error, forgetSignIn, restoreSession, saveSignIn, savedSignIn, signIn, signOut, type Config } from '../src';
import { fakeS3 } from './fakeS3';

const gate: Config = { gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' };
let s3: ReturnType<typeof fakeS3>;

beforeEach(() => {
  s3 = fakeS3();
  vi.stubGlobal('fetch', s3.fetch);
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => vi.restoreAllMocks());

const signedHeaders = (h: Headers) => /SignedHeaders=([^,]+)/.exec(h.get('authorization')!)![1].split(';');

describe('storage', () => {
  it('signs in through whoami with a real empty-body hash', async () => {
    const session = await signIn(gate, '  Ana ', ' maple-river-stone-cloud ');
    expect([session.name, session.code, session.bucket.name, session.settings.name]).toEqual(['Ana', 'ana', 'sparcd-next-ana', 'sparcd-next-settings']);
    const [req] = s3.requests;
    expect(req.url.pathname).toBe('/-/whoami');
    expect(req.headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update('').digest('hex'));
    expect(req.headers.get('authorization')).toContain('Credential=ana/');
  });

  it('carries whether this person may make share links; a gate that says nothing of it means yes', async () => {
    expect((await signIn(gate, 'ana', 'pw')).canShare).toBe(true);
    const who = { name: 'Ana', code: 'ana', bucket: 'sparcd-next-ana', settingsBucket: 'sparcd-next-settings', admin: false, canShare: false };
    vi.stubGlobal('fetch', async (req: Request) => (new URL(req.url).pathname === '/-/whoami' ? Response.json(who) : s3.fetch(req)));
    expect((await signIn(gate, 'ana', 'pw')).canShare).toBe(false);
  });

  it('knows a Tagger, and whether it was given anything to tag', async () => {
    const who = { name: 'Tia', code: 'tia', bucket: 'sparcd-next-tia', settingsBucket: 'sparcd-next-settings', admin: false, canUpload: false, canShare: false };
    const as = async (more: object) => {
      vi.stubGlobal('fetch', async (req: Request) => (new URL(req.url).pathname === '/-/whoami' ? Response.json({ ...who, ...more }) : s3.fetch(req)));
      const session = await signIn(gate, 'tia', 'pw');
      return [session.canUpload, session.tagger, session.granted];
    };
    expect(await as({ areaAccess: 'tag', areas: [], sites: ['north-wash'] })).toEqual([false, true, true]);
    expect(await as({ areaAccess: 'tag', areas: [], sites: [] })).toEqual([false, true, false]);
    expect(await as({ areaAccess: 'view', areas: ['Area 1'], sites: [] })).toEqual([false, false, true]);
    expect(await as({ canUpload: true, areaAccess: 'tag', areas: ['Area 1'] })).toEqual([true, false, true]);
  });

  it('reports a wrong password as a 403', async () => {
    s3.failures.push(403);
    await expect(signIn(gate, 'ana', 'nope')).rejects.toMatchObject({ name: 'S3Error', status: 403 });
  });

  it('derives the session from config without a gate', async () => {
    const config: Config = { gate: false, endpoint: 'https://minio.example.org/', region: 'us-east-1', settingsBucket: 'sparcd-next-settings', bucketPrefix: 'sparcd-next-' };
    const session = await signIn(config, 'ana', 'secret');
    expect([session.name, session.code, session.bucket.name, session.canShare]).toEqual(['ana', 'ana', 'sparcd-next-ana', true]);
    expect(s3.requests[0].url.href).toBe('https://minio.example.org/sparcd-next-ana?list-type=2&max-keys=1');
  });

  it('PUTs with an encoded path, signed content-type and a real hash; write-once returns exists', async () => {
    const { bucket } = await signIn(gate, 'ana', 'pw');
    const body = new TextEncoder().encode('jpeg bytes');
    const sha = createHash('sha256').update(body).digest('hex');
    const key = `Media/${sha}/My Photo (1)+&.JPG`;
    expect(await bucket.putObject(key, body, { contentType: 'image/jpeg', sha256: sha })).toBe('stored');
    const put = s3.requests.at(-1)!;
    expect(put.url.pathname).toBe(`/sparcd-next-ana/Media/${sha}/My%20Photo%20%281%29%2B%26.JPG`);
    expect(put.headers.get('x-amz-content-sha256')).toBe(sha);
    expect(signedHeaders(put.headers)).toEqual(expect.arrayContaining(['content-type', 'if-none-match', 'x-amz-content-sha256', 'host']));
    expect(await bucket.putObject(key, new Blob([body]), { contentType: 'image/jpeg' })).toBe('exists');
    expect(s3.requests.at(-1)!.headers.get('x-amz-content-sha256')).toBe(sha);
  });

  it('reads text, with null for a missing object', async () => {
    const { bucket } = await signIn(gate, 'ana', 'pw');
    await bucket.putText('media.csv', 'mediaID\n');
    expect(s3.objects.get('sparcd-next-ana/media.csv')!.contentType).toBe('text/csv; charset=utf-8');
    expect(await bucket.getText('media.csv')).toBe('mediaID\n');
    expect(await bucket.getText('deployments.csv')).toBeNull();
  });

  it('tries a PUT again when its body stalled on the way', async () => {
    const { bucket } = await signIn(gate, 'ana', 'pw');
    s3.failures.push(408);
    await bucket.putCached('media.csv', 'mediaID\n', []);
    expect(s3.text('sparcd-next-ana/media.csv')).toBe('mediaID\n');
  });

  it('sends a big list compressed to a gate that takes it so, and any other as it is', async () => {
    const list = `mediaID\n${'a\n'.repeat(40_000)}`;
    const save = async (who: object, text: string) => {
      vi.stubGlobal('fetch', async (req: Request) =>
        new URL(req.url).pathname === '/-/whoami' ? Response.json({ name: 'Ana', code: 'ana', bucket: 'sparcd-next-ana', settingsBucket: 'sparcd-next-settings', ...who }) : s3.fetch(req),
      );
      const { bucket } = await signIn(gate, 'ana', 'pw');
      await bucket.putCached('media.csv', text, []);
      return s3.requests.at(-1)!;
    };
    const zipped = await save({ gzipLists: true }, list);
    expect(zipped.headers.get('x-amz-sparcd-list-encoding')).toBe('gzip');
    expect(signedHeaders(zipped.headers)).toContain('x-amz-sparcd-list-encoding');
    expect(zipped.headers.get('x-amz-content-sha256')).toBe(createHash('sha256').update(zipped.body).digest('hex'));
    expect(gunzipSync(zipped.body).toString()).toBe(list);
    for (const plain of [await save({ gzipLists: true }, 'mediaID\na\n'), await save({}, list)]) {
      expect(plain.headers.get('x-amz-sparcd-list-encoding')).toBeNull();
      expect(new TextDecoder().decode(plain.body)).toMatch(/^mediaID\na\n/);
    }
  });

  it('saves a big list plain, from then on, when the gate turns out to be an older one', async () => {
    const list = `mediaID\n${'a\n'.repeat(40_000)}`;
    const refused: string[] = [];
    vi.stubGlobal('fetch', async (req: Request) => {
      const { pathname } = new URL(req.url);
      if (pathname === '/-/whoami') return Response.json({ name: 'Ana', code: 'ana', bucket: 'sparcd-next-ana', settingsBucket: 'sparcd-next-settings', gzipLists: true });
      if (!req.headers.has('x-amz-sparcd-list-encoding')) return s3.fetch(req);
      refused.push(pathname);
      const why = refused.length === 1 ? 'login is paused' : 'header not accepted: x-amz-sparcd-list-encoding';
      return new Response(`<Error><Code>AccessDenied</Code><Message>${why}</Message></Error>`, { status: 403 });
    });
    const { bucket } = await signIn(gate, 'ana', 'pw');
    // Any other refusal is the save's answer, and the next one is still tried compressed.
    await expect(bucket.putCached('media.csv', list, [])).rejects.toMatchObject({ status: 403 });
    expect(s3.objects.size).toBe(0);
    await bucket.putCached('media.csv', list, []);
    expect(s3.text('sparcd-next-ana/media.csv')).toBe(list);
    await bucket.putCached('media.csv', `${list}b\n`, []);
    expect(s3.text('sparcd-next-ana/media.csv')).toBe(`${list}b\n`);
    expect(refused).toHaveLength(2);
  });

  it('retries 5xx and gives up after five attempts', async () => {
    const { bucket } = await signIn(gate, 'ana', 'pw');
    s3.failures.push(503, 500);
    await bucket.putText('lab.json', '{}');
    expect(s3.objects.has('sparcd-next-ana/lab.json')).toBe(true);
    s3.failures.push(503, 503, 503, 503, 503);
    await expect(bucket.getText('lab.json')).rejects.toBeInstanceOf(S3Error);
  });

  it('lists keys across pages', async () => {
    const { bucket } = await signIn(gate, 'ana', 'pw');
    for (const k of ['Media/a/1.jpg', 'Media/a/thumb.jpg', 'Media/b/R&D.jpg', 'media.csv']) await bucket.putText(k, '');
    expect(await bucket.listKeys('Media/')).toEqual(['Media/a/1.jpg', 'Media/a/thumb.jpg', 'Media/b/R&D.jpg']);
  });

  it('sends a large photo in one PUT, and only Media/ is write-once', async () => {
    const { bucket } = await signIn(gate, 'ana', 'pw');
    const big = new Uint8Array(17 * 1024 * 1024).map((_, i) => i % 251);
    expect(await bucket.putObject('Media/x/big.jpg', big, { contentType: 'image/jpeg' })).toBe('stored');
    expect(s3.requests.filter((r) => r.method === 'PUT')).toHaveLength(1);
    expect(await bucket.putObject('Media/x/big.jpg', big, { contentType: 'image/jpeg' })).toBe('exists');
    await bucket.putText('media.csv', 'mediaID\n');
    expect(s3.requests.at(-1)!.headers.get('if-none-match')).toBeNull();
  });

  it('presigns hour-stable URLs', async () => {
    const { bucket } = await signIn(gate, 'ana', 'pw');
    const a = new URL(await bucket.presignGet('Media/x/thumb.jpg', { hourStable: true }));
    const b = new URL(await bucket.presignGet('Media/x/thumb.jpg', { hourStable: true }));
    expect(a.href).toBe(b.href);
    expect(a.pathname).toBe('/sparcd-next-ana/Media/x/thumb.jpg');
    expect(a.searchParams.get('X-Amz-Date')).toMatch(/^\d{8}T\d{2}0000Z$/);
    expect(a.searchParams.get('X-Amz-Expires')).toBe('7200');
    const week = new URL(await bucket.presignGet('shared/k3/datapackage.json', { expiresSeconds: 604_800 }));
    expect(week.searchParams.get('X-Amz-Expires')).toBe('604800');
  });
});

describe('staying signed in', () => {
  const store = () => {
    const items = new Map<string, string>();
    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), removeItem: (k: string) => void items.delete(k), items };
  };
  let tab: ReturnType<typeof store>;
  let computer: ReturnType<typeof store>;
  beforeEach(() => {
    tab = store();
    computer = store();
    vi.stubGlobal('sessionStorage', tab);
    vi.stubGlobal('localStorage', computer);
  });
  afterEach(() => vi.unstubAllGlobals());
  /** The browser closed and opened again: the tab's storage is gone, the computer's stays. */
  const reopen = () => {
    tab = store();
    vi.stubGlobal('sessionStorage', tab);
  };
  const signin = () => tab.items.get('sparcd-next.signin') ?? computer.items.get('sparcd-next.signin');

  it('keeps the login on this computer only when asked, and Logout clears it', async () => {
    saveSignIn('Ana ', 'pw', false);
    expect(computer.items.has('sparcd-next.signin')).toBe(false);
    reopen();
    expect(await restoreSession(gate)).toBeNull();

    saveSignIn('ana', 'pw', true);
    expect(tab.items.has('sparcd-next.signin')).toBe(false);
    reopen();
    const restored = await restoreSession(gate);
    expect([restored?.session.code, restored?.password, restored?.kept]).toEqual(['ana', 'pw', true]);

    signOut();
    expect(signin()).toBeUndefined();
    expect(await restoreSession(gate)).toBeNull();
  });

  it('writes nothing back when restoring, and a Logout while it runs wins', async () => {
    saveSignIn('ana', 'pw', true);
    const kept = computer.items.get('sparcd-next.signin');
    expect(await restoreSession(gate)).not.toBeNull();
    expect([tab.items.size, computer.items.get('sparcd-next.signin')]).toEqual([0, kept]);

    let answer: (() => void) | undefined;
    vi.stubGlobal('fetch', async (req: Request) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return s3.fetch(req);
    });
    const restoring = restoreSession(gate);
    await vi.waitFor(() => expect(answer).toBeDefined());
    signOut();
    answer!();
    expect(await restoring).toBeNull();
    expect(signin()).toBeUndefined();
  });

  it('never signs in from a copy made before a Logout, such as a reopened tab\'s', async () => {
    saveSignIn('ana', 'pw', false);
    const copy = tab.items.get('sparcd-next.signin')!;
    signOut();
    tab.items.set('sparcd-next.signin', copy);
    expect(savedSignIn()).toBeNull();
    expect(await restoreSession(gate)).toBeNull();
    expect(s3.requests).toHaveLength(0);
  });

  it('deletes a copy made before a Logout when it comes across it, rather than keeping the old password', () => {
    saveSignIn('ana', 'pw', false);
    const copy = tab.items.get('sparcd-next.signin')!;
    saveSignIn('ana', 'pw', true);
    const kept = computer.items.get('sparcd-next.signin')!;
    signOut();
    tab.items.set('sparcd-next.signin', copy);
    computer.items.set('sparcd-next.signin', kept);
    expect(savedSignIn()).toBeNull();
    expect([tab.items.has('sparcd-next.signin'), computer.items.has('sparcd-next.signin')]).toEqual([false, false]);
  });

  it('a 403 forgets only the login that failed, never another one saved since', async () => {
    saveSignIn('bob', 'good', true);
    tab.items.set('sparcd-next.signin', JSON.stringify({ login: 'ana', password: 'old', keep: false, rev: 0 }));
    s3.failures.push(403);
    expect((await restoreSession(gate))?.password).toBe('good');
    expect(tab.items.has('sparcd-next.signin')).toBe(false);
    expect(savedSignIn()).toMatchObject({ login: 'bob', password: 'good' });

    reopen();
    s3.failures.push(403);
    expect(await restoreSession(gate)).toBeNull();
    expect(savedSignIn()).toBeNull();
  });

  it('another account signing in while a restore runs: the restore starts over with that one', async () => {
    saveSignIn('ana', 'pw', true);
    let answer: (() => void) | undefined;
    vi.stubGlobal('fetch', async (req: Request) => {
      if (!answer) await new Promise<void>((resolve) => (answer = resolve));
      return s3.fetch(req);
    });
    const restoring = restoreSession(gate);
    await vi.waitFor(() => expect(answer).toBeDefined());
    saveSignIn('bob', 'pw2', true);
    answer!();
    expect((await restoring)?.password).toBe('pw2');
  });

  it("the can't-reach-the-server Sign out forgets only the sign-in that failed, not another account's saved since", () => {
    saveSignIn('ana', 'pw', true);
    const tried = savedSignIn()!;
    saveSignIn('bob', 'pw2', true);
    expect(forgetSignIn(tried)).toBe(false);
    expect(savedSignIn()).toMatchObject({ login: 'bob' });
    expect(forgetSignIn(savedSignIn()!)).toBe(true);
    expect(savedSignIn()).toBeNull();
  });
});
