// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { serializeTable, signIn, type Deployment, type Media, type Session } from '@sparcd/bucket';
import { fakeS3 } from '../../../packages/bucket/test/fakeS3';
import { readQueue } from '../src/data/lab';
import { useUploads } from '../src/data/useUploads';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('a Tagger who uploaded before has none of their own uploads to tag, since the gate takes no tags on them', async () => {
  const s3 = fakeS3();
  vi.stubGlobal('fetch', (input: RequestInfo, init?: RequestInit) => s3.fetch(new Request(input, init)));
  const put = (key: string, text: string) => s3.objects.set(key, { body: new Uint8Array(Buffer.from(text)), contentType: '' });
  const own = 'site-a_2026-11-17';
  const mediaID = 'a'.repeat(64);
  put('sparcd-next-settings/lab.json', JSON.stringify({ title: 'Example Lab', timeZone: 'America/Phoenix', shareLicenses: [] }));
  put('sparcd-next-ana/deployments.csv', serializeTable('deployments', [{ deploymentID: own, locationID: 'site-a', latitude: '10', longitude: '20', deploymentStart: '2026-11-02T06:00:00-07:00', deploymentEnd: '2026-11-17T07:00:00-07:00' } as Deployment]));
  put('sparcd-next-ana/media.csv', serializeTable('media', [{ mediaID, deploymentID: own, timestamp: '2026-11-02T06:00:00-07:00', filePath: `Media/${mediaID}/IMG.JPG`, filePublic: 'true', fileMediatype: 'image/jpeg' } as Media]));
  const signed = await signIn({ gate: true, endpoint: 'https://server.example.org', region: 'us-east-1' }, 'ana', 'pw');
  const volunteer = { ...signed, gate: async () => Response.json({ tagging: true, people: [] }) } as Session;
  const tagger = { ...volunteer, canUpload: false, tagger: true, granted: true };
  const queued = async (session: Session, list: 'mine' | 'everyone') => {
    const queue = await readQueue(session, { list, by: '', site: '', range: '' });
    return queue === 'failed' ? queue : queue.map((c) => c.deployment.deploymentID);
  };
  const listed = async (session: Session) => {
    const { result } = renderHook(() => useUploads(session));
    await waitFor(() => expect(result.current.own).not.toBeNull());
    return result.current.own!.cards.map((c) => c.deployment.deploymentID);
  };
  expect([await queued(volunteer, 'everyone'), await listed(volunteer)]).toEqual([[own], [own]]);
  expect([await queued(tagger, 'everyone'), await queued(tagger, 'mine'), await listed(tagger)]).toEqual([[], [], []]);
});
