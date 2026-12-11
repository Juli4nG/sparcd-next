import { describe, expect, it } from 'vitest';
import { sharedLine, shortLine } from '../src/cardLine';
import type { CardSummary } from '../src/data/card';
import { hashOf, queueOf, routeOf, routeTo, withPicked, type Filters, type Route } from '../src/queue';

const card = (id: string, end: string, site: { id: string; name?: string; groups?: string }, photos: number, untagged: number): CardSummary => ({
  deployment: {
    deploymentID: id, locationID: site.id, locationName: site.name, latitude: '1', longitude: '2',
    deploymentStart: '2026-11-01T06:00:00-07:00', deploymentEnd: end, deploymentGroups: site.groups ?? '',
  },
  photos, videos: 0, tagged: photos - untagged, untagged, untaggedVideos: 0,
});

const OWL = { id: 'owl-canyon', name: 'Owl Canyon', groups: 'area:North Slope | habitat:riparian' };
const CHOLLA = { id: 'cholla-flat', name: 'Cholla Flat' };
const JUNIPER = { id: 'juniper-draw', name: 'Juniper Draw', groups: 'area:East Range' };
const ALL: Filters = { list: '', by: '', site: '', range: '' };
const f = (more: Partial<Filters>): Filters => ({ ...ALL, ...more });
/** A share link's signed URL, as the owner's Tagger puts it in the fragment. */
const SIGNED =
  'https://server.example.org/sparcd-next-ana/shared/aaaaaaaaaaaaaaaaaaaaaaaaaa/datapackage.json?X-Amz-Credential=ana%2F20261119%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=0a+b';

// Newest first, as readCards gives them.
const cards = [
  card('juniper-draw_2026-11-20', '2026-11-20T07:00:00-07:00', JUNIPER, 5, 5),
  card('owl-canyon_2026-11-18', '2026-11-18T07:00:00-07:00', OWL, 6, 0),
  card('cholla-flat_2026-11-18', '2026-11-18T07:00:00-07:00', CHOLLA, 4, 1),
  card('owl-canyon_2026-11-12', '2026-11-12T06:00:00-07:00', OWL, 3, 3),
  card('juniper-draw_2026-11-02', '2026-11-02T07:00:00-07:00', JUNIPER, 0, 0),
  card('aa-cholla_2026-11-18', '2026-11-18T07:00:00-07:00', CHOLLA, 2, 2),
];
const ids = (list: CardSummary[]) => list.map((c) => c.deployment.deploymentID);

describe('queueOf', () => {
  it("takes every upload with untagged photos, in Home's order", () => {
    expect(ids(queueOf(cards, ALL, 'liz'))).toEqual(['juniper-draw_2026-11-20', 'cholla-flat_2026-11-18', 'owl-canyon_2026-11-12', 'aa-cholla_2026-11-18']);
  });

  it('keeps to the Site filter, by name, or by ID when a site has no name', () => {
    expect(ids(queueOf(cards, f({ site: 'Owl Canyon' }), 'liz'))).toEqual(['owl-canyon_2026-11-12']);
    expect(ids(queueOf(cards, f({ site: 'Cholla Flat' }), 'liz'))).toEqual(['cholla-flat_2026-11-18', 'aa-cholla_2026-11-18']);
    const unnamed = card('wash_2026-11-05', '2026-11-05T07:00:00-07:00', { id: 'wash' }, 2, 2);
    expect(ids(queueOf([...cards, unnamed], f({ site: 'wash' }), 'liz'))).toEqual(['wash_2026-11-05']);
  });

  it('keeps to the Range filter, and to both together', () => {
    expect(ids(queueOf(cards, f({ range: 'East Range' }), 'liz'))).toEqual(['juniper-draw_2026-11-20']);
    expect(ids(queueOf(cards, f({ site: 'Cholla Flat', range: 'East Range' }), 'liz'))).toEqual([]);
  });

  it("keeps to the list, and in Everyone's to who uploaded", () => {
    const ana = { code: 'ana', name: 'Ana', bucket: null as never };
    const theirs = { ...card('saddle-spring_2026-11-19', '2026-11-19T07:00:00-07:00', JUNIPER, 4, 2), by: ana };
    const both = [...cards, theirs];
    expect(ids(queueOf(both, f({ list: 'mine' }), 'liz'))).not.toContain('saddle-spring_2026-11-19');
    expect(ids(queueOf(both, f({ list: 'everyone' }), 'liz'))).toContain('saddle-spring_2026-11-19');
    expect(ids(queueOf(both, f({ list: 'everyone', by: 'ana' }), 'liz'))).toEqual(['saddle-spring_2026-11-19']);
    expect(ids(queueOf(both, f({ list: 'everyone', by: 'liz' }), 'liz'))).toEqual(ids(queueOf(cards, ALL, 'liz')));
    // Uploaded by applies to Everyone's only.
    expect(ids(queueOf(both, f({ list: 'mine', by: 'ana' }), 'liz'))).toEqual(ids(queueOf(cards, ALL, 'liz')));
  });

  it("leaves out a paused person's uploads, which take no tags", () => {
    const ana = { code: 'ana', name: 'Ana', bucket: null as never };
    const theirs = { ...card('saddle-spring_2026-11-19', '2026-11-19T07:00:00-07:00', JUNIPER, 4, 2), by: ana, paused: true };
    expect(ids(queueOf([...cards, theirs], f({ list: 'everyone' }), 'liz'))).toEqual(ids(queueOf(cards, ALL, 'liz')));
  });
});

