import { useEffect, useMemo, useState } from 'react';
import { PawTrail, focusRing } from '@sparcd/auth-ui';
import type { Deployment, Session } from '@sparcd/bucket';
import { readCards, type CardSummary } from './data/card';
import { rangeOf } from './cardLine';

const ALL = '';

type Tab = 'left' | 'tagged' | 'all';
const TABS: { id: Tab; label: string }[] = [
  { id: 'left', label: 'To tag' },
  { id: 'tagged', label: 'Tagged' },
  { id: 'all', label: 'All' },
];
const inTab = (c: CardSummary, tab: Tab) => tab === 'all' || (c.untagged > 0) === (tab === 'left');

/** "Juniper Draw" from a card; the site filter's key. */
const siteOf = (c: CardSummary) => c.deployment.locationName || c.deployment.locationID || '';
const rangeOfCard = (c: CardSummary) => rangeOf(c.deployment.deploymentGroups);

const tagHref = (d: Deployment) => `#card=${encodeURIComponent(d.deploymentID)}`;
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

// Date, site, photos, progress, the way in. Below 640px a row folds into two lines.
const COLUMNS = 'sm:grid-cols-[6.5rem_minmax(0,1fr)_4.5rem_9.5rem_5.5rem] sm:gap-x-6';

export function Home({ session }: { session: Session }) {
  const [cards, setCards] = useState<CardSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>('left');
  const [site, setSite] = useState(ALL);
  const [range, setRange] = useState(ALL);

  useEffect(() => {
    // An upload still being written has its deployment before any of its photos.
    readCards(session.bucket).then((all) => setCards(all.filter((c) => c.photos > 0)), () => setFailed(true));
  }, [session]);

  const sites = useMemo(() => [...new Set((cards ?? []).map(siteOf))].filter(Boolean).sort(), [cards]);
  const ranges = useMemo(() => [...new Set((cards ?? []).map(rangeOfCard))].filter(Boolean).sort(), [cards]);
  const matching = (cards ?? []).filter((c) => (site === ALL || siteOf(c) === site) && (range === ALL || rangeOfCard(c) === range));
  const shown = matching.filter((c) => inTab(c, tab));
  const next = matching.find((c) => c.untagged > 0);
  const waiting = (cards ?? []).filter((c) => c.untagged > 0);
  const left = waiting.reduce((n, c) => n + c.untagged, 0);

  const summary = !cards
    ? ''
    : !cards.length
      ? 'No uploads yet.'
      : left
        ? `${plural(left, 'photo')} left to tag in ${plural(waiting.length, 'upload')}`
        : `Every photo in ${plural(cards.length, 'upload')} is tagged.`;

  return (
    <main className="h-full overflow-y-auto">
      <div className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8 flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="font-display text-title leading-tight font-[600] text-ink">Uploads</h1>
            <p className="min-h-6 text-body text-inkSoft">{summary}</p>
          </div>
          {next && (
            <a
              href={tagHref(next.deployment)}
              className={`shrink-0 h-10 px-4 inline-flex items-center bg-ink text-paper border border-ink text-body font-[600] hover:opacity-90 ${focusRing}`}
            >
              Continue tagging
            </a>
          )}
        </div>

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
              {sites.length > 1 && <Filter label="Site" all="All sites" value={site} options={sites} onChange={setSite} />}
              {ranges.length > 1 && <Filter label="Range" all="All ranges" value={range} options={ranges} onChange={setRange} />}
            </div>
          )}
        </div>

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
          <p className="text-body text-inkSoft">Nothing to tag yet. Upload some photos first.</p>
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
              <span className="text-right">Photos</span>
              <span>Progress</span>
            </div>
            <ul className="divide-y divide-rule">
              {shown.map((c) => (
                <li key={c.deployment.deploymentID} data-testid="card-row">
                  <Row card={c} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </main>
  );
}

function Row({ card: c }: { card: CardSummary }) {
  const d = c.deployment;
  const done = c.untagged === 0;
  const range = rangeOfCard(c);
  return (
    <a
      href={tagHref(d)}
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
      </span>
      <span className="max-sm:hidden text-right text-detail text-ink tabular-nums">
        {c.photos.toLocaleString()}
        <span className="sr-only"> photos</span>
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
