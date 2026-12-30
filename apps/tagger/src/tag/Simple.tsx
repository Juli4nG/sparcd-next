import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { taggable, type Media, type Species } from '@sparcd/bucket';
import { shortLine } from '../cardLine';
import type { Card } from '../data/card';
import type { Helper } from '../data/helpers';
import type { SaveStatus } from '../data/saver';
import { MAX_COUNT, addTag, incrementTag, NOTHING, removeTag, setCount as setTagCount, speciesKey, speciesTag, tagState, type PhotoTag } from '../data/tags';
import type { Tagging } from '../data/useTagging';
import { useSpeciesResults } from '../lib/useSpeciesResults';
import { usePanelSide } from '../panelSide';
import { toggleFullScreen, useFullScreen } from '../fullScreen';
import { bigPrimary, dialogOpen, focusRing, press, quietLink, type VideoHandle } from '@sparcd/auth-ui';
import { AdjustPanel } from './AdjustPanel';
import { BatchDialog } from './BatchDialog';
import { BigPhoto } from './BigPhoto';
import { PlayBadge, TaggedMark, Thumb, useWarm } from './Photo';
import { PhotoGrid } from './PhotoGrid';
import { FullScreenIcon, GridIcon, PhotoIcon, SlidersIcon, SunIcon } from './icons';
import { KeysDialog } from './KeysDialog';
import { tagUses } from './uses';
import { SHIFT, keyOf, keyPressed, type LoadedKeys } from './keys';
import { useKeys, useShiftTap, type Keys } from './useKeys';
import { BRIGHTEN, NO_ADJUST, isAdjusted, type Adjust, isVideo, itemCount, kindOf, kindsOf, nextAfterTagging, nextBrighten, photoFilter, photosAhead, storedAdjust, type GridFilter } from './view';
import { Keycap, Kicker, SpeciesFilter, SpeciesRows, Stepper, chipRing, chosen, clearOfTags } from './speciesParts';
import { batchCounts, batchTag, burstEvent, burstStarts } from './select';
import './simple.css';

const STRIP = 9;
const NONE: PhotoTag[] = [];
const NO_HELPERS: Helper[] = [];
/** A new photo takes tags only once it shows, and not sooner than this: a second click meant for the last photo lands on nothing. */
const SETTLE_MS = 300;
/** Photos loaded ahead: enough to tag on through while a save of a big package has the connection. */
const AHEAD = 10;
const MOVE_ON = 'sparcd-tagger-move-on';
const ADJUST_KEPT = 'sparcd-tagger-adjust-kept';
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
  /** The person's own keys, from their bucket, or what to start them from. */
  savedKeys: LoadedKeys;
};

/** The tagging screen: one photo at a time, the species beside it, and it moves on by itself. */
export function SimpleTag(props: Props) {
  // An expired species names the tags it has, and is on no key.
  const keys = useKeys(useMemo(() => taggable(props.species), [props.species]), props.savedKeys);
  return <Screen {...props} keys={keys} />;
}

/** The button at `el`, or the checkbox: a click on its label focuses it. */
const pressed = (el: Element) => el.closest('button') ?? el.closest('label')?.querySelector('input[type=checkbox]') ?? null;

/** Ctrl+Z, but not with Shift: that is Redo elsewhere, which there is none of here. */
const undoes = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'z';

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

/**
 * The Adjust sliders. They go back to normal on the next photo unless kept for every photo;
 * kept, they're remembered in this browser, values and all.
 */
function useAdjust() {
  const [state, setState] = useState<{ adjust: Adjust; keep: boolean }>(() => {
    try {
      const kept = storedAdjust(localStorage.getItem(ADJUST_KEPT));
      if (kept) return { adjust: kept, keep: true };
    } catch {}
    return { adjust: NO_ADJUST, keep: false };
  });
  const save = (next: { adjust: Adjust; keep: boolean }) => {
    setState(next);
    try {
      if (next.keep) localStorage.setItem(ADJUST_KEPT, JSON.stringify(next.adjust));
      else localStorage.removeItem(ADJUST_KEPT);
    } catch {}
  };
  return { ...state, setAdjust: (adjust: Adjust) => save({ ...state, adjust }), setKeep: (keep: boolean) => save({ ...state, keep }) };
}

