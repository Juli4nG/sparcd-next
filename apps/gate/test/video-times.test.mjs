// Correcting the times of videos whose camera writes UTC: what changes, what
// doesn't, what stops it, and putting it back.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { makeVideoTimes, rightTime } from '../video-times.mjs';

const [NORTH, SOUTH] = ['north-wash_2026-11-20', 'south-wash_2026-11-20'];
const at = (time) => `2026-11-${time}-07:00`;
const FILES = {
  'deployments.csv': `deploymentID,deploymentStart,deploymentEnd,deploymentTags
${NORTH},${at('17T06:00:00')},${at('17T14:00:00')},
${SOUTH},${at('18T19:00:00')},${at('18T20:00:00')},
`,
  'media.csv': `mediaID,deploymentID,timestamp,fileName,fileMediatype,mediaComments
p1,${NORTH},${at('17T06:00:00')},TRAILCAM_261117060000_0001.JPG,image/jpeg,
p2,${NORTH},${at('17T07:30:00')},TRAILCAM_261117073000_0003.JPG,image/jpeg,"seen, twice"
v1,${NORTH},${at('17T13:00:00')},TRAILCAM_261117060000_0002.MP4,video/mp4,
v2,${NORTH},${at('17T14:00:00')},TRAILCAM_261117070000_0004.MP4,video/mp4,
v3,${SOUTH},${at('18T19:00:00')},VID_0001.MP4,video/mp4,
v4,${SOUTH},${at('18T20:00:00')},TRAILCAM_261118100000_0001.MP4,video/mp4,Time estimated from nearby photos.
`,
  'observations.csv': `observationID,deploymentID,mediaID,eventStart,eventEnd,scientificName
o1,${NORTH},p1,${at('17T06:00:00')},${at('17T06:00:00')},Lynx rufus
o2,${NORTH},p2,${at('17T07:30:00')},${at('17T07:30:00')},Lynx rufus
o3,${NORTH},v2,${at('17T14:00:00')},${at('17T14:00:00')},Puma concolor
`,
  'datapackage.json': `${JSON.stringify({ name: 'ana', created: '2026-11-20T00:00:00Z', temporal: { start: '2026-11-17', end: '2026-11-18' } }, null, 2)}\n`,
};
const RIGHT = {
  'deployments.csv': FILES['deployments.csv'].replace(at('17T14:00:00'), at('17T07:30:00')),
  'media.csv': `mediaID,deploymentID,timestamp,fileName,fileMediatype,mediaComments
p1,${NORTH},${at('17T06:00:00')},TRAILCAM_261117060000_0001.JPG,image/jpeg,
v1,${NORTH},${at('17T06:00:00')},TRAILCAM_261117060000_0002.MP4,video/mp4,
v2,${NORTH},${at('17T07:00:00')},TRAILCAM_261117070000_0004.MP4,video/mp4,
p2,${NORTH},${at('17T07:30:00')},TRAILCAM_261117073000_0003.JPG,image/jpeg,"seen, twice"
${FILES['media.csv'].split('\n').slice(5).join('\n')}`,
  'observations.csv': `observationID,deploymentID,mediaID,eventStart,eventEnd,scientificName
o1,${NORTH},p1,${at('17T06:00:00')},${at('17T06:00:00')},Lynx rufus
o3,${NORTH},v2,${at('17T07:00:00')},${at('17T07:00:00')},Puma concolor
o2,${NORTH},p2,${at('17T07:30:00')},${at('17T07:30:00')},Lynx rufus
`,
};
const CSVS = Object.keys(RIGHT);

/** An in-memory store (`bucket/key` → text). `onWait` runs in the minute after a save. */
function setup(files = {}) {
  const store = new Map();
  let version = 0;
  const write = (path, text) => store.set(path, { text, etag: `"${(version += 1)}"` });
  for (const [name, text] of Object.entries({ ...FILES, ...files })) write(`sparcd-next-ana/${name}`, text);
  const lab = { onWait: () => {}, refuse: null, write, said: [], store, clock: Date.parse('2026-11-21T12:00:00Z') };
  lab.text = (name) => store.get(`sparcd-next-ana/${name}`).text;
  lab.csvs = () => Object.fromEntries(CSVS.map((name) => [name, lab.text(name)]));
  const upstream = {
    url: (bucket, key) => `${bucket}/${key}`,
    async send(path) {
      const got = store.get(path);
      return got ? new Response(got.text, { headers: { etag: got.etag, 'content-type': 'text/csv; charset=utf-8' } }) : new Response('', { status: 404 });
    },
    listAll: async (bucket, prefix) => [...store.keys()].filter((path) => path.startsWith(`${bucket}/${prefix}`)).map((path) => ({ key: path.slice(bucket.length + 1) })),
    async getJson(bucket, key) {
      const got = store.get(`${bucket}/${key}`);
      return got ? { status: 200, etag: got.etag, value: JSON.parse(got.text) } : { status: 404 };
    },
    async put(bucket, key, text, { ifMatch, ifNoneMatch }) {
      const path = `${bucket}/${key}`;
      if (key === lab.refuse || (ifNoneMatch && store.has(path)) || (ifMatch && store.get(path)?.etag !== ifMatch)) return false;
      write(path, text);
      return store.get(path).etag;
    },
  };
  const times = makeVideoTimes({
    upstream, registry: { list: async () => [{ code: 'ana' }, { code: 'ben' }] }, guarded: (bucket) => bucket,
    now: () => lab.clock, wait: async () => lab.onWait(),
  });
  const say = (line) => lab.said.push(line);
  return Object.assign(lab, {
    plan: async () => { lab.said = []; await times.plan(say); return lab.said; },
    apply: (count = 2) => times.apply('ana', count, say),
    list: async () => { lab.said = []; await times.list(say); return lab.said; },
    undo: () => times.undo('ana', '2026-11-21T12-00-00Z', say),
  });
}