describe('withPicked', () => {
  it('adds a pick the choices no longer have, in order, so it can be seen and cleared', () => {
    expect(withPicked(['Cholla Flat', 'Owl Canyon'], 'Juniper Draw')).toEqual(['Cholla Flat', 'Juniper Draw', 'Owl Canyon']);
    expect(withPicked(['Owl Canyon'], 'Owl Canyon')).toEqual(['Owl Canyon']);
    expect(withPicked([], 'Juniper Draw')).toEqual(['Juniper Draw']);
    expect(withPicked(['Owl Canyon'], '')).toEqual(['Owl Canyon']);
  });
});

describe('routes', () => {
  const routes: [string, Route][] = [
    ['#', { view: 'home', filters: ALL }],
    ['#tag', { view: 'queue', filters: ALL }],
    ['#card=owl-canyon_2026-11-18', { view: 'card', card: 'owl-canyon_2026-11-18', filters: ALL }],
    ['#lab=ana/owl-canyon_2026-11-18&site=Owl%20Canyon', { view: 'lab', owner: 'ana', card: 'owl-canyon_2026-11-18', filters: f({ site: 'Owl Canyon' }) }],
    ['#site=Owl%20Canyon&range=North%20Slope', { view: 'home', filters: f({ site: 'Owl Canyon', range: 'North Slope' }) }],
    ['#tag&range=North%20Slope', { view: 'queue', filters: f({ range: 'North Slope' }) }],
    ['#tag&list=everyone&by=ana&site=Owl%20Canyon', { view: 'queue', filters: f({ list: 'everyone', by: 'ana', site: 'Owl Canyon' }) }],
    ['#list=mine', { view: 'home', filters: f({ list: 'mine' }) }],
    ['#card=a%2Bb%26c&site=Rock%20%26%20Roll%2B', { view: 'card', card: 'a+b&c', filters: f({ site: 'Rock & Roll+' }) }],
    [
      `#share=${encodeURIComponent(SIGNED)}`,
      { view: 'share', url: SIGNED, filters: ALL },
    ],
  ];
  it.each(routes)('%s', (hash, route) => {
    expect(routeOf(hash)).toEqual(route);
    expect(hashOf(route)).toBe(hash);
  });

  it('opens a lab member\'s upload apart from an own one with the same ID', () => {
    const by = { code: 'ana', name: 'Ana', bucket: null as never };
    expect(hashOf(routeTo(cards[0], ALL))).toBe('#card=juniper-draw_2026-11-20');
    expect(hashOf(routeTo({ ...cards[0], by }, ALL))).toBe('#lab=ana/juniper-draw_2026-11-20');
  });

  it('reads no hash as Home', () => {
    expect(routeOf('')).toEqual({ view: 'home', filters: ALL });
  });

  it('reads a list it does not know as no list', () => {
    expect(routeOf('#list=theirs')).toEqual({ view: 'home', filters: ALL });
  });
});

it('shortLine names the site, or its ID, and the day', () => {
  const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date('2026-11-18T00:00:00Z'));
  const d = cards[1].deployment;
  expect(shortLine(d)).toBe(`Owl Canyon, ${day}`);
  expect(shortLine({ ...d, locationName: '' })).toBe(`owl-canyon, ${day}`);
});

it('sharedLine names who shared the upload, its area and its days, and no site', () => {
  const d = { ...cards[0].deployment, deploymentStart: '2026-04-01T06:00:00-07:00', deploymentEnd: '2026-04-03T18:00:00-07:00' };
  const days = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).formatRange(
    new Date('2026-04-01T00:00:00Z'),
    new Date('2026-04-03T00:00:00Z'),
  );
  expect(sharedLine(d, 'Ana')).toBe(`Ana's photos – East Range – ${days}`);
  expect(sharedLine({ ...d, deploymentGroups: '' }, 'Ana')).toBe(`Ana's photos – ${days}`);
});