function Screen({ species, card, title, phoneTitle, tagging, back, queue, helpers = NO_HELPERS, actions, note, keys }: Props & { keys: Keys }) {
  const { tags } = tagging;
  const photos = card.photos;
  const byKey = useMemo(() => new Map(species.map((s) => [speciesTag(s).key, s])), [species]);
  // The lab's blank entry is listed under its own name too, so looking for that name finds it.
  const pickable = useMemo(() => taggable(species).sort((a, b) => a.name.localeCompare(b.name)), [species]);
  const keyed = keys.all;
  // Counted as the Keys dialog opens, over every upload stored with this one; null while it's closed.
  const [keysUses, setKeysUses] = useState<Map<string, number> | null>(null);
  // What this lab calls its blank entry (SPARC'd labs call it Ghost), and its own key.
  const blankEntry = species.find((s) => s.observationType === 'blank');
  const blankName = blankEntry?.name ?? 'Blank';
  const blankKey = blankEntry && keyOf(blankEntry, keyed);
  const [query, setQuery] = useState('');
  const results = useSpeciesResults(pickable, query);

  const [focus, setFocus] = useState(() => Math.max(0, photos.findIndex((p) => tagState(tags.get(p.mediaID)) === 'untagged')));
  const [count, setCount] = useState(1);
  const [loaded, setLoaded] = useState<string>();
  const [settled, setSettled] = useState<string>();
  /** The last change, said under the photo; `on` is the one photo it was about, and it shows only there. `left` is the tags it left. */
  const [last, setReceiptState] = useState<{ text: string; kind: 'done' | 'undone' | 'early'; n: number; on?: string; left?: Map<string, PhotoTag[]> } | null>(null);
  const setReceipt = (text: string, kind: 'done' | 'undone' | 'early' = 'done', on?: string, left?: Map<string, PhotoTag[]>) =>
    setReceiptState((r) => ({ text, kind, n: (r?.n ?? 0) + 1, on, left }));
  // A save found newer tags on one of its photos: it isn't what was done any more, nor what Undo takes back, whatever the person picks.
  const outdated = !!last?.left && [...last.left].some(([id, list]) => tags.get(id) !== list);
  useEffect(() => {
    if (outdated) setReceiptState(null);
  }, [outdated]);
  const receipt = outdated ? null : last;
  const [grid, setGrid] = useState(false);
  const [filter, setFilter] = useState<GridFilter>('all');
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [batching, setBatching] = useState(false);
  const [brighten, setBrighten] = useState(0);
  const { adjust, setAdjust, keep: keepAdjust, setKeep: setKeepAdjust } = useAdjust();
  const [adjusting, setAdjusting] = useState(false);
  const adjustButton = useRef<HTMLButtonElement>(null);
  const [moveOn, setMoveOn] = useMoveOn();
  const left = usePanelSide()[0] === 'left';
  const wide = useWide();
  const full = useFullScreen();
  /** The photo in full screen: it takes all the room beside the species, and the top bar's few words go over them. */
  const bare = full && wide && !grid && photos.length > 0;
  const railFirst = left && wide;
  const screen = useRef<HTMLDivElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  /** The button or checkbox last pressed with a mouse or finger. It keeps focus, so Space or Enter would press it again. */
  const clicked = useRef<Element | null>(null);
  /** The button to the next upload while it has the focus it was given, until Tab. */
  const given = useRef<Element | null>(null);
  const onNextShown = useCallback((el: HTMLButtonElement | null) => void (given.current = el), []);
  /** The open video's player; null on a photo, or on a video that can't play. */
  const player = useRef<VideoHandle>(null);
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
  useWarm(card, useMemo(() => photosAhead(photos, tags, focus, moveOn, AHEAD).map((i) => photos[i].mediaID), [photos, tags, focus, moveOn]));

  const no = (i: number) => (i + 1).toLocaleString();
  const nameOf = (t: PhotoTag) => (t.observationType === 'blank' ? blankName : (byKey.get(t.key)?.name ?? (t.scientificName || 'Unknown')));
  const moveTo = (i: number) => {
    // A photo seen moments ago loads and settles again before it takes tags.
    if (i !== focus) {
      setLoaded(undefined);
      setSettled(undefined);
      if (!keepAdjust && isAdjusted(adjust)) setAdjust(NO_ADJUST);
    }
    setFocus(i);
    setCount(1);
  };
  const go = (i: number) => moveTo(Math.min(photos.length - 1, Math.max(0, i)));
  const openGrid = () => {
    setGrid(true);
    setSelected(null);
    setReceiptState(null);
    // Back from the grid, the photo counts as shown only once it has loaded again.
    setLoaded(undefined);
  };

  /** A press before the photo shows changes nothing, and says what it didn't do: a fast run of keys would otherwise vanish. */
  const tooEarly = (undone = 'Not tagged') => setReceipt(`${undone}: ${word} ${no(focus)} hadn't shown yet.`, 'early', current?.mediaID);
  const change = (ids: string[], fn: (list: PhotoTag[]) => PhotoTag[], note: string, undone?: string) => {
    if (shown) return record(ids, fn, note, current?.mediaID);
    tooEarly(undone);
    return null;
  };
  /** One undo step, whether or not the photo has shown: `change` is for answers about the photo on screen. */
  const record = (ids: string[], fn: (list: PhotoTag[], id: string) => PhotoTag[], note: string, on?: string) => {
    const before = latest.current;
    const after = tagging.edit(ids, fn, focus);
    if (after === before) return null;
    latest.current = after;
    // The Count box is for one answer; left up, it would go unseen onto the next species.
    setCount(1);
    setReceipt(note, 'done', on, new Map(ids.map((id) => [id, after.get(id) ?? NONE])));
    return after;
  };

  const apply = (tag: PhotoTag) => {
    if (!current) return;
    if (!shown) return tooEarly();
    const note = tag.observationType === 'blank' ? `${Word} ${no(focus)} marked ${blankName}` : `${tag.count > 1 ? `${tag.count} × ` : ''}${nameOf(tag)} on ${word} ${no(focus)}`;
    // Blank on a blank photo changes nothing, but says it's right, so it moves on too.
    const after = record([current.mediaID], (list) => addTag(list, tag), note, current.mediaID) ?? tags;
    const next = nextAfterTagging(photos, after, focus, tagState(currentTags), moveOn);
    if (next !== null) moveTo(next);
  };
  const pickSpecies = (s: Species) => {
    apply(s.observationType === 'blank' ? NOTHING : speciesTag(s, count));
  };
  /** A species key: tags the photo, or adds one to the count when the species is on it already. */
  const pressKey = (s: Species | undefined) => {
    if (!s) return;
    const had = s.observationType !== 'blank' && currentTags.find((t) => t.key === speciesKey(s));
    if (!had) return pickSpecies(s);
    if (had.count >= MAX_COUNT) return setReceipt(`Count not changed: ${MAX_COUNT} is the most.`, 'early', current!.mediaID);
    change([current!.mediaID], (list) => incrementTag(list, had), `${nameOf(had)}: ${had.count + 1} on ${word} ${no(focus)}`);
  };
  const adopt = (code: string, theirs: PhotoTag[]) => {
    if (!current) return;
    const after = change([current.mediaID], (list) => (tagState(list) === 'untagged' ? theirs : list), `Used ${code}'s tags on ${word} ${no(focus)}`);
    const next = after && nextAfterTagging(photos, after, focus, 'untagged', moveOn);
    if (next !== null) moveTo(next);
  };
  const adoptAll = ({ helper, ids }: (typeof adoptable)[number]) =>
    record(ids, (list, id) => (tagState(list) === 'untagged' ? helper.tags.get(id)! : list), `Used ${helper.code}'s tags on ${photoCount(ids.length)}`, current?.mediaID);

  const batch = useMemo(() => {
    if (!batching || !selected?.size) return null;
    const ids = [...selected].sort((a, b) => a - b).map((i) => photos[i].mediaID);
    return {
      ids,
      what: itemCount(ids.length, kindsOf([...selected].filter((i) => isVideo(photos[i])).length, ids.length)),
      counts: batchCounts(ids.map((id) => tags.get(id))),
      // Someone else's upload lists only the photos still untagged or tagged by this person, so its bursts may be cut short.
      event: card.own ? burstEvent(selected, photos, burstStarts(photos)) : undefined,
    };
  }, [batching, selected, photos, tags, card.own]);
  const applyBatch = (tag: PhotoTag) => {
    if (!batch) return;
    const { ids, what, counts } = batch;
    const isBlank = tag.observationType === 'blank';
    const had = isBlank ? counts.all - counts.untagged : ids.filter((id) => tags.get(id)?.some((t) => t.key === tag.key)).length;
    // A tag left off some of the burst isn't one answer for the whole event.
    const event = had ? undefined : batch.event;
    const name = `${tag.count > 1 ? `${tag.count} × ` : ''}${nameOf(tag)}`;
    const note = isBlank
      ? `${counts.untagged.toLocaleString()} marked ${blankName}${had ? `, ${had.toLocaleString()} kept as tagged` : ''}`
      : had === ids.length
        ? `${nameOf(tag)} was on ${what} already`
        : had
          ? `${name} added to ${(ids.length - had).toLocaleString()}, ${had.toLocaleString()} had it already`
          : `${name} on ${what}`;
    record(ids, (list) => batchTag(list, tag, event), note) ?? setReceipt(`Nothing changed: ${what} had ${nameOf(tag)} already.`, 'early');
    setBatching(false);
    // Done selecting: a photo clicked next opens, as it does outside Select. The receipt and its Undo stay below the grid.
    setSelected(null);
  };

  const undo = () => {
    const back = tagging.undo();
    if (back === undefined) return;
    moveTo(back);
    setReceipt('Undone', 'undone', photos[back].mediaID);
  };

  /** Keys pressed in the header, like the app menu, or in a dialog, aren't meant for the photo. */
  const elsewhere = (e: KeyboardEvent) => dialogOpen() || (e.target instanceof Element && e.target !== document.body && !screen.current?.contains(e.target));
  /**
   * Keys on an Adjust slider move it, and never tag the photo. The filter handles its own Enter and Escape;
   * everything else typed there is the query.
   */
  const inField = (e: KeyboardEvent) =>
    e.target instanceof Element && (!!e.target.closest('input[type=range]') || (e.target instanceof HTMLInputElement && e.target.type === 'text'));
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    // Tab moves focus by keyboard wherever it goes next, so Space and Enter work on what it reaches.
    if (e.key === 'Tab') clicked.current = given.current = null;
    if (elsewhere(e)) return;
    if (grid) {
      if (e.key === 'Escape') {
        if (selected) setSelected(null);
        else setGrid(false);
      } else if ((selected || receipt) && undoes(e)) {
        e.preventDefault();
        undo();
      }
      return;
    }
    if (inField(e)) return;
    // Space meant to play a video would otherwise press the button clicked last: the next photo or a species, tagging
    // the video unseen and moving past it; or the button to the next upload, leaving this one and its Undo. A button
    // reached with Tab still takes Space and Enter.
    const fromClick = e.target === document.body || (!!clicked.current && e.target === clicked.current);
    if (e.key === ' ' && player.current && (fromClick || e.target === given.current)) {
      e.preventDefault();
      player.current.toggle();
      return;
    }
    if ((e.key === ' ' || e.key === 'Enter') && fromClick && e.target instanceof HTMLButtonElement) {
      e.preventDefault();
      return;
    }
    if (undoes(e)) {
      e.preventDefault();
      return undo();
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.repeat ? null : keyPressed(e);
    if (key === '0') apply(NOTHING);
    else if (key && keyed.has(key)) pressKey(keyed.get(key));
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
  useShiftTap((e) => {
    if (!elsewhere(e) && !grid && !inField(e)) pressKey(keyed.get(SHIFT));
  });

  const applied = new Set(currentTags.map((t) => t.key));
  const searching = !!query.trim();
  /** A species picked from the filter's matches; the filter empties so the whole list comes back. */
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

  const photoPane = current && (
    <section
      key="photo"
      className={`min-w-0 flex flex-col min-[900px]:min-h-0 ${bare ? `row-start-1 row-span-2 ${left ? 'col-start-2' : 'col-start-1'}` : 'sm:gap-2 sm:px-5 sm:pt-4 sm:pb-3'}`}
      aria-label="Photo"
      data-shown={shown}
    >
      <div className="relative aspect-[4/3] bg-frame overflow-hidden min-[900px]:aspect-auto min-[900px]:flex-1 min-[900px]:min-h-0">
        <BigPhoto
          key={current.mediaID}
          card={card}
          photo={current}
          alt={`${Word} ${no(focus)}`}
          filter={photoFilter(brighten, adjust)}
          player={player}
          onShown={() => setLoaded(current.mediaID)}
        />
        <EdgeTab side="left" hidden={focus === 0} onClick={() => go(focus - 1)} />
        <EdgeTab side="right" hidden={focus === photos.length - 1} onClick={() => go(focus + 1)} />
      </div>
      <div className={`shrink-0 flex items-center gap-3 ${bare ? 'h-11 px-3' : 'h-10 max-sm:px-4'}`}>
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
          {receipt && receipt.on === current.mediaID && (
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
          {bare && (
            <button onClick={openGrid} aria-label="All photos" title="All photos" className={`h-9 w-9 grid place-items-center border border-rule bg-panel text-ink hover:border-ink ${focusRing}`}>
              <GridIcon />
            </button>
          )}
          <BarButton tight={bare} onClick={() => setBrighten(nextBrighten)} pressed={brighten > 0} label={`Brighten the ${word}: ${BRIGHTEN[brighten].state}`} icon={<SunIcon />}>
            {BRIGHTEN[brighten].label}
          </BarButton>
          <BarButton
            tight={bare}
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
        <BarButton tight={bare} onClick={undo} disabled={!tagging.canUndo} label="Undo" title="Undo (Ctrl+Z)" icon={<span aria-hidden>↶</span>}>
          Undo
        </BarButton>
      </div>
      {adjusting && (
        <AdjustPanel
          word={word}
          value={adjust}
          onChange={setAdjust}
          keep={keepAdjust}
          onKeep={setKeepAdjust}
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
      {!full && <Strip card={card} photos={photos} tags={tags} focus={focus} onPick={go} />}
    </section>
  );

  return (
    <div ref={screen} onPointerDownCapture={(e) => (clicked.current = pressed(e.target as Element))} className="h-full flex flex-col min-h-0">
      {!bare && (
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
          {/* Zooming in narrows the page too, and the way out must stay. */}
          {document.fullscreenEnabled && <FullScreenButton full={full} className={full ? '' : 'max-md:hidden'} wordsClass="max-[1099px]:sr-only" />}
          {actions}
          {/* Where the bar is tight, a failed save's warning takes its place. */}
          {queue && (
            <span className={`${tagging.status === 'error' ? 'max-[899px]:hidden' : 'max-sm:hidden'} shrink-0 text-detail text-inkSoft tabular-nums whitespace-nowrap`}>
              Upload {(queue.at + 1).toLocaleString()} of {queue.total.toLocaleString()}
            </span>
          )}
          <Progress done={tagged} total={photos.length} />
          <SaveIndicator status={tagging.status} />
        </div>
      )}
      {/* Full screen has room for it only when it says something went wrong. */}
      {note && (
        <p className={`shrink-0 px-4 py-2 sm:px-5 border-b border-rule text-detail text-inkSoft ${bare ? '[&:not(:has([role=alert]))]:hidden' : ''}`}>{note}</p>
      )}

      {grid ? (
        <PhotoGrid
          card={card}
          photos={photos}
          tags={tags}
          focus={focus}
          filter={filter}
          onFilter={(f) => {
            setFilter(f);
            // Photos a filter hides never get tagged unseen.
            if (selected) setSelected(new Set());
          }}
          selected={selected}
          onSelect={setSelected}
          onTagSelected={() => setBatching(true)}
          receipt={
            receipt && (
              <>
                <span key={receipt.n} data-testid="grid-receipt" className={`fn-rise min-w-0 ${receipt.kind === 'early' ? 'text-warn' : ''}`}>
                  {receipt.kind === 'done' && (
                    <span className="text-ok" aria-hidden>
                      ✓{' '}
                    </span>
                  )}
                  {receipt.text}
                </span>
                {receipt.kind === 'done' && (
                  <button onClick={undo} title="Undo (Ctrl+Z)" className={`${quietLink} shrink-0`}>
                    Undo
                  </button>
                )}
              </>
            )
          }
          nameOf={nameOf}
          onPick={(i) => {
            moveTo(i);
            setGrid(false);
          }}
        />
      ) : current ? (
        <div
          className={`flex-1 min-h-0 overflow-y-auto grid grid-cols-1 content-start min-[900px]:content-stretch min-[900px]:overflow-hidden ${
            bare
              ? `grid-rows-[auto_minmax(0,1fr)] ${left ? 'min-[900px]:grid-cols-[340px_minmax(0,1fr)]' : 'min-[900px]:grid-cols-[minmax(0,1fr)_340px]'}`
              : left
                ? 'min-[900px]:grid-cols-[clamp(340px,28vw,400px)_minmax(0,1fr)]'
                : 'min-[900px]:grid-cols-[minmax(0,1fr)_clamp(340px,28vw,400px)]'
          }`}
        >
          {/* The DOM follows what's on screen so Tab goes left to right, then top to bottom under 900px.
              The keys keep the photo, and its zoom, when the panel changes sides. */}
          {!railFirst && photoPane}
          {bare && (
            <div className={`row-start-1 ${left ? 'col-start-1 border-r' : 'col-start-2 border-l'} min-w-0 flex items-start gap-3 px-5 pt-2 pb-2 border-rule`}>
              <div className="min-w-0 flex-1 flex flex-col gap-1">
                <div className="flex items-baseline gap-2">
                  <a href={back} aria-label="Back to uploads" title="Back to uploads" className={`${quietLink} shrink-0 px-1 -ml-1 no-underline`}>
                    <span aria-hidden>←</span>
                  </a>
                  <h1 title={title} className="min-w-0 truncate text-body font-[600] text-ink">
                    {title}
                  </h1>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Progress done={tagged} total={photos.length} />
                  {queue && (
                    <span className="text-detail text-inkSoft tabular-nums whitespace-nowrap">
                      Upload {(queue.at + 1).toLocaleString()} of {queue.total.toLocaleString()}
                    </span>
                  )}
                  <SaveIndicator status={tagging.status} />
                </div>
              </div>
              <FullScreenButton full short />
            </div>
          )}
          <aside
            key="rail"
            aria-label="Species"
            className={`min-w-0 flex flex-col gap-3 px-4 pt-3 pb-6 sm:px-5 border-t border-rule min-[900px]:min-h-0 min-[900px]:overflow-y-auto min-[900px]:border-t-0 min-[900px]:pt-0 ${
              left ? 'min-[900px]:border-r' : 'min-[900px]:border-l'
            } ${bare ? `row-start-2 ${left ? 'col-start-1' : 'col-start-2'}` : ''}`}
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
                  <button ref={onNextShown} autoFocus onClick={queue.onNext} className={bigPrimary}>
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
            {/* What's on the photo stays in view while the species scroll under it. Beside the photo the filter stays with it;
                under the photo, where the whole page scrolls, only the tags do. */}
            <div className="contents min-[900px]:block min-[900px]:sticky min-[900px]:top-0 min-[900px]:z-20 min-[900px]:bg-paper min-[900px]:pb-2">
              <SpeciesFilter inputRef={filterInput} query={query} onQuery={setQuery} top={searching ? results[0] : undefined} onPick={pickFound} />
              <div className="sticky top-0 z-20 bg-paper py-2 -my-2 min-[900px]:static min-[900px]:p-0 min-[900px]:m-0 min-[900px]:mt-1">
                <div data-testid="on-photo" className={`flex flex-col gap-1.5 px-3 pt-2 pb-2.5 border ${untagged ? 'border-rule bg-panel' : 'border-ok bg-ok/15'}`}>
                  <Kicker>In this {word}</Kicker>
                  {untagged ? (
                    <div className="h-9 flex items-center gap-3">
                      <span className="flex-1 min-w-0 truncate text-body text-inkSoft">No tags yet</span>
                      <span className="text-body text-inkSoft">Count</span>
                      <Stepper value={count} onChange={setCount} label="Count" />
                    </div>
                  ) : (
                    <ul aria-label={`Tags on this ${word}`} className="max-h-[30dvh] overflow-y-auto flex flex-wrap gap-2">
                      {currentTags.map((t) => (
                        <li key={t.key} className="h-9 max-w-full flex items-stretch bg-ok text-paper">
                          <span title={nameOf(t)} className="min-w-0 self-center px-2.5 truncate text-body font-[600]">
                            {nameOf(t)}
                          </span>
                          {t.observationType !== 'blank' && (
                            <Stepper
                              inChip
                              value={t.count}
                              label={`Count of ${nameOf(t)}`}
                              onChange={(n) => change([current.mediaID], (list) => setTagCount(list, t.key, n), `${n} × ${nameOf(t)} on ${word} ${no(focus)}`, 'Count not changed')}
                            />
                          )}
                          <button
                            onClick={() => change([current.mediaID], (list) => removeTag(list, t.key), `Removed ${nameOf(t)} from ${word} ${no(focus)}`, 'Nothing removed')}
                            aria-label={`Remove ${nameOf(t)} from this ${word}`}
                            title={`Remove ${nameOf(t)}`}
                            className={`w-8 shrink-0 grid place-items-center border-l border-paper/40 text-body hover:bg-paper/20 ${chipRing}`}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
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
                      className={`shrink-0 h-9 px-3 border border-ink bg-ink text-paper text-body font-[600] hover:opacity-90 ${clearOfTags} ${focusRing}`}
                    >
                      Use these
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {searching ? (
              <div>
                <SpeciesRows species={results} applied={applied} keys={keyed} onPick={pickFound} empty={`No species matches “${query.trim()}”.`} />
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 min-[900px]:grid-cols-1 items-center gap-1.5">
                  <button
                    onClick={() => apply(NOTHING)}
                    aria-pressed={applied.has(NOTHING.key)}
                    className={`h-11 flex items-center justify-between gap-2 px-3 border text-left text-body font-[600] text-ink ${chosen(applied.has(NOTHING.key))} ${clearOfTags} ${press} ${focusRing}`}
                  >
                    {blankName}
                    <span className="flex gap-1">
                      <Keycap>0</Keycap>
                      {blankKey && <Keycap>{blankKey}</Keycap>}
                    </span>
                  </button>
                  <label className="sm:col-span-2 min-[900px]:col-span-1 min-h-8 flex items-center gap-2 pl-1 text-small text-inkSoft cursor-pointer">
                    <input type="checkbox" checked={moveOn} onChange={(e) => setMoveOn(e.target.checked)} className={`shrink-0 w-4 h-4 accent-ink ${focusRing}`} />
                    Next photo after tagging
                  </label>
                </div>

                <div role="group" aria-label="All species" className="flex flex-col gap-1.5">
                  <div className="flex items-end justify-between gap-3">
                    <Kicker>All species ({pickable.length.toLocaleString()})</Kicker>
                    <button
                      onClick={() => setKeysUses(tagUses(card.observations, photos, tags))}
                      title="What each key tags, and how to change it"
                      className={`h-9 px-3 border border-rule bg-panel text-body text-ink hover:border-ink ${focusRing}`}
                    >
                      Keys
                    </button>
                  </div>
                  <SpeciesRows species={pickable} applied={applied} keys={keyed} onPick={pickSpecies} />
                </div>
              </>
            )}
          </aside>
          {railFirst && photoPane}
        </div>
      ) : (
        <p className="p-8 text-body text-inkSoft">This upload has no photos.</p>
      )}
      {keysUses && <KeysDialog keys={keys} pickable={pickable} uses={keysUses} blankName={blankName} onClose={() => setKeysUses(null)} />}
      {batch && (
        <BatchDialog
          what={batch.what}
          counts={batch.counts}
          oneBurst={!!batch.event}
          pickable={pickable}
          keys={keyed}
          blankName={blankName}
          blankKey={blankKey}
          onPick={applyBatch}
          onClose={() => setBatching(false)}
        />
      )}
    </div>
  );
}

const photoCount = (n: number, kind = '') => `${n.toLocaleString()}${kind} photo${n === 1 ? '' : 's'}`;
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

/** `short` shows only "Exit"; `wordsClass` may hide the words. The name stays whole. */
function FullScreenButton({ full, short, className = '', wordsClass }: { full: boolean; short?: boolean; className?: string; wordsClass?: string }) {
  return (
    <button
      onClick={toggleFullScreen}
      title={full ? 'Exit full screen (Esc)' : 'Full screen'}
      className={`${className} shrink-0 h-9 px-3 inline-flex items-center gap-2 border border-rule bg-panel text-body text-ink whitespace-nowrap hover:border-ink ${focusRing}`}
    >
      <FullScreenIcon exit={full} />
      {short ? (
        <span>
          Exit<span className="sr-only"> full screen</span>
        </span>
      ) : (
        <span className={wordsClass}>{full ? 'Exit full screen' : 'Full screen'}</span>
      )}
    </button>
  );
}

/** Square buttons under the photo; at phone width just the icon, named by `label`, and `tight` ones on any narrower screen. */
function BarButton({ tight, onClick, label, title, icon, pressed, expanded, disabled, buttonRef, children }: {
  tight?: boolean;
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
      <span className={tight ? 'max-[1199px]:hidden' : 'max-sm:hidden'}>{children}</span>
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
      {/* A phone's header has no room for it beside the title. */}
      {status === 'kept' ? <span className="max-sm:sr-only">Saved on this computer</span> : status === 'saving' ? 'Saving…' : status === 'saved' ? (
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
