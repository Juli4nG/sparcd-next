import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Media } from '@sparcd/bucket';
import { focusRing } from '@sparcd/auth-ui';
import type { Card } from '../data/card';
import type { PhotoTag } from '../data/tags';
import { SunIcon } from './icons';
import { BrightenFilters, PlayBadge, TaggedMark, Thumb } from './Photo';
import { burstStarts, withBursts, withRange } from './select';
import { BRIGHTEN, NO_ADJUST, TILE_SIZES, filterCounts, filtered, gridColumns, isVideo, nextBrighten, photoFilter, storedBrighten, tileLabel, type GridFilter, type TileSize } from './view';

const GAP = 12;
const PAD = 20;
/** Rows mounted beyond each edge of the screen. Each tile asks for its thumbnail, so this stays small. */
const BUFFER = 1;
const SIZE_KEY = 'sparcd-tagger-grid-size';
const BRIGHTEN_KEY = 'sparcd-tagger-grid-brighten';
/** Past this a tile shows view.jpg rather than the 320 px thumb.jpg. */
const THUMB_MAX = 400;

/** The grid's photo size, remembered in this browser. */
function useTileSize(): [TileSize, (size: TileSize) => void] {
  const [size, setSize] = useState<TileSize>(() => {
    try {
      const kept = localStorage.getItem(SIZE_KEY);
      return TILE_SIZES.find((t) => t.id === kept)?.id ?? 's';
    } catch {
      return 's';
    }
  });
  const set = (next: TileSize) => {
    setSize(next);
    try {
      localStorage.setItem(SIZE_KEY, next);
    } catch {}
  };
  return [size, set];
}

/** Brighten for every tile at once, remembered in this browser apart from the one-photo view's. */
function useGridBrighten(): [number, (level: number) => void] {
  const [level, setLevel] = useState(() => {
    try {
      return storedBrighten(localStorage.getItem(BRIGHTEN_KEY));
    } catch {
      return 0;
    }
  });
  const set = (next: number) => {
    setLevel(next);
    try {
      localStorage.setItem(BRIGHTEN_KEY, String(next));
    } catch {}
  };
  return [level, set];
}

const FILTERS: { id: GridFilter; label: string }[] = [
  { id: 'left', label: 'Untagged' },
  { id: 'tagged', label: 'Tagged' },
  { id: 'all', label: 'All' },
];

type Props = {
  card: Card;
  photos: Media[];
  tags: Map<string, PhotoTag[]>;
  focus: number;
  filter: GridFilter;
  onFilter: (f: GridFilter) => void;
  nameOf: (t: PhotoTag) => string;
  onPick: (i: number) => void;
  /** The photos chosen to tag together; null outside Select. */
  selected: Set<number> | null;
  onSelect: (selected: Set<number> | null) => void;
  onTagSelected: () => void;
  /** The last change made here and its Undo, shown below the grid. */
  receipt: ReactNode;
};

