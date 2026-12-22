import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Session } from '@sparcd/bucket';
import { Page } from '../src/App';
import type { Filters, Route } from '../src/queue';

const filters: Filters = { list: '', by: '', site: '', range: '' };
const UPLOAD = 'north-wash_2026-11-01';
// Home, the queue, one's own upload, another's, and a shared one.
const ROUTES: Route[] = [
  { view: 'home', filters },
  { view: 'queue', filters },
  { view: 'card', card: UPLOAD, filters },
  { view: 'lab', owner: 'ana', card: UPLOAD, filters },
  { view: 'share', url: 'https://server.example.org/sparcd-next-ana/shared/x/datapackage.json', filters },
];

const page = (canUpload: boolean, route: Route, more: Partial<Session> = {}) =>
  renderToStaticMarkup(
    <Page session={{ code: 'pat', canUpload, tagger: false, granted: false, ...more } as Session} route={route} place="" back="#" leave={(go) => go()} onFilters={() => {}} />,
  );

it('a login that only views data gets no tagging on any route, its own uploads included', () => {
  for (const route of ROUTES) {
    const html = page(false, route);
    expect(html, route.view).toContain('This login is for viewing the lab&#x27;s data, not tagging.');
    expect(html, route.view).toContain('href="/explore/"');
  }
});

it('a login that uploads opens the tagging routes', () => {
  for (const route of ROUTES.filter((r) => r.view !== 'home')) {
    const html = page(true, route);
    expect(html, route.view).not.toContain('view-only');
    expect(html, route.view).toContain('Loading the photos');
  }
});

it('a Tagger given sites opens the tagging routes, but not a shared link or its own earlier upload, whose tags would save to its own package', () => {
  for (const route of ROUTES.filter((r) => r.view !== 'home')) {
    const html = page(false, route, { tagger: true, granted: true });
    expect(html, route.view).not.toContain('view-only');
    expect(html, route.view).toContain(
      route.view === 'share'
        ? 'This login tags the lab&#x27;s uploads, not ones shared by link.'
        : route.view === 'card'
          ? 'This login tags the lab&#x27;s uploads, not your own.'
          : 'Loading the photos',
    );
  }
});

it('a Tagger given nothing is told so on every route', () => {
  for (const route of ROUTES) expect(page(false, route, { tagger: true, granted: false }), route.view).toContain('This login has no sites to tag yet.');
});
