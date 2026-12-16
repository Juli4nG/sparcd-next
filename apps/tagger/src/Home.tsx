import { useMemo, useRef, useState, type ReactNode } from 'react';
import { EXPLORE_URL, PawTrail, bigPrimary, focusRing } from '@sparcd/auth-ui';
import type { Session } from '@sparcd/bucket';
import { sharedLine } from './cardLine';
import type { CardSummary } from './data/card';
import { linkEnded } from './data/share';
import { useUploads } from './data/useUploads';
import { hashOf, inList, inOrder, matches, queueOf, rangeOfCard, routeTo, siteOf, uploaderOf, withPicked, type Filters, type List } from './queue';
import { itemWord, kindsOf } from './tag/view';

const ALL = '';

type Tab = 'left' | 'tagged' | 'all';
const TABS: { id: Tab; label: string }[] = [
  { id: 'left', label: 'To tag' },
  { id: 'tagged', label: 'Tagged' },
  { id: 'all', label: 'All' },
];
const inTab = (c: CardSummary, tab: Tab) => tab === 'all' || (c.untagged > 0) === (tab === 'left');

const LISTS: { id: List; label: string }[] = [
  { id: 'mine', label: 'My uploads' },
  { id: 'everyone', label: "Everyone's" },
];

const listKey = (code: string) => `sparcd-next.tagger.list.${code}`;

/** The list this person last picked on this computer. */
function pickedList(code: string): List | null {
  try {
    const list = localStorage.getItem(listKey(code));
    return list === 'mine' || list === 'everyone' ? list : null;
  } catch {
    return null;
  }
}

