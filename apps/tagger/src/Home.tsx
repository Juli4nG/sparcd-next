import { useEffect, useMemo, useState } from 'react';
import { PawTrail, focusRing } from '@sparcd/auth-ui';
import type { Session } from '@sparcd/bucket';
import { sharedLine } from './cardLine';
import { cardSummaries, loadSettings, readRows, type CardSummary } from './data/card';
import { helperNote, readHelpers, type Helper } from './data/helpers';
import { tagState, tagsFromRows } from './data/tags';
import { linkEnded, sharedSummaries, type SharedSummary } from './data/share';
import { hashOf, matches, queueOf, rangeOfCard, siteOf, type Filters } from './queue';
import { itemCount, kindsOf } from './tag/view';

const ALL = '';

type Tab = 'left' | 'tagged' | 'all';
const TABS: { id: Tab; label: string }[] = [
  { id: 'left', label: 'To tag' },
  { id: 'tagged', label: 'Tagged' },
  { id: 'all', label: 'All' },
];
const inTab = (c: CardSummary, tab: Tab) => tab === 'all' || (c.untagged > 0) === (tab === 'left');

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const sum = (list: CardSummary[], n: 'photos' | 'videos') => list.reduce((t, c) => t + c[n], 0);
const EVERY = { photo: 'photo', video: 'video', both: 'photo and video' };

// Date, site, photos, progress, the way in. Below 640px a row folds into two lines.
const COLUMNS = 'sm:grid-cols-[6.5rem_minmax(0,1fr)_6rem_9.5rem_5.5rem] sm:gap-x-6';

