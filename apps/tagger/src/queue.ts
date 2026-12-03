import { newestFirst, uploadDay } from '@sparcd/bucket';
import { rangeOf } from './cardLine';
import type { CardSummary } from './data/card';

/** Home's Site and Range filters; '' lets every upload through. */
export type Filters = { site: string; range: string };

/** Where the hash says we are: Home, the queue of every photo left to tag, one upload, another lab member's, or one shared with the person (by its signed datapackage.json URL). */
export type Route = { filters: Filters } & ({ view: 'home' } | { view: 'queue' } | { view: 'card'; card: string } | { view: 'lab'; owner: string; card: string } | { view: 'share'; url: string });

/** "Juniper Draw" from a card; the site filter's key. */
export const siteOf = (c: CardSummary) => c.deployment.locationName || c.deployment.locationID || '';
export const rangeOfCard = (c: CardSummary) => rangeOf(c.deployment.deploymentGroups);

export const matches = (c: CardSummary, f: Filters) => (!f.site || siteOf(c) === f.site) && (!f.range || rangeOfCard(c) === f.range);

/** Home's order: the person's own uploads and the lab's together, newest first, their own first on the same day. */
export const inOrder = (own: CardSummary[], lab: CardSummary[] = []): CardSummary[] =>
  [...own, ...lab].sort((a, b) => uploadDay(b.deployment).localeCompare(uploadDay(a.deployment)) || Number(!!a.by) - Number(!!b.by) || newestFirst(a.deployment, b.deployment));

/** The uploads with photos left to tag that the filters let through, in Home's order, so the queue starts at the top of Home's list. */
export const queueOf = (cards: CardSummary[], f: Filters): CardSummary[] => cards.filter((c) => c.untagged > 0 && matches(c, f));

/** Where a card on Home opens. */
export const routeTo = ({ by, deployment: { deploymentID: card } }: CardSummary, filters: Filters): Route =>
  by ? { view: 'lab', owner: by.code, card, filters } : { view: 'card', card, filters };

/** '#', '#tag', '#card=<id>', '#lab=<owner's code>/<id>' or '#share=<url>', each with '&site=…&range=…' when a filter is set. */
export function routeOf(hash: string): Route {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const filters = { site: p.get('site') ?? '', range: p.get('range') ?? '' };
  const card = p.get('card');
  const share = p.get('share');
  const [, owner, labCard] = /^([^/]+)\/(.+)$/.exec(p.get('lab') ?? '') ?? [];
  if (labCard) return { view: 'lab', owner, card: labCard, filters };
  if (share) return { view: 'share', url: share, filters };
  return card ? { view: 'card', card, filters } : p.has('tag') ? { view: 'queue', filters } : { view: 'home', filters };
}

export function hashOf(r: Route): string {
  const place =
    r.view === 'card'
      ? [`card=${encodeURIComponent(r.card)}`]
      : r.view === 'lab'
        ? [`lab=${encodeURIComponent(r.owner)}/${encodeURIComponent(r.card)}`]
        : r.view === 'share'
          ? [`share=${encodeURIComponent(r.url)}`]
          : r.view === 'queue'
            ? ['tag']
            : [];
  const filters = (['site', 'range'] as const).filter((k) => r.filters[k]).map((k) => `${k}=${encodeURIComponent(r.filters[k])}`);
  return `#${[...place, ...filters].join('&')}`;
}
