import { newestFirst, uploadDay } from '@sparcd/bucket';
import { rangeOf } from './cardLine';
import type { CardSummary } from './data/card';

/** Home's two lists: the person's own uploads, and everyone's in the lab with theirs among them. */
export type List = 'mine' | 'everyone';

/**
 * Home's list and filters. `by` is whose uploads Everyone's shows, by person code; '' lets every upload through.
 * `list` is '' until Home has said which list it shows.
 */
export type Filters = { list: List | ''; by: string; site: string; range: string };

/** Where the hash says we are: Home, the queue of every untagged photo, one upload, another lab member's, or one shared with the person (by its signed datapackage.json URL). */
export type Route = { filters: Filters } & ({ view: 'home' } | { view: 'queue' } | { view: 'card'; card: string } | { view: 'lab'; owner: string; card: string } | { view: 'share'; url: string });

/** "Juniper Draw" from a card; the site filter's key. */
export const siteOf = (c: CardSummary) => c.deployment.locationName || c.deployment.locationID || '';
export const rangeOfCard = (c: CardSummary) => rangeOf(c.deployment.deploymentGroups);

export const matches = (c: CardSummary, f: Filters) => (!f.site || siteOf(c) === f.site) && (!f.range || rangeOfCard(c) === f.range);

/** Whose upload a card is, by person code: `me` for the person's own. */
export const uploaderOf = (c: CardSummary, me: string) => c.by?.code ?? me;

/** Whether the list and Uploaded by let a card through; with no list yet, both lists' cards count. */
export const inList = (c: CardSummary, f: Filters, me: string) => (f.list === 'mine' ? !c.by : !f.by || uploaderOf(c, me) === f.by);

/** Home's order: the person's own uploads and the lab's together, newest first, their own first on the same day. */
export const inOrder = (own: CardSummary[], lab: CardSummary[] = []): CardSummary[] =>
  [...own, ...lab].sort((a, b) => uploadDay(b.deployment).localeCompare(uploadDay(a.deployment)) || Number(!!a.by) - Number(!!b.by) || newestFirst(a.deployment, b.deployment));

/** The uploads with untagged photos that the list and filters let through, in Home's order, so the queue starts at the top of Home's list. */
export const queueOf = (cards: CardSummary[], f: Filters, me: string): CardSummary[] => cards.filter((c) => c.untagged > 0 && !c.paused && inList(c, f, me) && matches(c, f));

/** A filter's choices with its current pick among them, so a pick the list no longer has can still be seen and cleared. */
export const withPicked = (options: string[], picked: string): string[] => (!picked || options.includes(picked) ? options : [...options, picked].sort());

/** Where a card on Home opens. */
export const routeTo = ({ by, deployment: { deploymentID: card } }: CardSummary, filters: Filters): Route =>
  by ? { view: 'lab', owner: by.code, card, filters } : { view: 'card', card, filters };

const FILTER_KEYS = ['list', 'by', 'site', 'range'] as const;

/** '#', '#tag', '#card=<id>', '#lab=<owner's code>/<id>' or '#share=<url>', each with '&list=…&by=…&site=…&range=…' when set. */
export function routeOf(hash: string): Route {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const list = p.get('list');
  const filters: Filters = { list: list === 'mine' || list === 'everyone' ? list : '', by: p.get('by') ?? '', site: p.get('site') ?? '', range: p.get('range') ?? '' };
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
  const filters = FILTER_KEYS.filter((k) => r.filters[k]).map((k) => `${k}=${encodeURIComponent(r.filters[k])}`);
  return `#${[...place, ...filters].join('&')}`;
}