/** The filters live in the hash, so they hold through the queue and back. */
export function Home({ session, filters, onFilters }: { session: Session; filters: Filters; onFilters: (f: Filters) => void }) {
  const [cards, setCards] = useState<CardSummary[] | null>(null);
  const [shared, setShared] = useState<SharedSummary[]>([]);
  const [helpers, setHelpers] = useState(new Map<string, string>());
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>('left');

  useEffect(() => {
    readRows(session.bucket).then(
      (rows) => {
        // An upload still being written has its deployment before any of its photos.
        setCards(cardSummaries(rows).filter((c) => c.photos > 0));
        setShared(sharedSummaries(rows, session.code));
        const tags = tagsFromRows(rows.observations);
        const untagged = (id: string) => tagState(tags.get(id)) === 'untagged';
        const notes = (found: Map<string, Helper[]>) => new Map([...found].map(([id, list]) => [id, list.map((h) => helperNote(h, untagged)).join(' · ')]));
        loadSettings(session)
          .then(({ species }) => readHelpers(session.bucket, rows.media, species, rows.observations))
          .then((found) => setHelpers(notes(found)), () => {});
      },
      () => setFailed(true),
    );
  }, [session]);

  const sites = useMemo(() => [...new Set((cards ?? []).map(siteOf))].filter(Boolean).sort(), [cards]);
  const ranges = useMemo(() => [...new Set((cards ?? []).map(rangeOfCard))].filter(Boolean).sort(), [cards]);
  const matching = (cards ?? []).filter((c) => matches(c, filters));
  const shown = matching.filter((c) => inTab(c, tab));
  const waiting = queueOf(cards ?? [], filters);
  const left = waiting.reduce((n, c) => n + c.untagged, 0);
  const kinds = (list: CardSummary[]) => kindsOf(sum(list, 'videos'), sum(list, 'photos'));

  const summary = !cards
    ? ''
    : !cards.length
      ? shared.length
        ? 'Photos others shared with you are below.'
        : 'No uploads yet.'
      : !matching.length
        ? ''
        : left
          ? `${itemCount(left, kinds(waiting))} left to tag in ${plural(waiting.length, 'upload')}`
          : `Every ${EVERY[kinds(matching)]} in ${plural(matching.length, 'upload')} is tagged.`;

  return (
    <main className="h-full overflow-y-auto">
      <div className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8 flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="font-display text-title leading-tight font-[600] text-ink">Uploads</h1>
            <p className="min-h-6 text-body text-inkSoft">{summary}</p>
          </div>
          {left > 0 && (
            <a
              href={hashOf({ view: 'queue', filters })}
              className={`shrink-0 h-10 px-4 inline-flex items-center bg-ink text-paper border border-ink text-body font-[600] hover:opacity-90 ${focusRing}`}
            >
              Tag photos
            </a>
          )}
        </div>

        {!!cards?.length && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Show" className="flex border border-rule divide-x divide-rule">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  aria-pressed={tab === t.id}
                  className={`h-10 px-3 sm:px-4 text-body whitespace-nowrap ${tab === t.id ? 'bg-ink text-paper' : 'bg-panel text-ink hover:bg-paperHover'} ${focusRing}`}
                >
                  {t.label} <span className="tabular-nums">({matching.filter((c) => inTab(c, t.id)).length.toLocaleString()})</span>
                </button>
              ))}
            </div>
            {(sites.length > 1 || ranges.length > 1) && (
              <div className="flex flex-wrap gap-3">
                {sites.length > 1 && <Filter label="Site" all="All sites" value={filters.site} options={sites} onChange={(site) => onFilters({ ...filters, site })} />}
                {ranges.length > 1 && <Filter label="Range" all="All ranges" value={filters.range} options={ranges} onChange={(range) => onFilters({ ...filters, range })} />}
              </div>
            )}
          </div>
        )}

        {failed ? (
          <p role="alert" className="text-body text-warn">
            We couldn't load your photos. Check your internet connection, then reload the page.
          </p>
        ) : !cards ? (
          <div role="status" className="grid justify-items-center gap-4 py-10">
            <PawTrail />
            <p className="text-body text-inkSoft">Loading…</p>
          </div>
        ) : !cards.length ? (
          !shared.length && <p className="text-body text-inkSoft">Nothing to tag yet. Upload some photos first.</p>
        ) : !shown.length ? (
          <p className={`text-body ${tab === 'left' && !waiting.length ? 'text-ok' : 'text-inkSoft'}`}>
            {!matching.length
              ? 'No uploads for this site and range.'
              : tab === 'left'
                ? 'All photos are tagged.'
                : 'No upload is fully tagged yet.'}
          </p>
        ) : (
          <div className="bg-panel border border-rule">
            <div aria-hidden className={`max-sm:hidden grid ${COLUMNS} px-4 py-2 border-b border-rule text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft`}>
              <span>Date</span>
              <span>Site</span>
              <span className="text-right">{sum(cards, 'videos') ? 'Photos and videos' : 'Photos'}</span>
              <span>Progress</span>
            </div>
            <ul className="divide-y divide-rule">
              {shown.map((c) => (
                <li key={c.deployment.deploymentID} data-testid="card-row">
                  <Row card={c} helpers={helpers.get(c.deployment.deploymentID)} href={hashOf({ view: 'card', card: c.deployment.deploymentID, filters })} />
                </li>
              ))}
            </ul>
          </div>
        )}

        {shared.length > 0 && (
          <section aria-labelledby="shared-with-you" className="flex flex-col gap-3 pt-4">
            <h2 id="shared-with-you" className="font-display text-heading font-[600] text-ink">
              Shared with you
            </h2>
            <ul className="bg-panel border border-rule divide-y divide-rule">
              {shared.map((s) => (
                <li key={s.deployment.deploymentID} data-testid="shared-row" className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3">
                  <span className="flex-1 min-w-0">
                    <span className="block truncate text-body font-[600] text-ink">{sharedLine(s.deployment, s.by)}</span>
                    <span className="block text-small text-inkSoft">
                      You tagged {s.photos ? `${s.tagged.toLocaleString()} of ${plural(s.photos, 'photo')}` : plural(s.tagged, 'photo')}
                    </span>
                  </span>
                  {s.link && !linkEnded(s.link) ? (
                    <a
                      href={hashOf({ view: 'share', url: s.link, filters })}
                      className={`inline-flex items-center min-h-10 text-body text-accent whitespace-nowrap hover:underline underline-offset-4 ${focusRing}`}
                    >
                      Tag →
                    </a>
                  ) : (
                    <span className="text-small text-warn">
                      {s.link ? 'The link has ended' : `To tag more on this computer, open the link ${s.by ? `${s.by} shared with you` : 'you were given'}.`}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}

function Row({ card: c, helpers, href }: { card: CardSummary; helpers?: string; href: string }) {
  const d = c.deployment;
  const done = c.untagged === 0;
  const range = rangeOfCard(c);
  return (
    <a
      href={href}
      className={`group grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 items-center px-4 py-3 ${COLUMNS} hover:bg-panelHover ${focusRing}`}
    >
      <span className="max-sm:col-start-2 max-sm:row-start-1 font-mono text-detail text-ink tabular-nums">{d.deploymentID.slice(-10)}</span>
      <span className="min-w-0 max-sm:contents">
        <span className="max-sm:col-start-1 max-sm:row-start-1 block truncate text-body font-[600] text-ink">{d.locationName || d.locationID}</span>
        <span className="max-sm:col-start-1 max-sm:row-start-2 block truncate text-small text-inkSoft">
          {range}
          {range && d.locationID && ' · '}
          <span className="font-mono">{d.locationID}</span>
        </span>
        {helpers && (
          <span data-testid="helpers" className="max-sm:col-span-2 max-sm:row-start-3 block truncate text-small font-[600] text-ink">
            {helpers}
          </span>
        )}
      </span>
      <span className="max-sm:hidden text-right text-detail text-ink tabular-nums">
        {c.photos.toLocaleString()}
        <span className="sr-only"> {c.videos ? 'photos and videos' : 'photos'}</span>
      </span>
      <span className="max-sm:col-start-2 max-sm:row-start-2 flex flex-col gap-1 max-sm:items-end">
        <span className={`text-detail tabular-nums whitespace-nowrap ${done ? 'text-ok' : 'text-ink'}`}>
          <span className="sm:hidden">{done ? `${c.photos.toLocaleString()} of ${c.photos.toLocaleString()} done` : `${c.untagged.toLocaleString()} of ${c.photos.toLocaleString()} left`}</span>
          <span className="max-sm:hidden">{done ? 'Done' : `${c.untagged.toLocaleString()} left`}</span>
        </span>
        <span aria-hidden className="max-sm:hidden block h-1 w-full max-w-[8rem] bg-ruleSoft">
          <span className="block h-full bg-ok" style={{ width: `${(c.tagged / c.photos) * 100}%` }} />
        </span>
      </span>
      <span className="max-sm:hidden text-right text-body text-accent whitespace-nowrap group-hover:underline underline-offset-4">{done ? 'Review →' : 'Tag →'}</span>
    </a>
  );
}

function Filter({ label, all, value, options, onChange }: { label: string; all: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-detail text-inkSoft">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`h-10 max-w-[14rem] px-2 bg-panel border border-rule text-body text-ink ${focusRing}`}
      >
        <option value={ALL}>{all}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}
