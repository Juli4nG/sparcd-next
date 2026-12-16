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

const page = (canUpload: boolean, route: Route) =>
  renderToStaticMarkup(
    <Page session={{ code: 'pat', canUpload } as Session} route={route} place="" back="#" leave={(go) => go()} onFilters={() => {}} />,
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
