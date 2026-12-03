import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { type Media, type Session, type Species } from '@sparcd/bucket';
import { shortLine } from '../cardLine';
import type { Card } from '../data/card';
import type { Helper } from '../data/helpers';
import type { SaveStatus } from '../data/saver';
import { addTag, NOTHING, removeTag, setCount as setTagCount, speciesKey, speciesTag, tagState, type PhotoTag } from '../data/tags';
import type { Tagging } from '../data/useTagging';
import { useSpeciesResults } from '../lib/useSpeciesResults';
import { usePanelSide } from '../panelSide';
import { bigPrimary, dialogOpen, focusRing, press, quietLink } from '@sparcd/auth-ui';
import { AdjustPanel } from './AdjustPanel';
import { BigPhoto } from './BigPhoto';
import { PlayBadge, TaggedMark, Thumb } from './Photo';
import { PhotoGrid } from './PhotoGrid';
import { GridIcon, PhotoIcon, SlidersIcon, SunIcon } from './icons';
import { letterKeys, letterOf } from './keys';
import { BRIGHTEN, NO_ADJUST, isAdjusted, isVideo, itemCount, kindOf, kindsOf, nextAfterTagging, nextBrighten, photoFilter, type GridFilter } from './view';
import { siteFavorites } from './favorites';
import './simple.css';

const FAVORITES = 6;
const STRIP = 9;
const UNDO_LIMIT = 50;
const NONE: PhotoTag[] = [];
const NO_HELPERS: Helper[] = [];
const MAX_COUNT = 999;
/** A new photo takes tags only once it shows, and not sooner than this: a second click meant for the last photo lands on nothing. */
const SETTLE_MS = 300;
const MOVE_ON = 'sparcd-tagger-move-on';
const FAVORITE_KEYS = 'sparcd-tagger-number-keys';
const WIDE = '(min-width: 900px)';

/** True at widths where the species panel sits beside the photo rather than under it. */
const useWide = () =>
  useSyncExternalStore(
    (l) => {
      const m = matchMedia(WIDE);
      m.addEventListener('change', l);
      return () => m.removeEventListener('change', l);
    },
    () => matchMedia(WIDE).matches,
  );

/** In the queue: this upload's place in it, the next upload's short line (null after the last), and the way on. */
export type QueueStep = { at: number; total: number; next: string | null; onNext: () => void };

/**
 * `back` is the way to Home, with its filters. `helpers` are others' tags on the owner's
 * photos, offered on untagged ones. `actions` sit in the top bar; `note` is a line under it.
 */
type Props = {
  session: Session;
  species: Species[];
  card: Card;
  title: string;
  /** The title at phone width, shorter so the site name fits. */
  phoneTitle: string;
  tagging: Tagging;
  back: string;
  queue?: QueueStep;
  helpers?: Helper[];
  actions?: ReactNode;
  note?: ReactNode;
};

/** The tagging screen: one photo at a time, the species beside it, and it moves on by itself. */
export function SimpleTag(props: Props) {
  const { species, card, session } = props;
  // A shared card, or one with no site, has no history of the person's own to rank by.
  const site = card.own ? card.deployment.locationID : '';
  const keysAt = `${FAVORITE_KEYS}.${session.code}.${site}`;
  const favorites = useMemo(
    () => siteFavorites(species, card.site.observations, site ? card.site.cards : new Set(), FAVORITES, site ? keptKeys(keysAt) : []),
    [species, card, site, keysAt],
  );
  useEffect(() => {
    if (!site) return;
    try {
      localStorage.setItem(keysAt, JSON.stringify(favorites.map(speciesKey)));
    } catch {}
  }, [site, keysAt, favorites]);
  return <Screen {...props} favorites={favorites} />;
}

/** What the number keys held last time at this site, on this computer. */
function keptKeys(at: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(at) ?? '[]');
  } catch {
    return [];
  }
}

/** "Next photo after tagging", remembered on this computer. */
function useMoveOn(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(MOVE_ON) !== 'off';
    } catch {
      return true;
    }
  });
  const set = (next: boolean) => {
    setOn(next);
    try {
      localStorage.setItem(MOVE_ON, next ? 'on' : 'off');
    } catch {}
  };
  return [on, set];
}

