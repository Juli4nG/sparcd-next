import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { S3Error, parseTable, serializeTable, uploadingCount, type Observation, type Session } from '@sparcd/bucket';
import { CHECKPOINT_EVERY, FIRST_CHECKPOINT, IN_FLIGHT_BYTES, MAX_FILE_BYTES, sendCard, type Failure, type Progress } from '../src/send/send';

const sha = (name: string) => createHash('sha256').update(name).digest('hex');
const MiB = 2 ** 20;

/** Bytes of files the pool is working on right now, and the most there ever were. */
const busy = { now: 0, max: 0, files: 0, maxFiles: 0 };
const frames: string[] = [];
/** Files the worker was given to read. */
const read: string[] = [];
/** Files the browser can't read right now. */
const locked = new Set<string>();
/** Worker pools made and not yet closed. */
const pools = { open: 0 };

vi.mock('../src/send/pool', () => ({
  createPool: () => (pools.open++, {
    read: async (file: File) => {
      if (locked.has(file.name)) throw Object.assign(new Error('The file could not be read'), { name: 'NotReadableError' });
      read.push(file.name);
      return { sha256: sha(file.name), dateTimeOriginal: '2026:11:17 10:00:00' };
    },
    derive: async (file: File, frame?: unknown) => {
      if (file.name === 'BAD.JPG') throw Object.assign(new Error('The source image could not be decoded.'), { name: 'InvalidStateError' });
      if (file.name === 'PACKED.MOV') throw Object.assign(new Error('MP4 movie header is compressed'), { name: 'CameraDataError' });
      if (frame) frames.push(file.name);
      busy.now += file.size;
      busy.max = Math.max(busy.max, busy.now);
      busy.maxFiles = Math.max(busy.maxFiles, ++busy.files);
      await new Promise((r) => setTimeout(r, 5));
      busy.now -= file.size;
      busy.files--;
      return { thumb: new Blob(), thumbSha256: 't', view: new Blob(), viewSha256: 'v', original: new Blob(), originalSha256: 'o', cameraData: new Blob(), cameraDataSha256: 'c' };
    },
    close: () => void pools.open--,
  }),
}));

vi.mock('../src/send/still', () => ({ stillFrame: async () => ({ still: true }) }));

// Photos go through the shards, not the bucket; keep what they were given. `stored` is what listing Media/ shows.
const puts: string[] = [];
const stored = new Set<string>();
const types = new Map<string, string>();
/** How a put of `key` goes: what it throws, whether the file was stored before the answer got lost, how long it takes. */
let fault: (key: string) => { error?: unknown; stored?: boolean; ms?: number } | undefined;
/** What opening the shards throws. */
let shardsDown: Error | undefined;
vi.mock('../src/send/shards', () => ({
  openShards: async () => {
    if (shardsDown) throw shardsDown;
    return {
      live: () => 1,
      put: async (key: string, _body: unknown, _sha: string, contentType: string) => {
        const f = fault(key);
        if (f?.ms) await new Promise((r) => setTimeout(r, f.ms));
        if (!f?.error || f.stored) {
          puts.push(key);
          stored.add(key);
          types.set(key, contentType);
        }
        if (f?.error) throw f.error;
      },
    };
  },
}));

/** A file that says it is `size` bytes without holding them. */
const sized = (name: string, size: number) => {
  const file = new File([name], name);
  Object.defineProperty(file, 'size', { value: size });
  return { path: `DCIM/${name}`, file };
};

function fakeSession() {
  const store = new Map<string, string>();
  const bucket = {
    name: 'sparcd-next-test',
    getText: async (key: string) => store.get(key) ?? null,
    putText: async (key: string, text: string) => void store.set(key, text),
    getCached: async <T,>(key: string, parse: (text: string) => T) => (store.has(key) ? parse(store.get(key)!) : null),
    putCached: async (key: string, text: string) => void store.set(key, text),
    listKeys: async (prefix: string) => [...store.keys(), ...stored].filter((k) => k.startsWith(prefix)),
  };
  return { store, session: { name: 'Ben', bucket } as unknown as Session };
}

const card = ['IMG_1.JPG', 'BAD.JPG', 'IMG_2.JPG'].map((n) => ({ path: `DCIM/${n}`, file: new File([n], n) }));
const site = { locationID: 'x', locationName: 'X', latitude: 31.5, longitude: -110.5, deploymentGroups: '' };
const lab = { title: 'Lab', timeZone: 'America/Phoenix', shareLicenses: [] };

const send = (session: Session, deploymentID = 'x_2026-11-17', files = card) =>
  sendCard({
    session,
    lab,
    details: Promise.resolve({ site, deploymentID, comments: '' }),
    card: files,
    reads: new Map(),
    mine: new Set(),
    onProgress: () => {},
    signal: new AbortController().signal,
  });

/** A run whose details come later, as when the volunteer is still answering; `waiting` settles once every photo is up. */
function sendLater(session: Session, files = card) {
  let answer!: (deploymentID: string) => void;
  let uploaded!: () => void;
  const waiting = new Promise<void>((r) => (uploaded = r));
  const stop = new AbortController();
  const run = sendCard({
    session,
    lab,
    details: new Promise((r) => (answer = (deploymentID) => r({ site, deploymentID, comments: '' }))),
    card: files,
    reads: new Map(),
    mine: new Set(),
    onProgress: (p) => p.phase === 'waiting' && uploaded(),
    signal: stop.signal,
  });
  return { run, waiting, answer, stop: () => stop.abort() };
}

