import { describe, expect, it } from 'vitest';
import { sharedLine, shortLine } from '../src/cardLine';
import type { CardSummary } from '../src/data/card';
import { hashOf, queueOf, routeOf, routeTo, type Route } from '../src/queue';

const card = (id: string, end: string, site: { id: string; name?: string; groups?: string }, photos: number, untagged: number): CardSummary => ({
  deployment: {
    deploymentID: id, locationID: site.id, locationName: site.name, latitude: '1', longitude: '2',
    deploymentStart: '2026-11-01T06:00:00-07:00', deploymentEnd: end, deploymentGroups: site.groups ?? '',
  },
  photos, videos: 0, tagged: photos - untagged, untagged,
});

const OWL = { id: 'owl-canyon', name: 'Owl Canyon', groups: 'area:North Slope | habitat:riparian' };
const CHOLLA = { id: 'cholla-flat', name: 'Cholla Flat' };
const JUNIPER = { id: 'juniper-draw', name: 'Juniper Draw', groups: 'area:East Range' };
const ALL = { site: '', range: '' };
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
  it("takes every upload with photos left to tag, in Home's order", () => {
    expect(ids(queueOf(cards, ALL))).toEqual(['juniper-draw_2026-11-20', 'cholla-flat_2026-11-18', 'owl-canyon_2026-11-12', 'aa-cholla_2026-11-18']);
  });

  it('keeps to the Site filter, by name, or by ID when a site has no name', () => {
    expect(ids(queueOf(cards, { site: 'Owl Canyon', range: '' }))).toEqual(['owl-canyon_2026-11-12']);
    expect(ids(queueOf(cards, { site: 'Cholla Flat', range: '' }))).toEqual(['cholla-flat_2026-11-18', 'aa-cholla_2026-11-18']);
    const unnamed = card('wash_2026-11-05', '2026-11-05T07:00:00-07:00', { id: 'wash' }, 2, 2);
    expect(ids(queueOf([...cards, unnamed], { site: 'wash', range: '' }))).toEqual(['wash_2026-11-05']);
  });

  it('keeps to the Range filter, and to both together', () => {
    expect(ids(queueOf(cards, { site: '', range: 'East Range' }))).toEqual(['juniper-draw_2026-11-20']);
    expect(ids(queueOf(cards, { site: 'Cholla Flat', range: 'East Range' }))).toEqual([]);
  });
});

describe('routes', () => {
  const routes: [string, Route][] = [
    ['#', { view: 'home', filters: ALL }],
    ['#tag', { view: 'queue', filters: ALL }],
    ['#card=owl-canyon_2026-11-18', { view: 'card', card: 'owl-canyon_2026-11-18', filters: ALL }],
    ['#lab=ana/owl-canyon_2026-11-18&site=Owl%20Canyon', { view: 'lab', owner: 'ana', card: 'owl-canyon_2026-11-18', filters: { site: 'Owl Canyon', range: '' } }],
    ['#site=Owl%20Canyon&range=North%20Slope', { view: 'home', filters: { site: 'Owl Canyon', range: 'North Slope' } }],
    ['#tag&range=North%20Slope', { view: 'queue', filters: { site: '', range: 'North Slope' } }],
    ['#card=a%2Bb%26c&site=Rock%20%26%20Roll%2B', { view: 'card', card: 'a+b&c', filters: { site: 'Rock & Roll+', range: '' } }],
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