function Screen({ species, card, title, phoneTitle, tagging, back, queue, helpers = NO_HELPERS, actions, note, favorites }: Props & { favorites: Species[] }) {
  const { tags } = tagging;
  const photos = card.photos;
  const byKey = useMemo(() => new Map(species.map((s) => [speciesTag(s).key, s])), [species]);
  const pickable = useMemo(() => species.filter((s) => s.observationType !== 'blank').sort((a, b) => a.name.localeCompare(b.name)), [species]);
  const letters = useMemo(() => letterKeys(species), [species]);
  const [query, setQuery] = useState('');
  const results = useSpeciesResults(pickable, query);

  const [focus, setFocus] = useState(() => Math.max(0, photos.findIndex((p) => tagState(tags.get(p.mediaID)) === 'untagged')));
  const [count, setCount] = useState(1);
  const [loaded, setLoaded] = useState<string>();
  const [settled, setSettled] = useState<string>();
  const [receipt, setReceiptState] = useState<{ text: string; kind: 'done' | 'undone' | 'early'; n: number } | null>(null);
  const setReceipt = (text: string, kind: 'done' | 'undone' | 'early' = 'done') => setReceiptState((r) => ({ text, kind, n: (r?.n ?? 0) + 1 }));
  const [grid, setGrid] = useState(false);
  const [filter, setFilter] = useState<GridFilter>('all');
  const [brighten, setBrighten] = useState(0);
  const [adjust, setAdjust] = useState(NO_ADJUST);
  const [adjusting, setAdjusting] = useState(false);
  const adjustButton = useRef<HTMLButtonElement>(null);
  const [moveOn, setMoveOn] = useMoveOn();
  const left = usePanelSide()[0] === 'left';
  const wide = useWide();
  const railFirst = left && wide;
  const screen = useRef<HTMLDivElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const undoFocus = useRef<number[]>([]);
  const latest = useRef(tags);
  useEffect(() => {
    latest.current = tags;
  }, [tags]);

  const current: Media | undefined = photos[focus];
  const word = current ? kindOf(current) : 'photo';
  const Word = word === 'video' ? 'Video' : 'Photo';
  const currentTags = (current && tags.get(current.mediaID)) || NONE;
  const untagged = tagState(currentTags) === 'untagged';
  const shown = !!current && loaded === current.mediaID && settled === current.mediaID;
  const tagged = useMemo(() => photos.filter((p) => tagState(tags.get(p.mediaID)) !== 'untagged').length, [photos, tags]);
  const finished = photos.length > 0 && tagged === photos.length;
  // The owner's own tags always win: a helper's are offered only where the owner has none.
  const offers = current && untagged ? helpers.flatMap((h) => (h.tags.has(current.mediaID) ? [{ code: h.code, tags: h.tags.get(current.mediaID)! }] : [])) : [];
  const adoptable = useMemo(
    () =>
      helpers
        .map((h) => ({ helper: h, ids: photos.filter((p) => h.tags.has(p.mediaID) && tagState(tags.get(p.mediaID)) === 'untagged').map((p) => p.mediaID) }))
        .filter((a) => a.ids.length),
    [helpers, photos, tags],
  );

  useEffect(() => {
    const id = current?.mediaID;
    const timer = setTimeout(() => setSettled(id), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [current?.mediaID]);
  // The next few large photos, so moving on shows them at once.
  useEffect(() => {
    for (const p of photos.slice(focus + 1, focus + 7))
      card.imageUrl(p.mediaID, 'view').then(
        (url) => void (new Image().src = url),
        () => {},
      );
  }, [card, photos, focus]);

  const no = (i: number) => (i + 1).toLocaleString();
  const nameOf = (t: PhotoTag) => (t.observationType === 'blank' ? 'Blank' : (byKey.get(t.key)?.name ?? (t.scientificName || 'Unknown')));
  const moveTo = (i: number) => {
    // A photo seen moments ago loads and settles again before it takes tags.
    if (i !== focus) {
      setLoaded(undefined);
      setSettled(undefined);
    }
    setFocus(i);
    setCount(1);
  };
  const go = (i: number) => moveTo(Math.min(photos.length - 1, Math.max(0, i)));
  const openGrid = () => {
    setGrid(true);
    // Back from the grid, the photo counts as shown only once it has loaded again.
    setLoaded(undefined);
  };

  /** A press before the photo shows tags nothing, and says so: a fast run of keys would otherwise vanish. */
  const tooEarly = () => setReceipt(`Not tagged: ${word} ${no(focus)} hadn't shown yet.`, 'early');
  const change = (ids: string[], fn: (list: PhotoTag[]) => PhotoTag[], note: string) => {
    if (shown) return record(ids, fn, note);
    tooEarly();
    return null;
  };
  /** One undo step, whether or not the photo has shown: `change` is for answers about the photo on screen. */
  const record = (ids: string[], fn: (list: PhotoTag[], id: string) => PhotoTag[], note: string) => {
    const before = latest.current;
    const after = tagging.edit(ids, fn);
    if (after === before) return null;
    latest.current = after;
    undoFocus.current = [...undoFocus.current.slice(1 - UNDO_LIMIT), focus];
    setReceipt(note);
    return after;
  };

  const apply = (tag: PhotoTag) => {
    if (!current) return;
    const note = tag.observationType === 'blank' ? `${Word} ${no(focus)} marked blank` : `${tag.count > 1 ? `${tag.count} × ` : ''}${nameOf(tag)} on ${word} ${no(focus)}`;
    const after = change([current.mediaID], (list) => addTag(list, tag), note);
    const next = after && nextAfterTagging(photos, after, focus, untagged, moveOn);
    if (next !== null) moveTo(next);
  };
  const pickSpecies = (s: Species) => apply(s.observationType === 'blank' ? NOTHING : speciesTag(s, count));
  const adopt = (code: string, theirs: PhotoTag[]) => {
    if (!current) return;
    const after = change([current.mediaID], (list) => (tagState(list) === 'untagged' ? theirs : list), `Used ${code}'s tags on ${word} ${no(focus)}`);
    const next = after && nextAfterTagging(photos, after, focus, untagged, moveOn);
    if (next !== null) moveTo(next);
  };
  const adoptAll = ({ helper, ids }: (typeof adoptable)[number]) =>
    record(ids, (list, id) => (tagState(list) === 'untagged' ? helper.tags.get(id)! : list), `Used ${helper.code}'s tags on ${photoCount(ids.length)}`);

  const undo = () => {
    if (!tagging.canUndo) return;
    tagging.undo();
    const back = undoFocus.current.pop();
    if (back !== undefined) moveTo(back);
    setReceipt('Undone', 'undone');
  };

  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    // Keys pressed in the header, like the app menu, aren't meant for the photo.
    if (dialogOpen() || (e.target instanceof Element && e.target !== document.body && !screen.current?.contains(e.target))) return;
    if (grid) {
      if (e.key === 'Escape') setGrid(false);
      return;
    }
    // The filter handles its own Enter and Escape; everything else typed there is the query.
    if (e.target instanceof HTMLInputElement && e.target.type === 'text') return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      return undo();
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const digit = /^[0-9]$/.test(e.key) && !e.repeat ? Number(e.key) : -1;
    const letter = e.key.length === 1 && !e.repeat ? letters.get(e.key.toLowerCase()) : undefined;
    if (digit > 0 && digit <= favorites.length) pickSpecies(favorites[digit - 1]);
    else if (digit === 0) apply(NOTHING);
    else if (letter) pickSpecies(letter);
    // On a video the arrows seek, and on a slider they move it.
    else if (e.key.startsWith('Arrow') && e.target instanceof Element && e.target.closest('video, input[type=range]')) return;
    else if (e.key === 'ArrowRight') go(focus + 1);
    else if (e.key === 'ArrowLeft') go(focus - 1);
    else if (e.key === '/') filterInput.current?.focus();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const applied = new Set(currentTags.map((t) => t.key));
  const searching = !!query.trim();
  /** A species picked from the filter's matches; the filter empties so the buttons come back. */
  const pickFound = (s: Species) => {
    // Before the photo has shown nothing is tagged, so the query stays for another try.
    if (!shown) {
      tooEarly();
      return false;
    }
    pickSpecies(s);
    setQuery('');
    return true;
  };
  const blankLetter = species.find((s) => s.observationType === 'blank' && letterOf(s, letters));

  const photoPane = current && (
    <section key="photo" className="min-w-0 flex flex-col sm:gap-2 sm:px-5 sm:pt-4 sm:pb-3 min-[900px]:min-h-0" aria-label="Photo" data-shown={shown}>
      <div className="relative aspect-[4/3] bg-frame overflow-hidden min-[900px]:aspect-auto min-[900px]:flex-1 min-[900px]:min-h-0">
        <BigPhoto key={current.mediaID} card={card} photo={current} alt={`${Word} ${no(focus)}`} filter={photoFilter(brighten, adjust)} onShown={() => setLoaded(current.mediaID)} />
        <EdgeTab side="left" hidden={focus === 0} onClick={() => go(focus - 1)} />
        <EdgeTab side="right" hidden={focus === photos.length - 1} onClick={() => go(focus + 1)} />
      </div>
      <div className="shrink-0 h-10 flex items-center gap-3 max-sm:px-4">
        <span className="shrink-0 text-body text-inkSoft tabular-nums">
          <span className="max-sm:hidden">
            {Word} {no(focus)} of {photos.length.toLocaleString()}
          </span>
          <span className="sm:hidden">
            {no(focus)}/{photos.length.toLocaleString()} · <span className="font-mono text-small">{current.timestamp.slice(11, 16)}</span>
          </span>
        </span>
        <span className="max-sm:hidden shrink-0 font-mono text-small text-inkSoft">
          {current.timestamp.slice(0, 10)} {current.timestamp.slice(11, 16)}
        </span>
        <span role="status" className="flex-1 min-w-0 text-body text-ink" data-testid="receipt">
          {receipt && (
            <span key={receipt.n} className={`fn-rise block truncate ${receipt.kind === 'early' ? 'text-warn' : ''}`}>
              {receipt.kind === 'done' && (
                <span className="text-ok" aria-hidden>
                  ✓{' '}
                </span>
              )}
              {receipt.text}
            </span>
          )}
        </span>
        <div className="shrink-0 flex gap-1.5">
          <BarButton onClick={() => setBrighten(nextBrighten)} pressed={brighten > 0} label={`Brighten the ${word}: ${BRIGHTEN[brighten].state}`} icon={<SunIcon />}>
            {BRIGHTEN[brighten].label}
          </BarButton>
          <BarButton
            buttonRef={adjustButton}
            onClick={() => setAdjusting(!adjusting)}
            expanded={adjusting}
            pressed={isAdjusted(adjust)}
            label={`Adjust the ${word}`}
            icon={<SlidersIcon />}
          >
            Adjust
          </BarButton>
        </div>
        <BarButton onClick={undo} disabled={!tagging.canUndo} label="Undo" title="Undo (Ctrl+Z)" icon={<span aria-hidden>↶</span>}>
          Undo
        </BarButton>
      </div>
      {adjusting && (
        <AdjustPanel
          word={word}
          value={adjust}
          onChange={setAdjust}
          canReset={brighten > 0 || isAdjusted(adjust)}
          onReset={() => {
            setAdjust(NO_ADJUST);
            setBrighten(0);
          }}
          onClose={() => {
            setAdjusting(false);
            adjustButton.current?.focus();
          }}
        />
      )}
      <Strip card={card} photos={photos} tags={tags} focus={focus} onPick={go} />
    </section>
  );

  return (
    <div ref={screen} className="h-full flex flex-col min-h-0">
      <div className="shrink-0 h-12 flex items-center gap-3 px-4 sm:gap-4 sm:px-5 border-b border-rule bg-panel">
        <a href={back} aria-label="Back to uploads" title="Back to uploads" className={`${quietLink} shrink-0 max-sm:min-w-8 max-sm:no-underline`}>
          <span aria-hidden>←</span>
          <span aria-hidden className="max-sm:hidden">&nbsp;Uploads</span>
        </a>
        <h1 title={title} className="flex-1 min-w-0 font-display text-lead font-[600] text-ink sm:truncate max-sm:text-body max-sm:leading-tight max-sm:line-clamp-2">
          <span className="max-sm:hidden">{title}</span>
          <span className="sm:hidden">{phoneTitle}</span>
        </h1>
        <div role="group" aria-label="View" className="shrink-0 flex border border-rule divide-x divide-rule">
          <ViewButton on={!grid} onClick={() => setGrid(false)} icon={<PhotoIcon />} label="Photo" />
          <ViewButton on={grid} onClick={() => !grid && openGrid()} icon={<GridIcon />} label="All photos" />
        </div>
        {actions}
        {queue && (
          <span className="max-sm:hidden shrink-0 text-detail text-inkSoft tabular-nums whitespace-nowrap">
            Upload {(queue.at + 1).toLocaleString()} of {queue.total.toLocaleString()}
          </span>
        )}
        <Progress done={tagged} total={photos.length} />
        <SaveIndicator status={tagging.status} />
      </div>
      {note && <p className="shrink-0 px-4 py-2 sm:px-5 border-b border-rule text-detail text-inkSoft">{note}</p>}

      {grid ? (
        <PhotoGrid
          card={card}
          photos={photos}
          tags={tags}
          focus={focus}
          filter={filter}
          onFilter={setFilter}
          nameOf={nameOf}
          onPick={(i) => {
            moveTo(i);
            setGrid(false);
          }}
        />
      ) : current ? (
        <div
          className={`flex-1 min-h-0 overflow-y-auto grid grid-cols-1 content-start min-[900px]:content-stretch min-[900px]:overflow-hidden ${
            left ? 'min-[900px]:grid-cols-[clamp(340px,28vw,400px)_minmax(0,1fr)]' : 'min-[900px]:grid-cols-[minmax(0,1fr)_clamp(340px,28vw,400px)]'
          }`}
        >
          {/* The DOM follows what's on screen so Tab goes left to right, then top to bottom under 900px.
              The keys keep the photo, and its zoom, when the panel changes sides. */}
          {!railFirst && photoPane}
          <aside
            key="rail"
            aria-label="Species"
            className={`min-w-0 flex flex-col gap-3 px-4 pt-3 pb-6 sm:px-5 border-t border-rule min-[900px]:min-h-0 min-[900px]:overflow-y-auto min-[900px]:border-t-0 min-[900px]:pt-0 ${
              left ? 'min-[900px]:border-r' : 'min-[900px]:border-l'
            }`}
          >
            {adoptable.length > 0 && (
              <div className="flex flex-col items-start gap-2 min-[900px]:pt-3">
                {adoptable.map((a) => (
                  <button
                    key={a.helper.code}
                    onClick={() => adoptAll(a)}
                    className={`min-h-10 px-3 py-1.5 border border-ink bg-panel text-left text-body font-[600] text-ink hover:bg-paperHover ${press} ${focusRing}`}
                  >
                    Use {a.helper.code}'s tags on {photoCount(a.ids.length, ' untagged')}
                  </button>
                ))}
              </div>
            )}
            {finished &&
              (queue?.next ? (
                <div className="flex flex-col items-start gap-3 min-[900px]:pt-3">
                  <p className="text-body font-[600] text-ok">{shortLine(card.deployment)} is done.</p>
                  {/* Focus, so Enter goes on; it doesn't go on by itself, since Undo works only within this upload. */}
                  <button autoFocus onClick={queue.onNext} className={bigPrimary}>
                    Next: {queue.next} →
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-x-4 min-[900px]:pt-3">
                  <p className="text-body font-[600] text-ok">
                    {queue ? 'Every photo here is tagged.' : `All ${itemCount(photos.length, kindsOf(photos.filter(isVideo).length, photos.length))} tagged.`}
                  </p>
                  <a href={back} className={quietLink}>
                    Back to uploads
                  </a>
                </div>
              ))}
            <SpeciesFilter inputRef={filterInput} query={query} onQuery={setQuery} top={searching ? results[0] : undefined} onPick={pickFound} />

            <div className="shrink-0 min-h-10 flex items-center">
              {untagged ? (
                <div className="w-full flex items-center justify-between gap-3">
                  <span className="text-body text-inkSoft">Count</span>
                  <Stepper value={count} onChange={setCount} label="Count" />
                </div>
              ) : (
                <ul aria-label={`Tags on this ${word}`} className="flex flex-wrap gap-2">
                  {currentTags.map((t) => (
                    <li key={t.key} className="h-9 max-w-full flex items-stretch border border-ink bg-panel">
                      <span className="min-w-0 flex items-center px-2.5 truncate text-body font-[600] text-ink">{nameOf(t)}</span>
                      {t.observationType !== 'blank' && (
                        <Stepper
                          inChip
                          value={t.count}
                          label={`Count of ${nameOf(t)}`}
                          onChange={(n) => change([current.mediaID], (list) => setTagCount(list, t.key, n), `${n} × ${nameOf(t)} on ${word} ${no(focus)}`)}
                        />
                      )}
                      <button
                        onClick={() => change([current.mediaID], (list) => removeTag(list, t.key), `Removed ${nameOf(t)} from ${word} ${no(focus)}`)}
                        aria-label={`Remove ${nameOf(t)} from this ${word}`}
                        title={`Remove ${nameOf(t)}`}
                        className={`w-8 shrink-0 grid place-items-center border-l border-ruleSoft text-body text-inkSoft hover:text-warn hover:bg-paperHover ${focusRing}`}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {offers.length > 0 && (
              <ul aria-label={`Others' tags on this ${word}`} className="border border-rule bg-panel divide-y divide-ruleSoft">
                {offers.map((o) => (
                  <li key={o.code} className="flex items-center gap-3 px-3 py-2">
                    <span className="flex-1 min-w-0 text-body text-ink">
                      <span className="font-[600]">{o.code}:</span> {o.tags.map((t) => `${nameOf(t)}${t.count > 1 ? ` ×${t.count}` : ''}`).join(', ')}
                    </span>
                    <button
                      onClick={() => adopt(o.code, o.tags)}
                      className={`shrink-0 h-9 px-3 border border-ink bg-ink text-paper text-body font-[600] hover:opacity-90 ${focusRing}`}
                    >
                      Use these
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {searching ? (
              <div>
                <SpeciesRows species={results} applied={applied} letters={letters} onPick={pickFound} empty={`No species matches “${query.trim()}”.`} />
              </div>
            ) : (
              <>
                <div role="group" aria-label="Common species" className="flex flex-col gap-1.5">
                  <Kicker>Common species</Kicker>
                  <div className="grid grid-cols-2 sm:grid-cols-3 min-[900px]:grid-cols-2 gap-1.5">
                    {favorites.map((s, i) => (
                      <Favorite key={s.scientificName + s.name} species={s} on={applied.has(speciesTag(s).key)} keycap={String(i + 1)} onClick={() => pickSpecies(s)} />
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 min-[900px]:grid-cols-1 items-center gap-1.5">
                  <button
                    onClick={() => apply(NOTHING)}
                    aria-pressed={applied.has(NOTHING.key)}
                    className={`h-11 flex items-center justify-between gap-2 px-3 border text-left text-body font-[600] text-ink ${chosen(applied.has(NOTHING.key))} ${press} ${focusRing}`}
                  >
                    Blank
                    <span className="flex gap-1">
                      <Keycap>0</Keycap>
                      {blankLetter && <Keycap>{letterOf(blankLetter, letters)}</Keycap>}
                    </span>
                  </button>
                  <label className="sm:col-span-2 min-[900px]:col-span-1 min-h-8 flex items-center gap-2 pl-1 text-small text-inkSoft cursor-pointer">
                    <input type="checkbox" checked={moveOn} onChange={(e) => setMoveOn(e.target.checked)} className={`shrink-0 w-4 h-4 accent-ink ${focusRing}`} />
                    Next photo after tagging
                  </label>
                </div>

                <div role="group" aria-label="All species" className="flex flex-col gap-1.5">
                  <Kicker>All species ({pickable.length.toLocaleString()})</Kicker>
                  <SpeciesRows species={pickable} applied={applied} letters={letters} onPick={pickSpecies} />
                </div>
              </>
            )}
          </aside>
          {railFirst && photoPane}
        </div>
      ) : (
        <p className="p-8 text-body text-inkSoft">This upload has no photos.</p>
      )}
    </div>
  );
}

const photoCount = (n: number, kind = '') => `${n.toLocaleString()}${kind} photo${n === 1 ? '' : 's'}`;
const fullName = (s: Species) => (s.scientificName ? `${s.name} (${s.scientificName})` : s.name);
const chosen = (on: boolean) => (on ? 'bg-accentSoft border-accent' : 'bg-panel border-rule hover:border-ink');

function Kicker({ children }: { children: ReactNode }) {
  return <h2 className="text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft">{children}</h2>;
}

/** A shortcut key, shown only where there's a keyboard and a mouse to go with it. */
function Keycap({ children }: { children: ReactNode }) {
  return (
    <kbd aria-hidden className="hidden [@media(hover:hover)]:inline-block shrink-0 min-w-[1.25rem] px-1 border border-ruleSoft text-center font-mono text-small leading-snug text-inkMute">
      {children}
    </kbd>
  );
}

/**
 * Always there: `/` focuses it, typing narrows every species by common and scientific name,
 * Enter tags the top match, Escape lets go. While it holds a query its matches stand in for the buttons.
 */
function SpeciesFilter({ inputRef, query, onQuery, top, onPick }: {
  inputRef: React.RefObject<HTMLInputElement>;
  query: string;
  onQuery: (q: string) => void;
  top: Species | undefined;
  onPick: (s: Species) => boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className="bg-paper min-[900px]:sticky min-[900px]:top-0 min-[900px]:z-10 min-[900px]:pt-3 min-[900px]:pb-1">
      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onQuery('');
              e.currentTarget.blur();
            } else if (e.key === 'Enter' && top) {
              e.preventDefault();
              if (onPick(top)) e.currentTarget.blur();
            }
          }}
          aria-label="Filter species"
          placeholder="Filter species"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          className={`w-full h-10 pl-3 pr-10 border border-rule bg-panel text-body text-ink placeholder:text-inkMute hover:border-ink ${focusRing}`}
        />
        {!query && !focused && (
          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 flex">
            <Keycap>/</Keycap>
          </span>
        )}
      </div>
    </div>
  );
}

function SpeciesRows({ species, applied, letters, onPick, empty }: {
  species: Species[];
  applied: Set<string>;
  letters: Map<string, Species>;
  onPick: (s: Species) => void;
  empty?: string;
}) {
  if (!species.length) return <p className="py-2 text-body text-inkSoft">{empty}</p>;
  return (
    <ul className="border-y border-rule divide-y divide-ruleSoft">
      {species.map((s) => {
        const on = applied.has(speciesTag(s).key);
        const letter = letterOf(s, letters);
        return (
          <li key={s.scientificName + s.name}>
            <button
              onClick={() => onPick(s)}
              aria-pressed={on}
              title={fullName(s)}
              className={`w-full h-11 flex items-center gap-2 px-2 text-left ${on ? 'bg-accentSoft' : 'hover:bg-panelHover'} ${focusRing}`}
            >
              <span className="flex-1 min-w-0 truncate">
                <span className="text-body text-ink">{s.name}</span> <span className="font-display italic text-small text-inkSoft">{s.scientificName}</span>
              </span>
              {on && (
                <span aria-hidden className="text-body text-ok">
                  ✓
                </span>
              )}
              {letter && <Keycap>{letter}</Keycap>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Favorite({ species: s, on, keycap, onClick }: { species: Species; on: boolean; keycap: string; onClick: () => void }) {
  const [picture, setPicture] = useState<'loading' | 'ok' | 'none'>(s.speciesIconURL ? 'loading' : 'none');
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      title={fullName(s)}
      className={`min-w-0 h-12 flex items-center gap-2 pl-2 pr-1.5 border text-left ${chosen(on)} ${press} ${focusRing}`}
    >
      {picture !== 'none' && (
        <img
          src={s.speciesIconURL}
          alt=""
          onLoad={() => setPicture('ok')}
          onError={() => setPicture('none')}
          className={picture === 'ok' ? 'shrink-0 w-8 h-8 object-cover' : 'hidden'}
        />
      )}
      <span className="flex-1 min-w-0 flex flex-col">
        <span className="truncate text-body font-[600] leading-tight text-ink">{s.name}</span>
        <span className="truncate font-display italic text-small leading-tight text-inkSoft">{s.scientificName}</span>
      </span>
      <span className="self-start pt-0.5">
        <Keycap>{keycap}</Keycap>
      </span>
    </button>
  );
}

function ViewButton({ on, onClick, icon, label }: { on: boolean; onClick: () => void; icon: ReactNode; label: string }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      title={label}
      className={`h-9 px-2.5 sm:px-3 inline-flex items-center gap-2 text-body whitespace-nowrap ${on ? 'bg-ink text-paper' : 'bg-panel text-ink hover:bg-paperHover'} ${focusRing}`}
    >
      <span className="sm:hidden">{icon}</span>
      <span className="max-sm:sr-only">{label}</span>
    </button>
  );
}

/** Square buttons under the photo; at phone width just the icon, named by `label`. */
function BarButton({ onClick, label, title, icon, pressed, expanded, disabled, buttonRef, children }: {
  onClick: () => void;
  label: string;
  title?: string;
  icon: ReactNode;
  pressed?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  buttonRef?: React.Ref<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      onClick={onClick}
      aria-pressed={expanded === undefined ? pressed : undefined}
      aria-expanded={expanded}
      aria-label={label}
      title={title}
      disabled={disabled}
      className={`shrink-0 h-9 min-w-9 px-2 sm:px-3 inline-flex items-center justify-center gap-2 border text-body ${
        pressed || expanded ? 'bg-accentSoft border-accent text-ink' : 'bg-panel border-rule text-ink hover:border-ink'
      } disabled:border-ruleSoft disabled:text-inkMute disabled:bg-transparent disabled:hover:border-ruleSoft ${focusRing}`}
    >
      {icon}
      <span className="max-sm:hidden">{children}</span>
    </button>
  );
}

function Progress({ done, total }: { done: number; total: number }) {
  return (
    <div className="shrink-0 flex flex-col items-end gap-1" data-testid="progress">
      <span className="text-detail text-ink tabular-nums whitespace-nowrap">
        <span className="max-sm:hidden">
          {done.toLocaleString()} / {total.toLocaleString()} tagged
        </span>
        <span className="sm:hidden">
          {done.toLocaleString()}/{total.toLocaleString()}
        </span>
      </span>
      <span aria-hidden className="block h-1 w-full bg-ruleSoft">
        <span
          className="block h-full origin-left bg-ok transition-transform duration-300 ease-out motion-reduce:transition-none"
          style={{ transform: `scaleX(${total ? done / total : 0})` }}
        />
      </span>
    </div>
  );
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  if (status === 'idle') return <span role="status" data-save-status={status} className="hidden" />;
  return (
    <span
      role="status"
      data-save-status={status}
      className={`shrink-0 text-detail ${status === 'error' ? 'max-w-[12rem] leading-tight text-warn max-sm:text-small' : 'text-ok whitespace-nowrap'}`}
    >
      {status === 'saving' ? 'Saving…' : status === 'saved' ? (
        <>
          <span className="max-sm:sr-only">Saved </span>✓
        </>
      ) : (
        "Couldn't save yet. Keep this page open."
      )}
    </span>
  );
}

/** Square tabs flush with the frame's edges, so nothing but these floats over the photo. */
function EdgeTab({ side, hidden, onClick }: { side: 'left' | 'right'; hidden: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-label={side === 'left' ? 'Previous photo' : 'Next photo'}
      title={side === 'left' ? 'Previous photo (←)' : 'Next photo (→)'}
      className={`absolute top-1/2 ${side === 'left' ? 'left-0' : 'right-0'} -translate-y-1/2 w-10 h-16 grid place-items-center bg-frame/60 text-heading leading-none text-frameInk hover:bg-frame/85 ${hidden ? 'invisible' : ''} ${focusRing}`}
    >
      <span aria-hidden className="-mt-0.5">
        {side === 'left' ? '‹' : '›'}
      </span>
    </button>
  );
}

function Strip({ card, photos, tags, focus, onPick }: {
  card: Card;
  photos: Media[];
  tags: Map<string, PhotoTag[]>;
  focus: number;
  onPick: (i: number) => void;
}) {
  const start = Math.min(Math.max(0, focus - 2), Math.max(0, photos.length - STRIP));
  return (
    <ol className="max-sm:hidden shrink-0 grid grid-cols-9 gap-1.5" aria-label="Photos in this upload" data-testid="strip">
      {photos.slice(start, start + STRIP).map((p, k) => {
        const i = start + k;
        const done = tagState(tags.get(p.mediaID)) !== 'untagged';
        return (
          <li key={p.mediaID}>
            <button
              onClick={() => onPick(i)}
              aria-current={i === focus ? 'true' : undefined}
              aria-label={`${isVideo(p) ? 'Video' : 'Photo'} ${i + 1}${done ? ', tagged' : ''}`}
              className={`relative block w-full ${i === focus ? 'outline outline-2 outline-offset-2 outline-accent' : 'opacity-85 hover:opacity-100'} ${focusRing}`}
            >
              <Thumb card={card} mediaID={p.mediaID} alt="" />
              {done && <TaggedMark className="absolute top-1 left-1 w-[24%] aspect-square" />}
              {isVideo(p) && <PlayBadge className="absolute top-1 right-1 w-[24%] aspect-square" />}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * − and + a step at a time, or a whole number from 1 to 999 typed in. A typed number counts once,
 * on Enter or leaving the box, so typing 25 is one change; Escape puts the old number back.
 */
function Stepper({ value, onChange, label, inChip }: { value: number; onChange: (n: number) => void; label: string; inChip?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  // Escape blurs too, and the blur must not count what was typed.
  const escaped = useRef(false);
  const step = `${inChip ? 'w-7' : 'w-9 h-9'} grid place-items-center text-body text-ink hover:bg-paperHover disabled:text-ruleSoft disabled:hover:bg-transparent ${focusRing}`;
  return (
    <div role="group" aria-label={label} className={`shrink-0 flex ${inChip ? 'items-stretch border-l border-ruleSoft' : 'items-center border border-rule bg-panel'}`}>
      <button onClick={() => onChange(value - 1)} disabled={value <= 1} aria-label="One fewer" className={step}>
        −
      </button>
      <input
        type="text"
        inputMode="numeric"
        maxLength={3}
        value={typed ?? String(value)}
        aria-label={label}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
        onBlur={() => {
          const n = Number(typed);
          if (!escaped.current && n >= 1 && n !== value) onChange(n);
          escaped.current = false;
          setTyped(null);
        }}
        onKeyDown={(e) => {
          escaped.current = e.key === 'Escape';
          if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
        }}
        className={`${inChip ? 'w-9' : 'w-10 h-9'} bg-transparent text-center text-body font-[600] tabular-nums text-ink ${focusRing}`}
      />
      <button onClick={() => onChange(value + 1)} disabled={value >= MAX_COUNT} aria-label="One more" className={step}>
        +
      </button>
    </div>
  );
}