const at = (path: string, name = path.split('/').pop()!) => ({ path, file: new File([name], name) });
const rows = (store: Map<string, string>) => store.get('media.csv')!.trim().split('\n').slice(1);
const deployments = (store: Map<string, string>) => parseTable('deployments', store.get('deployments.csv') ?? '');
/** The upload's `uploading:` count as stored, undefined without one. */
const countOf = (store: Map<string, string>, id = 'x_2026-11-17') => uploadingCount(deployments(store).find((d) => d.deploymentID === id)!);
const byName = (failed: Failure[]) => [...failed].sort((a, b) => a.name.localeCompare(b.name));

beforeEach(() => {
  puts.length = 0;
  stored.clear();
  frames.length = 0;
  read.length = 0;
  locked.clear();
  fault = () => undefined;
  shardsDown = undefined;
  pools.open = 0;
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(busy, { now: 0, max: 0, files: 0, maxFiles: 0 });
});

describe('sendCard', () => {
  it('leaves out a photo that cannot be decoded, without storing its original', async () => {
    const { store, session } = fakeSession();
    const outcome = await send(session);
    expect(outcome.failed).toEqual([{ name: 'BAD.JPG', reason: 'damaged' }]);
    expect(outcome.cardHasPhotos).toBe(true);
    expect(puts.some((k) => k.startsWith(`Media/${sha('BAD.JPG')}/`))).toBe(false);
    expect(puts.filter((k) => k.startsWith(`Media/${sha('IMG_1.JPG')}/`))).toHaveLength(4);
    expect(store.get('media.csv')!.trim().split('\n')).toHaveLength(3);
    expect(store.has('datapackage.json')).toBe(true);
  });

  it('still writes datapackage.json when every photo was already saved', async () => {
    const { store, session } = fakeSession();
    await send(session);
    store.delete('datapackage.json');
    puts.length = 0;
    const again = await send(session);
    expect(again.alreadySaved).toEqual([{ deploymentID: 'x_2026-11-17', site: 'X', names: ['IMG_1.JPG', 'IMG_2.JPG'] }]);
    expect(again.cardHasPhotos).toBe(true);
    expect(puts).toEqual([]);
    expect(store.has('datapackage.json')).toBe(true);
    const elsewhere = await send(session, 'x_2026-11-18');
    expect(elsewhere.cardHasPhotos).toBe(false);
    expect(elsewhere.alreadySaved).toEqual([{ deploymentID: 'x_2026-11-17', site: 'X', names: ['IMG_1.JPG', 'IMG_2.JPG'] }]);
  });

  it('tells a second copy in the same folder apart from a photo uploaded before, and names files by their path in the folder', async () => {
    const { session } = fakeSession();
    const same = (path: string) => ({ path, file: new File(['IMG_1.JPG'], 'IMG_1.JPG') });
    const outcome = await send(session, 'x_2026-11-17', [same('CARD/IMG_1.JPG'), same('CARD/MISC/IMG_1.JPG'), { path: 'CARD/MISC/BAD.JPG', file: new File(['BAD.JPG'], 'BAD.JPG') }]);
    expect(outcome.alreadySaved).toEqual([]);
    expect(outcome.copies).toEqual(['MISC/IMG_1.JPG']);
    expect(outcome.failed).toEqual([{ name: 'MISC/BAD.JPG', reason: 'damaged' }]);
  });

  it('keeps a fresh bucket’s one upload row, without its count, when no photo was usable, so the package stays whole', async () => {
    const { store, session } = fakeSession();
    const outcome = await send(session, 'x_2026-11-17', card.filter((c) => c.file.name === 'BAD.JPG'));
    expect(outcome.failed).toEqual([{ name: 'BAD.JPG', reason: 'damaged' }]);
    expect(outcome.cardHasPhotos).toBe(false);
    expect(deployments(store).map((d) => [d.deploymentID, d.deploymentTags])).toEqual([['x_2026-11-17', '']]);
    expect(rows(store)).toEqual([]);
    expect(store.has('datapackage.json')).toBe(true);
  });

  it('finishes without writing a package when nothing in the folder could be read', async () => {
    const { store, session } = fakeSession();
    locked.add('LOCKED.JPG');
    const outcome = await send(session, 'x_2026-11-17', [at('DCIM/LOCKED.JPG')]);
    expect(outcome.failed).toEqual([{ name: 'LOCKED.JPG', reason: 'unreadable' }]);
    expect([...store.keys()]).toEqual([]);
  });

  it('uploads a video with its still, its own content type, and a video row', async () => {
    const { store, session } = fakeSession();
    const files = [...card.filter((c) => c.file.name !== 'BAD.JPG'), sized('CLIP_1.MP4', 10), sized('CLIP_2.MOV', 10)];
    const outcome = await send(session, 'x_2026-11-17', files);
    expect(outcome.failed).toEqual([]);
    expect(frames.sort()).toEqual(['CLIP_1.MP4', 'CLIP_2.MOV']);
    const mp4 = `Media/${sha('CLIP_1.MP4')}`;
    expect(types.get(`${mp4}/CLIP_1.MP4`)).toBe('video/mp4');
    expect(types.get(`${mp4}/thumb.jpg`)).toBe('image/jpeg');
    expect(types.get(`${mp4}/view.jpg`)).toBe('image/jpeg');
    expect(types.get(`Media/${sha('CLIP_2.MOV')}/CLIP_2.MOV`)).toBe('video/quicktime');
    expect(types.get(`Media/${sha('IMG_1.JPG')}/IMG_1.JPG`)).toBe('image/jpeg');
    const csv = store.get('media.csv')!;
    expect(csv).toContain(',CLIP_1.MP4,video/mp4,');
    expect(csv).toContain(',CLIP_2.MOV,video/quicktime,');
  });

  it('never uploads a video whose camera data could not be removed, and names it apart', async () => {
    const { store, session } = fakeSession();
    const outcome = await send(session, 'x_2026-11-17', [...card, sized('PACKED.MOV', 10)]);
    expect(byName(outcome.failed)).toEqual([
      { name: 'BAD.JPG', reason: 'damaged' },
      { name: 'PACKED.MOV', reason: 'notCleaned' },
    ]);
    expect(puts.some((k) => k.includes(sha('PACKED.MOV')))).toBe(false);
    expect(store.get('media.csv')).not.toContain('PACKED.MOV');
  });

  it('leaves out an empty file as damaged, video or photo, without reading or storing it', async () => {
    const { store, session } = fakeSession();
    const empty = (name: string) => ({ path: `DCIM/${name}`, file: new File([], name) });
    const outcome = await send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), empty('EMPTY.MP4'), empty('EMPTY.JPG')]);
    expect(byName(outcome.failed)).toEqual([
      { name: 'EMPTY.JPG', reason: 'damaged' },
      { name: 'EMPTY.MP4', reason: 'damaged' },
    ]);
    expect(read).toEqual(['IMG_1.JPG']);
    const img = `Media/${sha('IMG_1.JPG')}`;
    expect(puts.sort()).toEqual([`${img}/IMG_1.JPG`, `${img}/camera-data.exif`, `${img}/thumb.jpg`, `${img}/view.jpg`]);
    expect(store.get('media.csv')).not.toContain('EMPTY');
  });

  it('writes nothing to the package once a run is cancelled, even if its details come after', async () => {
    const { store, session } = fakeSession();
    const later = sendLater(session);
    await later.waiting;
    later.stop();
    later.answer('x_2026-11-17');
    await expect(later.run).rejects.toThrow();
    expect([...store.keys()]).toEqual([]);
  });

  it('gives a photo and its copies one result: the first copy’s', async () => {
    const { session } = fakeSession();
    await send(session, 'x_2026-11-17', [at('CARD/IMG_1.JPG')]);
    const outcome = await send(session, 'x_2026-11-17', [at('CARD/IMG_1.JPG'), at('CARD/MISC/IMG_1.JPG'), at('CARD/BAD.JPG'), at('CARD/MISC/BAD.JPG'), at('CARD/IMG_2.JPG')]);
    expect(outcome.alreadySaved).toEqual([{ deploymentID: 'x_2026-11-17', site: 'X', names: ['IMG_1.JPG'] }]);
    expect(outcome.copies).toEqual(['MISC/IMG_1.JPG']);
    expect(outcome.failed).toEqual([
      { name: 'BAD.JPG', reason: 'damaged' },
      { name: 'MISC/BAD.JPG', reason: 'damaged' },
    ]);
  });

  it('keeps rows another tab wrote meanwhile, adds no deployment for them, and says where they are', async () => {
    const { store, session } = fakeSession();
    const later = sendLater(session);
    await later.waiting;
    await send(session, 'x_2026-11-20');
    later.answer('x_2026-11-17');
    const outcome = await later.run;
    expect(outcome.alreadySaved).toEqual([{ deploymentID: 'x_2026-11-20', site: 'X', names: ['IMG_1.JPG', 'IMG_2.JPG'] }]);
    expect(outcome.cardHasPhotos).toBe(false);
    expect(store.get('deployments.csv')).not.toContain('x_2026-11-17');
  });

  it('marks a photo kept in the copy of an upload someone shared', async () => {
    const { store, session } = fakeSession();
    await send(session);
    const share = `${'k'.repeat(26)}-1`;
    const copy = parseTable('deployments', store.get('deployments.csv')!)[0];
    store.set('deployments.csv', serializeTable('deployments', [{ ...copy, deploymentID: share, locationID: '', locationName: '', deploymentGroups: `share:${'k'.repeat(26)}` }]));
    store.set('media.csv', store.get('media.csv')!.replaceAll('x_2026-11-17', share));
    const outcome = await send(session);
    expect(outcome.alreadySaved).toEqual([{ deploymentID: share, site: share, names: ['IMG_1.JPG', 'IMG_2.JPG'], shared: true }]);
  });

  it('leaves out a file over the size limit without reading it, and counts it as done', async () => {
    const { store, session } = fakeSession();
    const done: number[] = [];
    const outcome = await sendCard({
      session,
      lab,
      details: Promise.resolve({ site, deploymentID: 'x_2026-11-17', comments: '' }),
      card: [sized('BIG.MP4', MAX_FILE_BYTES + 1), sized('OK.MP4', MAX_FILE_BYTES)],
      reads: new Map(),
      mine: new Set(),
      onProgress: (p) => p.phase === 'sending' && done.push(p.done),
      signal: new AbortController().signal,
    });
    expect(outcome.failed).toEqual([{ name: 'BIG.MP4', reason: 'tooBig' }]);
    expect(puts.some((k) => k.includes(sha('BIG.MP4')))).toBe(false);
    expect(store.get('media.csv')).toContain(',OK.MP4,video/mp4,');
    expect(done.at(-1)).toBe(2);
  });

  it('saves the first rows early, so others can start on a long upload', async () => {
    const { store, session } = fakeSession();
    const saves: number[] = [];
    const { putCached } = session.bucket;
    session.bucket.putCached = async (key, text, value) => {
      if (key === 'media.csv') saves.push(text.trim().split('\n').length - 1);
      await putCached(key, text, value);
    };
    await send(session, 'x_2026-11-17', Array.from({ length: 60 }, (_, i) => sized(`IMG_${i}.JPG`, 1)));
    // The upload's row comes first, with the package's empty tables; then nothing until the end, with 60 photos.
    expect(saves).toEqual([0, FIRST_CHECKPOINT, 60]);
    expect(store.get('media.csv')!.trim().split('\n')).toHaveLength(61);
  });

  it('keeps the bytes of files in flight within the budget, and sends a bigger file alone', async () => {
    const { session } = fakeSession();
    await send(session, 'x_2026-11-17', Array.from({ length: 9 }, (_, i) => sized(`V${i}.MP4`, 64 * MiB)));
    expect(busy.max).toBe(IN_FLIGHT_BYTES);
    expect(busy.maxFiles).toBe(3);

    Object.assign(busy, { max: 0, maxFiles: 0 });
    await send(session, 'x_2026-11-18', [sized('A.MP4', 200 * MiB), sized('B.MP4', 1 * MiB), sized('C.MP4', 250 * MiB)]);
    expect(busy.maxFiles).toBe(1);
    expect(busy.max).toBe(250 * MiB);
  });

  it('gives each file that didn’t upload its reason, and counts them apart from the uploaded ones', async () => {
    const { store, session } = fakeSession();
    locked.add('LOCKED.JPG');
    let last: Progress | undefined;
    const outcome = await sendCard({
      session,
      lab,
      details: Promise.resolve({ site, deploymentID: 'x_2026-11-17', comments: '' }),
      card: [at('DCIM/IMG_1.JPG'), at('DCIM/BAD.JPG'), at('DCIM/LOCKED.JPG'), sized('BIG.MP4', MAX_FILE_BYTES + 1), sized('PACKED.MOV', 10)],
      reads: new Map(),
      mine: new Set(),
      onProgress: (p) => (last = p),
      signal: new AbortController().signal,
    });
    expect(byName(outcome.failed)).toEqual([
      { name: 'BAD.JPG', reason: 'damaged' },
      { name: 'BIG.MP4', reason: 'tooBig' },
      { name: 'LOCKED.JPG', reason: 'unreadable' },
      { name: 'PACKED.MOV', reason: 'notCleaned' },
    ]);
    expect(last).toMatchObject({ phase: 'waiting', done: 5, failed: 4, already: 0, total: 5 });
    expect(rows(store)).toHaveLength(1);
  });

  it('lists the photos storage didn’t answer for, starts none of the photos waiting their turn, and saves rows only for the photos stored', async () => {
    const { store, session } = fakeSession();
    // One photo at a time fits in flight, so the others are waiting their turn when storage stops answering.
    const files = Array.from({ length: 10 }, (_, i) => sized(`IMG_${i}.JPG`, 100 * MiB));
    fault = (key) => (key.startsWith(`Media/${sha('IMG_1.JPG')}/`) ? { error: new S3Error(503, 'S3 503') } : undefined);
    const outcome = await send(session, 'x_2026-11-17', files);
    expect(byName(outcome.failed)).toEqual(Array.from({ length: 9 }, (_, i) => ({ name: `IMG_${i + 1}.JPG`, reason: 'connection' })));
    expect(rows(store).map((r) => r.split(',')[6])).toEqual(['IMG_0.JPG']);
    expect(puts.every((k) => k.startsWith(`Media/${sha('IMG_0.JPG')}/`))).toBe(true);
  });

  it('waits for all of a photo’s files to settle before it calls the photo not uploaded', async () => {
    const { session } = fakeSession();
    const img2 = `Media/${sha('IMG_2.JPG')}`;
    fault = (key) => (key === `${img2}/IMG_2.JPG` ? { error: new S3Error(503, 'S3 503') } : key.startsWith(img2) ? { ms: 30 } : undefined);
    const outcome = await send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')]);
    expect(outcome.failed).toEqual([{ name: 'IMG_2.JPG', reason: 'connection' }]);
    expect(puts).toEqual(expect.arrayContaining([`${img2}/thumb.jpg`, `${img2}/view.jpg`]));
  });

  it('counts the copies of a photo still to send once its result is in, not before', async () => {
    const { session } = fakeSession();
    const same = (path: string) => ({ path, file: new File(['IMG_1.JPG'], 'IMG_1.JPG') });
    fault = (key) => (key.startsWith(`Media/${sha('IMG_1.JPG')}/`) ? { error: new S3Error(503, 'S3 503') } : undefined);
    const seen: Progress[] = [];
    const outcome = await sendCard({
      session,
      lab,
      details: Promise.resolve({ site, deploymentID: 'x_2026-11-17', comments: '' }),
      card: [same('CARD/IMG_1.JPG'), same('CARD/MISC/IMG_1.JPG')],
      reads: new Map(),
      mine: new Set(),
      onProgress: (p) => p.phase !== 'reading' && seen.push(p),
      signal: new AbortController().signal,
    });
    expect(seen[0]).toMatchObject({ done: 0, failed: 0, already: 0 });
    expect(seen.at(-1)).toMatchObject({ done: 2, failed: 2 });
    expect(byName(outcome.failed)).toEqual([
      { name: 'IMG_1.JPG', reason: 'connection' },
      { name: 'MISC/IMG_1.JPG', reason: 'connection' },
    ]);
    expect(outcome.copies).toEqual([]);
  });

  it('saves the rows of the photos stored before reporting a failure that ends the run, once the answers are in', async () => {
    const { store, session } = fakeSession();
    const gone = Object.assign(new Error('A requested file or directory could not be found'), { name: 'NotFoundError' });
    fault = (key) => (key.startsWith(`Media/${sha('IMG_2.JPG')}/`) ? { error: gone } : undefined);
    await expect(send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG'), at('DCIM/IMG_3.JPG')])).rejects.toThrow('DCIM/IMG_2.JPG');
    expect(rows(store).map((r) => r.split(',')[6]).sort()).toEqual(['IMG_1.JPG', 'IMG_3.JPG']);
    expect(store.has('datapackage.json')).toBe(true);
  });

  it('starts again by itself when storage stops answering while the browser is offline, keeping the rows of the photos stored', async () => {
    const { store, session } = fakeSession();
    vi.stubGlobal('navigator', { onLine: false });
    fault = (key) => (key.startsWith(`Media/${sha('IMG_2.JPG')}/`) ? { error: new TypeError('Failed to fetch') } : undefined);
    await expect(send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')])).rejects.toThrow('DCIM/IMG_2.JPG');
    expect(rows(store).map((r) => r.split(',')[6])).toEqual(['IMG_1.JPG']);
  });

  it('starts again when the internet went while the photo was going, though it is back by the time storage says the photo isn’t there', async () => {
    const { store, session } = fakeSession();
    vi.stubGlobal('navigator', { onLine: false });
    const { listKeys } = session.bucket;
    session.bucket.listKeys = async (prefix) => {
      if (prefix !== 'Media/') vi.stubGlobal('navigator', { onLine: true });
      return listKeys(prefix);
    };
    fault = (key) => (key.startsWith(`Media/${sha('IMG_2.JPG')}/`) ? { error: new TypeError('Failed to fetch') } : undefined);
    await expect(send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')])).rejects.toThrow('DCIM/IMG_2.JPG');
    expect(rows(store).map((r) => r.split(',')[6])).toEqual(['IMG_1.JPG']);
  });

  it('starts again when the internet went and the browser says it is back before requests get through', async () => {
    const { session } = fakeSession();
    fault = (key) => {
      if (!key.startsWith(`Media/${sha('IMG_2.JPG')}/`)) return;
      window.dispatchEvent(new Event('offline'));
      return { error: new TypeError('Failed to fetch') };
    };
    await expect(send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')])).rejects.toThrow('DCIM/IMG_2.JPG');
  });

  it('still ends the run when storage stops answering for a photo that started after an outage was over', async () => {
    const { session } = fakeSession();
    fault = (key) => {
      if (key.startsWith(`Media/${sha('IMG_1.JPG')}/`)) window.dispatchEvent(new Event('offline'));
      return key.startsWith(`Media/${sha('IMG_2.JPG')}/`) ? { error: new S3Error(503, 'S3 503') } : undefined;
    };
    // Too big to be in flight together.
    const outcome = await send(session, 'x_2026-11-17', [sized('IMG_1.JPG', 100 * MiB), sized('IMG_2.JPG', 100 * MiB)]);
    expect(outcome.failed).toEqual([{ name: 'IMG_2.JPG', reason: 'connection' }]);
  });

  it('counts a photo whose upload ran out of time as not answered', async () => {
    const { session } = fakeSession();
    fault = (key) => (key.startsWith(`Media/${sha('IMG_2.JPG')}/`) ? { error: new DOMException('The operation timed out.', 'TimeoutError') } : undefined);
    const outcome = await send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')]);
    expect(outcome.failed).toEqual([{ name: 'IMG_2.JPG', reason: 'connection' }]);
  });

  it('leaves no worker pool running when the upload endpoints can’t be opened', async () => {
    const { session } = fakeSession();
    shardsDown = new TypeError('Failed to fetch');
    await expect(send(session)).rejects.toThrow('Failed to fetch');
    expect(pools.open).toBe(0);
  });

  it('starts again from the top when storage stops answering before the answers are in, writing no rows', async () => {
    const { store, session } = fakeSession();
    fault = (key) => (key.startsWith(`Media/${sha('IMG_2.JPG')}/`) ? { error: new TypeError('Failed to fetch') } : undefined);
    const later = sendLater(session);
    await expect(later.run).rejects.toThrow('DCIM/IMG_2.JPG');
    expect([...store.keys()]).toEqual([]);
  });

  it('counts a photo stored despite a lost answer as uploaded, and on a second run sends only what is missing without calling this folder’s rows uploaded before', async () => {
    const { store, session } = fakeSession();
    const files = [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG'), at('DCIM/IMG_3.JPG')];
    const reads = new Map();
    const mine = new Set<string>();
    const run = () =>
      sendCard({
        session,
        lab,
        details: Promise.resolve({ site, deploymentID: 'x_2026-11-17', comments: '' }),
        card: files,
        reads,
        mine,
        onProgress: () => {},
        signal: new AbortController().signal,
      });
    const img2 = `Media/${sha('IMG_2.JPG')}`;
    const img3 = `Media/${sha('IMG_3.JPG')}`;
    // IMG_2's original was stored but its answer got lost; IMG_3's original never arrived.
    fault = (key) => (key === `${img2}/IMG_2.JPG` ? { error: new TypeError('Failed to fetch'), stored: true } : key === `${img3}/IMG_3.JPG` ? { error: new S3Error(502, 'S3 502') } : undefined);
    const first = await run();
    expect(first.failed).toEqual([{ name: 'IMG_3.JPG', reason: 'connection' }]);
    expect(rows(store).map((r) => r.split(',')[6]).sort()).toEqual(['IMG_1.JPG', 'IMG_2.JPG']);

    fault = () => undefined;
    puts.length = 0;
    const second = await run();
    expect(puts).toEqual([`${img3}/IMG_3.JPG`]);
    expect(second.failed).toEqual([]);
    expect(second.alreadySaved).toEqual([]);
    expect(second.cardHasPhotos).toBe(true);
    expect(rows(store)).toHaveLength(3);
  });

  it('counts a photo storage can’t vouch for as not uploaded, never as uploaded without its row, and the next run picks it up', async () => {
    const { store, session } = fakeSession();
    const img2 = `Media/${sha('IMG_2.JPG')}`;
    fault = (key) => (key === `${img2}/IMG_2.JPG` ? { error: new TypeError('Failed to fetch'), stored: true } : undefined);
    const { listKeys } = session.bucket;
    let checks = 0;
    session.bucket.listKeys = async (prefix) => {
      if (prefix !== `${img2}/`) return listKeys(prefix);
      checks++;
      throw new TypeError('Failed to fetch');
    };
    const files = [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')];
    const first = await send(session, 'x_2026-11-17', files);
    expect(checks).toBe(3);
    expect(first.failed).toEqual([{ name: 'IMG_2.JPG', reason: 'connection' }]);
    expect(rows(store).map((r) => r.split(',')[6])).toEqual(['IMG_1.JPG']);

    fault = () => undefined;
    puts.length = 0;
    const second = await send(session, 'x_2026-11-17', files);
    expect(puts).toEqual([]);
    expect(second.failed).toEqual([]);
    expect(rows(store).map((r) => r.split(',')[6]).sort()).toEqual(['IMG_1.JPG', 'IMG_2.JPG']);
  });

  it('looks in storage again when it couldn’t say at first', async () => {
    const { store, session } = fakeSession();
    const img2 = `Media/${sha('IMG_2.JPG')}`;
    fault = (key) => (key === `${img2}/IMG_2.JPG` ? { error: new TypeError('Failed to fetch'), stored: true } : undefined);
    const { listKeys } = session.bucket;
    let checks = 0;
    session.bucket.listKeys = async (prefix) => {
      if (prefix === `${img2}/` && ++checks === 1) throw new TypeError('Failed to fetch');
      return listKeys(prefix);
    };
    const outcome = await send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')]);
    expect(checks).toBe(2);
    expect(outcome.failed).toEqual([]);
    expect(rows(store)).toHaveLength(2);
  });

  it('keeps a checkpoint’s rows when its save fails, and saves them with the rest at the end', async () => {
    const { store, session } = fakeSession();
    const { putCached } = session.bucket;
    let refused = 0;
    session.bucket.putCached = async (key, text, value) => {
      if (key === 'media.csv' && !refused++) throw new S3Error(503, 'S3 503');
      await putCached(key, text, value);
    };
    const outcome = await send(session, 'x_2026-11-17', Array.from({ length: 60 }, (_, i) => sized(`IMG_${i}.JPG`, 1)));
    expect(refused).toBeGreaterThan(1);
    expect(outcome.failed).toEqual([]);
    expect(rows(store)).toHaveLength(60);
  });

  /** A card long enough for more checkpoints, and how many rows each save of media.csv had, refused ones included. */
  const longCard = Array.from({ length: 2 * CHECKPOINT_EVERY + 100 }, (_, i) => sized(`IMG_${i}.JPG`, 1));
  const watchMedia = (session: Session, onSave: (save: number) => unknown) => {
    const saves: number[] = [];
    const { putCached } = session.bucket;
    session.bucket.putCached = async (key, text, value) => {
      if (key === 'media.csv') await onSave(saves.push(text.trim().split('\n').length - 1));
      await putCached(key, text, value);
    };
    return saves;
  };

  it('goes on saving checkpoints after one fails', async () => {
    const { store, session } = fakeSession();
    const saves = watchMedia(session, (save) => {
      if (save === 2) throw new S3Error(408, 'S3 408');
    });
    await send(session, 'x_2026-11-17', longCard);
    expect(saves.slice(0, 2)).toEqual([0, FIRST_CHECKPOINT]);
    // The next one has the failed one's rows too, and comes while photos are still going.
    expect(saves[2]).toBeGreaterThanOrEqual(FIRST_CHECKPOINT + CHECKPOINT_EVERY);
    expect(saves[2]).toBeLessThan(longCard.length);
    expect(saves.at(-1)).toBe(longCard.length);
    expect(rows(store)).toHaveLength(longCard.length);
  });

  it('takes one checkpoint at a time, so a slow save holds up no other photo', async () => {
    const { store, session } = fakeSession();
    const saves = watchMedia(session, async (save) => {
      // The first checkpoint's save ends only once every photo is up, with the four files of each.
      if (save === 2) await vi.waitUntil(() => puts.length === 4 * longCard.length, { timeout: 4000 });
    });
    await send(session, 'x_2026-11-17', longCard);
    expect(saves).toEqual([0, FIRST_CHECKPOINT, longCard.length]);
    expect(rows(store)).toHaveLength(longCard.length);
  });
});

/** What each write of deployments.csv said the upload's count was, and how many photo files were stored by then. */
const watch = (session: Session, store: Map<string, string>) => {
  const writes: { puts: number; count?: number }[] = [];
  const { putCached } = session.bucket;
  session.bucket.putCached = async (key, text, value) => {
    await putCached(key, text, value);
    if (key === 'deployments.csv') writes.push({ puts: puts.length, count: countOf(store) });
  };
  return writes;
};

describe('the count in an upload’s row', () => {
  it('is written before the first photo goes: the photos the upload has, and those this run plans for it', async () => {
    const { store, session } = fakeSession();
    await send(session, 'x_2026-11-17', [at('DCIM/IMG_0.JPG')]);
    // IMG_3's files are stored but it has no row, as when a run stopped before saving it.
    for (const name of ['IMG_3.JPG', 'thumb.jpg', 'view.jpg', 'camera-data.exif']) stored.add(`Media/${sha('IMG_3.JPG')}/${name}`);
    locked.add('LOCKED.JPG');
    puts.length = 0;
    const writes = watch(session, store);
    const same = (path: string) => ({ path, file: new File(['IMG_1.JPG'], 'IMG_1.JPG') });
    const outcome = await send(session, 'x_2026-11-17', [
      at('DCIM/IMG_0.JPG'),
      same('DCIM/IMG_1.JPG'),
      same('DCIM/MISC/IMG_1.JPG'),
      at('DCIM/LOCKED.JPG'),
      sized('BIG.MP4', MAX_FILE_BYTES + 1),
      at('DCIM/IMG_2.JPG'),
      at('DCIM/IMG_3.JPG'),
    ]);
    // IMG_0 already, then IMG_1 once, IMG_2 and IMG_3: not the copy, nor the files that couldn't be read or are too big.
    expect(writes[0]).toEqual({ puts: 0, count: 4 });
    // Those can go on another try, but aren't counted, so the upload is finished.
    expect(byName(outcome.failed).map((f) => f.reason)).toEqual(['tooBig', 'unreadable']);
    expect(writes.at(-1)).toMatchObject({ count: undefined });
    expect(countOf(store)).toBeUndefined();
    expect(rows(store)).toHaveLength(4);
  });

  it('goes once every photo is stored, and the dates are the photos’ own', async () => {
    const { store, session } = fakeSession();
    const writes = watch(session, store);
    await send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')]);
    expect(writes.map((w) => w.count)).toEqual([2, undefined]);
    expect(deployments(store)[0]).toMatchObject({ deploymentStart: '2026-11-17T10:00:00-07:00', deploymentEnd: '2026-11-17T10:00:00-07:00', deploymentTags: '' });
  });

  it('goes when the only files left can’t be uploaded at all', async () => {
    const { store, session } = fakeSession();
    await send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/BAD.JPG'), sized('PACKED.MOV', 10)]);
    expect(countOf(store)).toBeUndefined();
    expect(rows(store)).toHaveLength(1);
  });

  it('stays when files could still go on another try, and uploading the folder again finishes it', async () => {
    const { store, session } = fakeSession();
    const files = [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG'), at('DCIM/IMG_3.JPG')];
    fault = (key) => (key.startsWith(`Media/${sha('IMG_3.JPG')}/`) ? { error: new S3Error(503, 'S3 503') } : undefined);
    const first = await send(session, 'x_2026-11-17', files);
    expect(first.failed).toEqual([{ name: 'IMG_3.JPG', reason: 'connection' }]);
    expect(countOf(store)).toBe(3);
    expect(rows(store)).toHaveLength(2);

    fault = () => undefined;
    await send(session, 'x_2026-11-17', files);
    expect(countOf(store)).toBeUndefined();
    expect(rows(store)).toHaveLength(3);
  });

  it('stays when the run is stopped, even before any photo’s row is saved', async () => {
    const { store, session } = fakeSession();
    const files = [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG'), at('DCIM/IMG_3.JPG')];
    const stop = new AbortController();
    const run = sendCard({
      session,
      lab,
      details: Promise.resolve({ site, deploymentID: 'x_2026-11-17', comments: '' }),
      card: files,
      reads: new Map(),
      mine: new Set(),
      onProgress: (p) => p.phase === 'sending' && p.done > 0 && stop.abort(),
      signal: stop.signal,
    });
    await expect(run).rejects.toThrow();
    expect(countOf(store)).toBe(3);
    expect(rows(store)).toEqual([]);

    await send(session, 'x_2026-11-17', files);
    expect(countOf(store)).toBeUndefined();
    expect(rows(store)).toHaveLength(3);
  });

  it('is written as soon as the details come in while the photos are going', async () => {
    const { store, session } = fakeSession();
    const writes = watch(session, store);
    fault = () => ({ ms: 20 });
    let answer!: () => void;
    let sending!: () => void;
    const started = new Promise<void>((r) => (sending = r));
    const run = sendCard({
      session,
      lab,
      details: new Promise((r) => (answer = () => r({ site, deploymentID: 'x_2026-11-17', comments: '' }))),
      card: [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')],
      reads: new Map(),
      mine: new Set(),
      onProgress: (p) => p.phase === 'sending' && sending(),
      signal: new AbortController().signal,
    });
    await started;
    answer();
    await run;
    expect(writes[0]).toEqual({ puts: 0, count: 2 });
    expect(countOf(store)).toBeUndefined();
  });

  it('finishes the package when the save before the photos failed partway and no photo could be uploaded', async () => {
    const { store, session } = fakeSession();
    const { putText } = session.bucket;
    let refused = 0;
    session.bucket.putText = async (key: string, text: string) => {
      if (key === 'datapackage.json' && !refused++) throw new S3Error(503, 'S3 503');
      await putText(key, text);
    };
    const outcome = await send(session, 'x_2026-11-17', card.filter((c) => c.file.name === 'BAD.JPG'));
    expect(outcome.failed).toEqual([{ name: 'BAD.JPG', reason: 'damaged' }]);
    expect(refused).toBe(2);
    expect(store.has('datapackage.json')).toBe(true);
    expect(deployments(store).map((d) => [d.deploymentID, d.deploymentTags])).toEqual([['x_2026-11-17', '']]);
  });

  it('saves no checkpoint after the save before the photos fails, and puts the row in with the last save', async () => {
    const { store, session } = fakeSession();
    const { putCached } = session.bucket;
    let refused = 0;
    const saves: number[] = [];
    session.bucket.putCached = async (key, text, value) => {
      if (key === 'deployments.csv' && !refused++) throw new S3Error(503, 'S3 503');
      if (key === 'media.csv') saves.push(text.trim().split('\n').length - 1);
      await putCached(key, text, value);
    };
    await send(session, 'x_2026-11-17', Array.from({ length: 60 }, (_, i) => sized(`IMG_${i}.JPG`, 1)));
    expect(saves).toEqual([60]);
    expect(countOf(store)).toBeUndefined();
  });

  it('keeps the count when a photo an earlier run counted can’t be read this time, until a run uploads it', async () => {
    const { store, session } = fakeSession();
    const files = [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG'), at('DCIM/IMG_3.JPG')];
    fault = (key) => (key.startsWith(`Media/${sha('IMG_3.JPG')}/`) ? { error: new S3Error(503, 'S3 503') } : undefined);
    await send(session, 'x_2026-11-17', files);
    expect(countOf(store)).toBe(3);

    fault = () => undefined;
    locked.add('IMG_3.JPG');
    const second = await send(session, 'x_2026-11-17', files);
    expect(second.failed).toEqual([{ name: 'IMG_3.JPG', reason: 'unreadable' }]);
    expect(countOf(store)).toBe(3);

    locked.clear();
    await send(session, 'x_2026-11-17', files);
    expect(countOf(store)).toBeUndefined();
    expect(rows(store)).toHaveLength(3);
  });

  it('adds to the count when a second folder goes to the same upload', async () => {
    const { store, session } = fakeSession();
    await send(session, 'x_2026-11-17', [at('DCIM/IMG_1.JPG'), at('DCIM/IMG_2.JPG')]);
    const writes = watch(session, store);
    fault = (key) => (key.startsWith(`Media/${sha('IMG_4.JPG')}/`) ? { error: new S3Error(503, 'S3 503') } : undefined);
    await send(session, 'x_2026-11-17', [at('CARD2/IMG_3.JPG'), at('CARD2/IMG_4.JPG')]);
    expect(writes[0].count).toBe(4);
    expect(countOf(store)).toBe(4);
  });

  it('takes no checkpoint while the save before the photos is going, nor after it fails', async () => {
    const { store, session } = fakeSession();
    const { putCached } = session.bucket;
    let refused = 0;
    const saves: number[] = [];
    session.bucket.putCached = async (key, text, value) => {
      if (key === 'deployments.csv' && !refused++) {
        await new Promise((r) => setTimeout(r, 200));
        throw new S3Error(503, 'S3 503');
      }
      if (key === 'media.csv') saves.push(text.trim().split('\n').length - 1);
      await putCached(key, text, value);
    };
    let answer!: () => void;
    await sendCard({
      session,
      lab,
      details: new Promise((r) => (answer = () => r({ site, deploymentID: 'x_2026-11-17', comments: '' }))),
      card: Array.from({ length: 30 }, (_, i) => sized(`IMG_${i}.JPG`, 1)),
      reads: new Map(),
      mine: new Set(),
      onProgress: (p) => p.phase === 'sending' && answer(),
      signal: new AbortController().signal,
    });
    expect(saves).toEqual([30]);
    expect(countOf(store)).toBeUndefined();
  });
});

describe('a row a run made that nothing came of', () => {
  const bad = card.filter((c) => c.file.name === 'BAD.JPG');
  const ids = (store: Map<string, string>) => deployments(store).map((d) => [d.deploymentID, d.deploymentTags]);
  /** A bucket that already has an upload, so a package without the new row still describes one. */
  const withUpload = async () => {
    const s = fakeSession();
    await send(s.session, 'y_2026-11-16', [at('DCIM/IMG_9.JPG')]);
    return s;
  };

  it('goes, unless a tag or a tags file has it', async () => {
    const { store, session } = await withUpload();
    await send(session, 'x_2026-11-17', bad);
    expect(ids(store)).toEqual([['y_2026-11-16', '']]);

    store.set('tags/x_2026-11-18/Ben.json', '{}');
    await send(session, 'x_2026-11-18', bad);
    expect(ids(store)).toContainEqual(['x_2026-11-18', '']);

    // As a package from before could have: a tag in an upload without a row.
    const tag = { observationID: 'o', deploymentID: 'x_2026-11-19', mediaID: sha('IMG_9.JPG'), observationLevel: 'media', observationType: 'blank' } as Observation;
    store.set('observations.csv', serializeTable('observations', [tag]));
    await send(session, 'x_2026-11-19', bad);
    expect(ids(store)).toContainEqual(['x_2026-11-19', '']);
  });

  it('never means one the upload had before the run, nor dates narrower than it had', async () => {
    const { store, session } = await withUpload();
    const found = { ...deployments(store)[0], deploymentID: 'x_2026-11-17', deploymentStart: '2026-11-16T01:00:00-07:00', deploymentEnd: '2026-11-18T23:00:00-07:00' };
    store.set('deployments.csv', serializeTable('deployments', [...deployments(store), found]));
    const writes = watch(session, store);
    await send(session, 'x_2026-11-17', bad);
    expect(writes[0].count).toBe(1);
    expect(deployments(store).find((d) => d.deploymentID === found.deploymentID)).toMatchObject({
      deploymentStart: found.deploymentStart,
      deploymentEnd: found.deploymentEnd,
      deploymentTags: '',
    });
  });

  it('is the only kind of row tags/ is listed for, and stays, finished, when the listing fails', async () => {
    const { store, session } = await withUpload();
    const listed: string[] = [];
    const { listKeys } = session.bucket;
    session.bucket.listKeys = async (prefix: string) => {
      if (prefix.startsWith('tags/')) {
        listed.push(prefix);
        throw new S3Error(503, 'S3 503');
      }
      return listKeys(prefix);
    };
    await send(session, 'y_2026-11-16', [at('DCIM/IMG_9.JPG'), ...bad]);
    fault = (key) => (key.startsWith(`Media/${sha('IMG_5.JPG')}/`) ? { error: new S3Error(503, 'S3 503') } : undefined);
    await send(session, 'x_2026-11-20', [at('DCIM/IMG_5.JPG')]);
    expect(countOf(store, 'x_2026-11-20')).toBe(1);
    expect(listed).toEqual([]);

    await send(session, 'x_2026-11-17', bad);
    expect(listed).toEqual(['tags/x_2026-11-17/']);
    expect(ids(store)).toContainEqual(['x_2026-11-17', '']);
  });
});
