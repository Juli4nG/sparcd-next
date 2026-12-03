import { beforeEach, describe, expect, it, vi } from 'vitest';
import { S3Error, type Session } from '@sparcd/bucket';
import { openLab } from '../../src/data';
import { REREAD_MS, checkForUploads, rereadWhenShown } from '../../src/lib/opening';
import { useStore } from '../../src/store';
import { filtered } from '../../src/lib/useView';
import { deployment, media, person } from '../support/fixtures';

const tab = vi.hoisted(() => Object.assign(new EventTarget(), { visibilityState: 'visible' }));
vi.hoisted(() => {
  Object.assign(globalThis, {
    document: tab,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  });
});
vi.mock('../../src/data', async (original) => ({ ...(await original<typeof import('../../src/data')>()), openLab: vi.fn() }));

const ana = person('Ana', 'ana').upload('u1', { deployments: [deployment('AA01', 'Ridge', 31.8, -110.6)], media: [media('u1', 'a.jpg', 'AA01')] }).build();
const read = { settings: { lab: { title: 'Example Wildlife Lab', timeZone: 'America/Phoenix', shareLicenses: [] }, species: [] }, people: [ana], failed: [] };
const open = vi.mocked(openLab);

beforeEach(() => {
  open.mockReset().mockResolvedValue(read);
  useStore.getState().setSession({ code: 'ana', name: 'Ana' } as Session);
});

describe('reading the lab', () => {
  it('keeps what is shown when the network fails, and drops it when the login is refused', async () => {
    await checkForUploads();
    open.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await checkForUploads();
    expect(useStore.getState()).toMatchObject({ checkError: 'Check your internet connection and try again.', loaded: [ana] });
    open.mockRejectedValueOnce(new S3Error(403, '/-/lab 403'));
    await checkForUploads();
    expect(useStore.getState()).toMatchObject({ model: null, loaded: [] });
  });

  it('reads again when the tab is shown after a minute, and not before', async () => {
    await checkForUploads();
    const stop = rereadWhenShown();
    tab.dispatchEvent(new Event('visibilitychange'));
    expect(open).toHaveBeenCalledTimes(1);
    useStore.setState({ checkedAt: Date.now() - REREAD_MS });
    tab.dispatchEvent(new Event('visibilitychange'));
    expect(open).toHaveBeenCalledTimes(2);
    stop();
  });

  it('lets a read that ends after a sign-out land nowhere', async () => {
    let end!: (r: typeof read) => void;
    open.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
    const reading = checkForUploads();
    useStore.getState().setSession(null);
    end(read);
    await reading;
    expect(useStore.getState()).toMatchObject({ model: null, loaded: [] });
  });

  it('leaves no filtered view behind at sign-out', async () => {
    await checkForUploads();
    const { model, filters } = useStore.getState();
    const before = filtered(model!, filters);
    useStore.getState().setSession(null);
    expect(filtered(model!, filters)).not.toBe(before);
  });
});