function rememberList(code: string, list: List) {
  try {
    localStorage.setItem(listKey(code), list);
  } catch {}
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const sum = (list: CardSummary[], n: 'photos' | 'videos' | 'untagged' | 'untaggedVideos') => list.reduce((t, c) => t + c[n], 0);
const EVERY = { photo: 'photo', video: 'video', both: 'photo and video' };

const names = new Intl.ListFormat('en');

// Date, site, [who uploaded,] photos, progress, the way in. Below 640px a row folds into two lines.
const COLUMNS = {
  mine: 'sm:grid-cols-[6.5rem_minmax(0,1fr)_6rem_9.5rem_5.5rem] sm:gap-x-6',
  everyone: 'sm:grid-cols-[6.5rem_minmax(0,1fr)_7rem_6rem_9.5rem_5.5rem] sm:gap-x-6',
};

/**
 * The filters live in the hash, so they hold through the queue and back. Until the hash names a list, Home shows the one
 * this person last picked, else My uploads for someone who has uploaded and Everyone's for someone who hasn't.
 */
export function Home({ session, filters, onFilters }: { session: Session; filters: Filters; onFilters: (f: Filters) => void }) {
  const { own, notes, lab, failed, labFailed } = useUploads(session);
  const [tab, setTab] = useState<Tab>('left');
  const [picked] = useState(() => pickedList(session.code));
  // Decided once, so a refresh that finds a first upload doesn't switch lists under the pointer.
  const opened = useRef<List | null>(null);
  opened.current ??= own && (own.cards.length ? 'mine' : 'everyone');
  const me = session.code;
  const list = filters.list || picked || opened.current;
  const f: Filters = { ...filters, list: list ?? '' };
  const choose = (next: List) => {
    rememberList(me, next);
    onFilters({ ...f, list: next });
  };

  const mine = useMemo(() => own && inOrder(own.cards), [own]);
  // Everyone's waits for the lab's uploads, so rows don't move in under the pointer.
  const everyone = useMemo(() => (own && (lab || labFailed) ? inOrder(own.cards, lab?.cards) : null), [own, lab, labFailed]);
  const cards = list === 'mine' ? mine : list === 'everyone' ? everyone : null;
  const shared = own?.shared ?? [];
  const missing = labFailed ? ['the lab'] : (lab?.failed.map((p) => p.name) ?? []);

  const sites = useMemo(() => withPicked([...new Set((cards ?? []).map(siteOf))].filter(Boolean).sort(), f.site), [cards, f.site]);
  const ranges = useMemo(() => withPicked([...new Set((cards ?? []).map(rangeOfCard))].filter(Boolean).sort(), f.range), [cards, f.range]);
  const people = useMemo(() => uploaders(everyone ?? [], me, f.by), [everyone, me, f.by]);
  // A filter that's set stays in view, so it can be cleared even when no upload in this list has its value.
  const byShown = list === 'everyone' && (people.length > 1 || !!f.by);
  const siteShown = sites.length > 1 || !!f.site;
  const rangeShown = ranges.length > 1 || !!f.range;
  const matching = (cards ?? []).filter((c) => inList(c, f, me) && matches(c, f));
  const shown = matching.filter((c) => inTab(c, tab));
  const waiting = queueOf(cards ?? [], f, me);
  const left = sum(waiting, 'untagged');
  const uploads = (n: number) => (list === 'mine' ? `your ${plural(n, 'upload')}` : `${plural(n, 'upload')} from the lab`);

  // A login that only views data, with no upload of its own and nothing of the lab's to tag.
  const viewOnly = !session.canUpload && !!own && !own.cards.length && !shared.length && !!lab && !lab.cards.length;

  const summary = !cards
    ? ''
    : !cards.length
      ? list === 'mine'
        ? "You haven't uploaded any photos yet"
        : shared.length
          ? 'Photos others shared with you are below.'
          : 'No uploads yet.'
      : !matching.length
        ? ''
        : left
          ? `${left.toLocaleString()} untagged ${itemWord(left, kindsOf(sum(waiting, 'untaggedVideos'), left))} in ${uploads(waiting.length)}`
          : `Every ${EVERY[kindsOf(sum(matching, 'videos'), sum(matching, 'photos'))]} in ${uploads(matching.length)} is tagged.`;

  return (
    <main className="relative h-full overflow-y-auto">
      <div className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8 flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="font-display text-title leading-tight font-[600] text-ink">Uploads</h1>
            <p className="min-h-6 text-body text-inkSoft">{summary}</p>
          </div>
          {left > 0 && (
            <a
              href={hashOf({ view: 'queue', filters: f })}
              className={`shrink-0 h-10 px-4 inline-flex items-center bg-ink text-paper border border-ink text-body font-[600] hover:opacity-90 ${focusRing}`}
            >
              Tag photos
            </a>
          )}
        </div>

        {list && !viewOnly && (
          <Lists
            list={list}
            counts={{ mine: mine?.filter((c) => matches(c, f)).length, everyone: everyone?.filter((c) => matches(c, f)).length }}
            onPick={choose}
          />
        )}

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
            {(byShown || siteShown || rangeShown) && (
              <div className="flex flex-wrap gap-3">
                {byShown && (
                  <Filter label="Uploaded by" value={f.by} onChange={(by) => onFilters({ ...f, by })}>
                    <option value={ALL}>Everyone</option>
                    {people[0].code === me && <option value={me}>{personLine('You', people[0])}</option>}
                    <optgroup label="Others in the lab">
                      {people
                        .filter((p) => p.code !== me)
                        .map((p) => (
                          <option key={p.code} value={p.code}>
                            {personLine(p.name, p)}
                          </option>
                        ))}
                    </optgroup>
                  </Filter>
                )}
                {siteShown && (
                  <Filter label="Site" value={f.site} onChange={(site) => onFilters({ ...f, site })}>
                    <Options all="All sites" options={sites} />
                  </Filter>
                )}
                {rangeShown && (
                  <Filter label="Range" value={f.range} onChange={(range) => onFilters({ ...f, range })}>
                    <Options all="All ranges" options={ranges} />
                  </Filter>
                )}
              </div>
            )}
          </div>
        )}

        {viewOnly ? (
          <p className="text-body text-ink" data-testid="view-only">
            This login has nothing to tag.{' '}
            <a href={EXPLORE_URL} className={`text-accent underline underline-offset-4 ${focusRing}`}>
              See the lab's data in the Explorer
            </a>
          </p>
        ) : failed && !own ? (
          <p role="alert" className="text-body text-warn">
            We couldn't load your photos. Check your internet connection, then reload the page.
          </p>
        ) : !cards ? (
          <div role="status" className="grid justify-items-center gap-4 py-10">
            <PawTrail />
            <p className="text-body text-inkSoft">Loading…</p>
          </div>
        ) : !cards.length ? (
          list === 'mine' ? (
            <NoUploads onEveryone={() => choose('everyone')} />
          ) : (
            !shared.length && <p className="text-body text-inkSoft">Nothing to tag yet. Upload some photos first.</p>
          )
        ) : !shown.length ? (
          <p className={`text-body ${tab === 'left' && !waiting.length ? 'text-ok' : 'text-inkSoft'}`}>
            {!matching.length ? 'No uploads for these choices.' : tab === 'left' ? 'All photos are tagged.' : 'No upload is fully tagged yet.'}
          </p>
        ) : (
          <div className="bg-panel border border-rule">
            <div aria-hidden className={`max-sm:hidden grid ${COLUMNS[list!]} px-4 py-2 border-b border-rule text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft`}>
              <span>Date</span>
              <span>Site</span>
              {list === 'everyone' && <span>Uploaded by</span>}
              <span className="text-right">{sum(cards, 'videos') ? 'Photos and videos' : 'Photos'}</span>
              <span>Progress</span>
            </div>
            <ul className="divide-y divide-rule">
              {shown.map((c) => {
                const href = hashOf(routeTo(c, f));
                return (
                  <li key={href} data-testid={c.by ? 'lab-row' : 'card-row'}>
                    <Row
                      card={c}
                      columns={list!}
                      helpers={c.by ? undefined : notes.get(c.deployment.deploymentID)}
                      // Someone else's upload that's all tagged, none of it by this person, has nothing to open; a paused person's takes no tags.
                      href={c.by && (c.paused || (!c.untagged && !c.mine)) ? undefined : href}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {list === 'everyone' && missing.length > 0 && (
          <p role="alert" className="text-body text-warn">
            We couldn't load {names.format(missing.map((name) => `${name}'s`))} uploads. This page keeps trying.
          </p>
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
                      href={hashOf({ view: 'share', url: s.link, filters: f })}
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

type Uploader = { code: string; name: string; uploads: number; untagged: number };

/** Who uploaded what's in Everyone's, with the one picked even when nothing of theirs is listed: this person first, then the others A to Z. */
function uploaders(cards: CardSummary[], me: string, picked: string): Uploader[] {
  const people = new Map<string, Uploader>();
  if (picked) people.set(picked, { code: picked, name: picked, uploads: 0, untagged: 0 });
  for (const c of cards) {
    const code = uploaderOf(c, me);
    const p = people.get(code) ?? people.set(code, { code, name: '', uploads: 0, untagged: 0 }).get(code)!;
    p.name = c.by?.name ?? '';
    p.uploads++;
    p.untagged += c.untagged;
  }
  return [...people.values()].sort((a, b) => Number(b.code === me) - Number(a.code === me) || a.name.localeCompare(b.name));
}

const personLine = (name: string, p: Uploader) =>
  `${name} · ${plural(p.uploads, 'upload')}${!p.uploads ? '' : p.untagged ? `, ${p.untagged.toLocaleString()} left` : ', all tagged'}`;

/** My uploads, then Everyone's: the same two, in the same place, for everyone. */
function Lists({ list, counts, onPick }: { list: List; counts: Record<List, number | undefined>; onPick: (l: List) => void }) {
  return (
    <div role="group" aria-label="Whose uploads" className="flex gap-8 border-b border-rule">
      {LISTS.map((l) => (
        <button
          key={l.id}
          onClick={() => onPick(l.id)}
          aria-pressed={list === l.id}
          className={`relative -mb-px min-h-11 pt-1 pb-3 inline-flex items-baseline gap-2 text-lead font-[600] whitespace-nowrap ${list === l.id ? 'text-ink' : 'text-inkSoft hover:text-ink'} ${focusRing}`}
        >
          {l.label}{' '}
          {counts[l.id] !== undefined && <span className="text-body font-[400] tabular-nums">({counts[l.id]!.toLocaleString()})</span>}
          {list === l.id && <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-ink" />}
        </button>
      ))}
    </div>
  );
}

/** My uploads for someone who hasn't uploaded: where to find photos to tag instead. */
function NoUploads({ onEveryone }: { onEveryone: () => void }) {
  return (
    <section aria-labelledby="no-uploads" className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center bg-panel border border-rule px-6 py-8 sm:px-10 sm:py-10">
      <div className="flex flex-col gap-2">
        <h2 id="no-uploads" className="font-display text-heading font-[600] text-ink">
          Photos you upload will be listed here
        </h2>
        <p className="max-w-[35rem] text-lead text-inkSoft">Uploads to tag are under Everyone's.</p>
      </div>
      <button onClick={onEveryone} className={bigPrimary}>
        Show Everyone's
      </button>
    </section>
  );
}

function Row({ card: c, columns, helpers, href }: { card: CardSummary; columns: List; helpers?: string; href?: string }) {
  const d = c.deployment;
  const done = c.untagged === 0;
  const range = rangeOfCard(c);
  const everyone = columns === 'everyone';
  const who = c.by ? c.by.name : 'you';
  // On phones the uploader takes the third line, and what this person did there the fourth.
  const note = `max-sm:col-span-2 ${everyone ? 'max-sm:row-start-4' : 'max-sm:row-start-3'} block truncate text-small font-[600] text-ink`;
  const cells = (
    <>
      <span className="max-sm:col-start-2 max-sm:row-start-1 font-mono text-detail text-ink tabular-nums">{d.deploymentID.slice(-10)}</span>
      <span className="min-w-0 max-sm:contents">
        <span className="max-sm:col-start-1 max-sm:row-start-1 block truncate text-body font-[600] text-ink">{d.locationName || d.locationID}</span>
        <span className="max-sm:col-start-1 max-sm:row-start-2 block truncate text-small text-inkSoft">
          {range}
          {range && d.locationID && ' · '}
          <span className="font-mono">{d.locationID}</span>
        </span>
        {everyone && <span className="sm:hidden max-sm:col-span-2 max-sm:row-start-3 block truncate text-small text-ink">Uploaded by {who}</span>}
        {!!c.mine && <span className={note}>You tagged {c.mine.toLocaleString()} here</span>}
        {helpers && (
          <span data-testid="helpers" className={note}>
            {helpers}
          </span>
        )}
      </span>
      {everyone && <span className={`max-sm:hidden truncate text-body text-ink ${c.by ? '' : 'font-[600]'}`}>{c.by ? c.by.name : 'You'}</span>}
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
      {href && <span className="max-sm:hidden text-right text-body text-accent whitespace-nowrap group-hover:underline underline-offset-4">{done ? 'Review →' : 'Tag →'}</span>}
    </>
  );
  const layout = `grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 items-center px-4 py-3 ${COLUMNS[columns]}`;
  return href ? (
    <a href={href} className={`group ${layout} hover:bg-panelHover ${focusRing}`}>
      {cells}
    </a>
  ) : (
    <div className={layout}>{cells}</div>
  );
}

function Filter({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <label className="flex items-center gap-2 text-detail text-inkSoft">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`h-10 max-w-[20rem] px-2 bg-panel border border-rule text-body text-ink ${focusRing}`}
      >
        {children}
      </select>
    </label>
  );
}

function Options({ all, options }: { all: string; options: string[] }) {
  return (
    <>
      <option value={ALL}>{all}</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </>
  );
}