/** Every photo in the upload as thumbnails, for seeing and jumping. Only the rows on screen are mounted. */
export function PhotoGrid({ card, photos, tags, focus, filter, onFilter, nameOf, onPick, selected, onSelect, onTagSelected, receipt }: Props) {
  const counts = useMemo(() => filterCounts(photos, tags), [photos, tags]);
  const shown = useMemo(() => filtered(photos, tags, filter), [photos, tags, filter]);
  const scroller = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [scrollTop, setScrollTop] = useState(0);
  const aimed = useRef('');
  const [tileSize, setTileSize] = useTileSize();
  const [brighten, setBrighten] = useGridBrighten();
  const tileFilter = photoFilter(brighten, NO_ADJUST);

  const width = Math.max(0, size.w - 2 * PAD);
  const cols = gridColumns(width, tileSize);
  const tileW = (width - (cols - 1) * GAP) / cols;
  const rowH = tileW * 0.75 + GAP;
  // A photo the filter no longer shows, as after Undo, can't stay selected: it would be tagged unseen.
  useEffect(() => {
    if (!selected?.size) return;
    const seen = new Set(shown);
    const kept = [...selected].filter((i) => seen.has(i));
    if (kept.length < selected.size) onSelect(new Set(kept));
  }, [shown, selected, onSelect]);
  const rows = Math.ceil(shown.length / cols);
  // From the real scroll position each render, so a resize that changes the row height keeps the screen filled.
  const topRow = Math.max(0, Math.floor((scrollTop - PAD) / rowH));

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => {
      setSize({ w: el.clientWidth, h: el.clientHeight });
      setScrollTop(el.scrollTop);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);
  // On opening, on each filter and each photo size, the current photo (or the next one shown) sits mid-screen.
  useLayoutEffect(() => {
    if (!size.w || aimed.current === `${filter}/${tileSize}`) return;
    aimed.current = `${filter}/${tileSize}`;
    const at = shown.findIndex((i) => i >= focus);
    const row = Math.floor((at < 0 ? shown.length - 1 : at) / cols);
    scroller.current!.scrollTop = Math.max(0, PAD + row * rowH - (size.h - rowH) / 2);
    setScrollTop(scroller.current!.scrollTop);
  }, [size, filter, tileSize, shown, focus, cols, rowH]);

  const first = Math.max(0, topRow - BUFFER);
  const last = Math.min(rows, topRow + Math.ceil(size.h / rowH) + 1 + BUFFER);
  const focused = useRef(false);

  const starts = useMemo(() => burstStarts(photos), [photos]);
  /** Where a Shift range starts, and what was selected before it, so a range can shrink again. */
  const anchor = useRef<{ at: number; base: Set<number> } | null>(null);
  if (!selected?.size) anchor.current = null;
  const range = (from: number, to: number) => {
    anchor.current ??= { at: from, base: new Set(selected) };
    onSelect(withRange(anchor.current.base, shown, anchor.current.at, to));
  };
  /** Whole bursts, or everything: a Shift range after it adds to this, from where it started. */
  const select = (next: Set<number>) => {
    if (anchor.current) anchor.current.base = next;
    onSelect(next);
  };
  const press = (i: number, shift: boolean) => {
    if (!selected) return onPick(i);
    if (shift) return range(i, i);
    const next = new Set(selected);
    if (!next.delete(i)) next.add(i);
    onSelect(next);
    anchor.current = { at: i, base: next };
  };

  const [toFocus, setToFocus] = useState<number | null>(null);
  // Arrow keys can move to a tile that isn't mounted until the list has scrolled to it.
  useLayoutEffect(() => {
    if (toFocus === null) return;
    scroller.current!.querySelector<HTMLElement>(`[data-photo="${toFocus}"]`)?.focus({ preventScroll: true });
    setToFocus(null);
  }, [toFocus]);
  const onArrow = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
    const tile = (e.target as Element).closest<HTMLElement>('[data-photo]');
    if (!step || !tile || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const from = Number(tile.dataset.photo);
    const at = shown.indexOf(from) + step;
    if (at < 0 || at >= shown.length) return;
    const to = shown[at];
    if (selected && e.shiftKey) range(from, to);
    else if (selected) anchor.current = { at: to, base: selected };
    const el = scroller.current!;
    const top = PAD + Math.floor(at / cols) * rowH;
    if (top - PAD < el.scrollTop) el.scrollTop = top - PAD;
    else if (top + rowH + PAD > el.scrollTop + size.h) el.scrollTop = top + rowH + PAD - size.h;
    setScrollTop(el.scrollTop);
    setToFocus(to);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="grid">
      <BrightenFilters />
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 sm:px-5 border-b border-rule">
        <div role="group" aria-label="Show" className="w-full max-w-[30rem] grid grid-cols-3 border border-rule divide-x divide-rule">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => onFilter(f.id)}
              aria-pressed={filter === f.id}
              className={`h-10 px-2 whitespace-nowrap text-body ${filter === f.id ? 'bg-ink text-paper font-[600]' : 'bg-panel text-ink hover:bg-paperHover'} ${focusRing}`}
            >
              {f.label} <span className="tabular-nums">({counts[f.id].toLocaleString()})</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span aria-hidden className="text-small text-inkSoft">
            Size
          </span>
          <div role="group" aria-label="Photo size" className="flex border border-rule divide-x divide-rule">
            {TILE_SIZES.map((t) => (
              <button
                key={t.id}
                onClick={() => setTileSize(t.id)}
                aria-pressed={tileSize === t.id}
                aria-label={t.name}
                title={`${t.name} photos`}
                className={`h-10 min-w-10 px-2 text-body ${tileSize === t.id ? 'bg-ink text-paper font-[600]' : 'bg-panel text-ink hover:bg-paperHover'} ${focusRing}`}
              >
                {t.short}
              </button>
            ))}
          </div>
          <button
            onClick={() => setBrighten(nextBrighten(brighten))}
            aria-pressed={brighten > 0}
            aria-label={`Brighten every photo: ${BRIGHTEN[brighten].state}`}
            title="Brighten every photo"
            className={`ml-2 inline-flex items-center gap-2 ${tool(brighten > 0)}`}
          >
            <SunIcon />
            {BRIGHTEN[brighten].label}
          </button>
          <button onClick={() => onSelect(selected ? null : new Set())} aria-pressed={!!selected} className={tool(!!selected)}>
            {selected ? 'Done selecting' : 'Select'}
          </button>
        </div>
      </div>

      <div
        ref={scroller}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 min-h-0 overflow-y-auto"
        style={{ padding: PAD }}
      >
        {!shown.length && (
          <p className="text-body text-inkSoft">{filter === 'left' ? 'Every photo is tagged.' : 'No photo is tagged yet.'}</p>
        )}
        <div className="relative" style={{ height: Math.max(0, rows * rowH - GAP) }}>
          <ol
            aria-label="All photos"
            onKeyDown={onArrow}
            className="absolute inset-x-0 top-0 grid select-none"
            style={{ gap: GAP, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, transform: `translateY(${first * rowH}px)` }}
          >
            {shown.slice(first * cols, last * cols).map((i) => {
              const p = photos[i];
              const label = tileLabel(tags.get(p.mediaID), nameOf);
              const current = i === focus;
              const on = !!selected?.has(i);
              return (
                <li key={p.mediaID}>
                  <button
                    ref={(el) => {
                      // Keyboard users start on the current photo.
                      if (el && current && !focused.current) {
                        focused.current = true;
                        el.focus({ preventScroll: true });
                      }
                    }}
                    data-photo={i}
                    onClick={(e) => press(i, e.shiftKey)}
                    aria-current={current ? 'true' : undefined}
                    aria-pressed={selected ? on : undefined}
                    aria-label={`${isVideo(p) ? 'Video' : 'Photo'} ${(i + 1).toLocaleString()}${label ? `, ${label}` : ''}`}
                    className={`relative block w-full ${(selected ? on : current) ? 'outline outline-[4px] outline-offset-2 outline-accent' : ''} ${focusRing}`}
                  >
                    <Thumb card={card} mediaID={p.mediaID} alt="" size={tileW > THUMB_MAX ? 'view' : 'thumb'} filter={tileFilter} />
                    {isVideo(p) && <PlayBadge className={`absolute top-1 w-7 h-7 ${selected ? 'right-10' : 'right-1'}`} />}
                    {selected && (
                      <span
                        aria-hidden
                        className={`absolute top-1 right-1 w-7 h-7 grid place-items-center border-2 border-white text-body font-[600] ${on ? 'bg-accent text-paper' : 'bg-frame/60'}`}
                      >
                        {on && '✓'}
                      </span>
                    )}
                    {label && (
                      <>
                        <TaggedMark className="absolute top-1 left-1 w-7 h-7" />
                        <span className="absolute inset-x-0 bottom-0 truncate px-2 py-1 bg-frame/80 text-left text-small font-[550] text-white">{label}</span>
                      </>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {!selected && receipt && (
        <div className="shrink-0 px-4 py-2.5 sm:px-5 border-t border-rule bg-panel">
          <span role="status" className="min-h-10 flex items-center gap-3 text-body text-ink">
            {receipt}
          </span>
        </div>
      )}
      {selected && (
        <div role="group" aria-label="Selection" className="shrink-0 flex flex-wrap items-center gap-2 px-4 py-2.5 sm:px-5 border-t border-rule bg-panel">
          <span role="status" className="min-w-0 flex-1 basis-40 max-sm:basis-full flex items-center gap-3 text-body text-ink">
            {selected.size ? (
              <span className="font-[600] tabular-nums">{selected.size.toLocaleString()} selected</span>
            ) : (
              (receipt ?? <span className="text-inkSoft">Choose photos to tag together.</span>)
            )}
          </span>
          <button
            onClick={() => select(withBursts(selected, starts, shown))}
            disabled={!selected.size}
            title="Adds the rest of each chosen photo's burst: the photos taken one after another, each within a minute of the one before"
            className={tool(false)}
          >
            Select whole burst
          </button>
          <button onClick={() => select(new Set(shown))} disabled={!shown.length} className={tool(false)}>
            Select all {shown.length.toLocaleString()}
          </button>
          <button onClick={() => onSelect(new Set())} disabled={!selected.size} className={tool(false)}>
            Clear
          </button>
          <button
            onClick={onTagSelected}
            disabled={!selected.size}
            className={`max-sm:w-full h-10 px-4 border border-ink bg-ink text-body font-[600] text-paper hover:opacity-90 disabled:opacity-40 ${focusRing}`}
          >
            Tag selected{selected.size ? ` (${selected.size.toLocaleString()})` : ''}…
          </button>
        </div>
      )}
    </div>
  );
}

const tool = (on: boolean) =>
  `h-10 px-3 whitespace-nowrap border text-body text-ink disabled:border-ruleSoft disabled:text-inkMute disabled:hover:border-ruleSoft ${
    on ? 'bg-accentSoft border-accent' : 'bg-panel border-rule hover:border-ink'
  } ${focusRing}`;