test("a video's name decides only when its time is whole quarter hours away", () => {
  const time = (name, stored) => rightTime(name, stored);
  assert.equal(time('TRAILCAM_261117063005_0012.MP4', '2026-11-17T13:30:06-07:00'), '2026-11-17T06:30:05-07:00');
  for (const stored of ['2026-11-17T06:30:05-07:00', '2026-11-17T06:30:07-07:00', '2026-11-17T13:34:05-07:00', '2026-11-18T06:30:05-07:00']) {
    assert.equal(time('TRAILCAM_261117063005_0012.MP4', stored), null);
  }
  for (const name of ['VID_0012.MP4', 'TRAILCAM_261317063005_0012.MP4']) assert.equal(time(name, '2026-11-17T13:30:05-07:00'), null);
});

describe('a correction', () => {
  test("changes the videos, their tags and their upload's dates, and nothing else", async () => {
    const lab = setup();
    assert.deepEqual(await lab.plan(), ['ana\t2 videos\t7 hours late']);
    assert.deepEqual(lab.csvs(), Object.fromEntries(CSVS.map((name) => [name, FILES[name]])));
    await lab.apply();
    assert.deepEqual(lab.csvs(), RIGHT);
    assert.deepEqual(JSON.parse(lab.text('datapackage.json')), { name: 'ana', created: '2026-11-21T12:00:00Z', temporal: { start: '2026-11-17', end: '2026-11-18' } });
    assert.deepEqual(await lab.plan(), []);
    assert.deepEqual(await lab.list(), ['ana\t2026-11-21T12-00-00Z\t2 videos']);
  });

  test('is put back from its record, a tag made since included', async () => {
    const lab = setup();
    await lab.apply();
    const tag = (time) => `o4,${NORTH},v1,${at(time)},${at(time)},Puma concolor\n`;
    lab.write('sparcd-next-ana/observations.csv', RIGHT['observations.csv'].replace('o3,', `${tag('17T06:00:00')}o3,`));
    await lab.undo();
    assert.deepEqual(lab.csvs(), {
      ...Object.fromEntries(CSVS.map((name) => [name, FILES[name]])),
      'observations.csv': FILES['observations.csv'].replace('o3,', `${tag('17T13:00:00')}o3,`),
    });
    assert.deepEqual(await lab.list(), ['ana\t2026-11-21T12-00-00Z\t2 videos\tundone 2026-11-21T12:00:00.000Z']);
    await assert.rejects(lab.undo(), /none of its videos/);
  });

  test('needs the number of videos the plan gave', async () => {
    const lab = setup();
    await assert.rejects(lab.apply(3), /has 2 videos to correct, not 3/);
    assert.deepEqual([lab.csvs()['media.csv'], await lab.list()], [FILES['media.csv'], []]);
  });

  test('stopped half way, or undone by a save on its way, is finished by another run', async () => {
    const lab = setup();
    lab.refuse = 'media.csv';
    await assert.rejects(lab.apply(), /saved media.csv just now/);
    lab.refuse = null;
    lab.clock += 1000;
    lab.onWait = () => lab.write('sparcd-next-ana/media.csv', FILES['media.csv']);
    await assert.rejects(lab.apply(), /put 2 of the old times back/);
    lab.onWait = () => {};
    lab.clock += 1000;
    await lab.apply();
    assert.deepEqual(lab.csvs(), RIGHT);
  });

  test('changes nothing where something is not as expected', async () => {
    for (const [files, why] of [
      [{ 'observations.csv': FILES['observations.csv'].replaceAll(at('17T14:00:00'), at('17T14:01:00')) }, /a time of its own/],
      [{ 'deployments.csv': FILES['deployments.csv'].replace(`${at('17T14:00:00')},`, `${at('17T14:00:00')},uploading:9`) }, /still uploading/],
      [{ 'media.csv': FILES['media.csv'].replaceAll('\n', '\r\n') }, /isn't written the way/],
    ]) {
      const lab = setup(files);
      const before = lab.csvs();
      await assert.rejects(lab.apply(), why);
      assert.deepEqual([lab.csvs(), await lab.list()], [before, []]);
    }
  });
});
