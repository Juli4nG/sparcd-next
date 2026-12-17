import { useEffect, useRef, useState } from 'react';
import type { Species } from '@sparcd/bucket';
import { Dialog, DialogHeader, focusRing, press } from '@sparcd/auth-ui';
import { NOTHING, speciesKey, speciesTag, type PhotoTag } from '../data/tags';
import { useSpeciesResults } from '../lib/useSpeciesResults';
import { SHIFT, keyOf, keyPressed } from './keys';
import { useShiftTap } from './useKeys';
import type { BatchCounts } from './select';
import { Favorite, Keycap, Kicker, SpeciesFilter, SpeciesRows, Stepper, chosen } from './speciesParts';

const NO_TAGS = new Set<string>();

/** One answer for every photo selected. The lines under the title say what happens to the ones already tagged. */
export function BatchDialog({ what, counts, oneBurst, pickable, common, keys, blankName, blankKey, onPick, onClose }: {
  what: string;
  counts: BatchCounts;
  oneBurst: boolean;
  pickable: Species[];
  common: Species[];
  keys: Map<string, Species>;
  blankName: string;
  blankKey: string | null | undefined;
  onPick: (tag: PhotoTag) => void;
  onClose: () => void;
}) {
  const [count, setCount] = useState(1);
  const [query, setQuery] = useState('');
  const noBlank = counts.untagged === 0;
  const listed = noBlank ? pickable.filter((s) => s.observationType !== 'blank') : pickable;
  const results = useSpeciesResults(listed, query);
  const filterInput = useRef<HTMLInputElement>(null);
  const searching = !!query.trim();
  const pick = (s: Species) => {
    if (s.observationType !== 'blank') onPick(speciesTag(s, count));
    else if (!noBlank) onPick(NOTHING);
    return true;
  };

  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target instanceof HTMLInputElement) return;
    const key = keyPressed(e);
    const keyed = key && keys.get(key);
    if (key === '0' && !noBlank) onPick(NOTHING);
    else if (keyed) pick(keyed);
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
    const keyed = !(e.target instanceof HTMLInputElement) && keys.get(SHIFT);
    if (keyed) pick(keyed);
  });

  const n = (k: number) => k.toLocaleString();
  return (
    <Dialog label={`Tag ${what}`} onClose={onClose} wide>
      <DialogHeader title={`Tag ${what}`} onClose={onClose} />
      <div className="flex flex-col gap-3 px-5 pt-3 pb-5">
        <ul className="text-body text-ink" data-testid="batch-effect">
          {counts.untagged > 0 && (counts.tagged > 0 || counts.blank > 0) && <li>{n(counts.untagged)} not tagged yet.</li>}
          {counts.tagged > 0 && (
            <li>
              {n(counts.tagged)} already tagged. {counts.tagged === 1 ? 'It keeps its tags' : 'They keep their tags'} and the species is added.
            </li>
          )}
          {counts.blank > 0 && <li>
              {n(counts.blank)} marked {blankName}. A species replaces {blankName}.
            </li>}
          {oneBurst && <li className="text-small text-inkSoft">This is one whole burst, so its tags are saved as one event.</li>}
        </ul>
        <div className="flex items-center justify-between gap-3">
          <span className="text-body text-inkSoft">Count for new tags</span>
          <Stepper value={count} onChange={setCount} label="Count for new tags" />
        </div>
        <SpeciesFilter inputRef={filterInput} query={query} onQuery={setQuery} top={searching ? results[0] : undefined} onPick={pick} />
        {searching ? (
          <SpeciesRows species={results} applied={NO_TAGS} keys={keys} onPick={pick} empty={`No species matches “${query.trim()}”.`} />
        ) : (
          <>
            <div role="group" aria-label="Common species" className="flex flex-col gap-1.5">
              <Kicker>Common species</Kicker>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {common.map((s) => (
                  <Favorite key={speciesKey(s)} species={s} on={false} keycap={keyOf(s, keys)} onClick={() => pick(s)} />
                ))}
              </div>
            </div>
            <button
              onClick={() => onPick(NOTHING)}
              disabled={noBlank}
              className={`min-h-11 flex items-center justify-between gap-2 px-3 border text-left text-body font-[600] text-ink disabled:text-inkMute ${chosen(false)} ${press} ${focusRing}`}
            >
              <span>
                {blankName}{' '}
                {counts.untagged < counts.all && (
                  <span className="font-[400] text-inkSoft">{noBlank ? '(all are tagged)' : `(only the ${n(counts.untagged)} not tagged yet)`}</span>
                )}
              </span>
              <span className="flex gap-1">
                <Keycap>0</Keycap>
                {blankKey && <Keycap>{blankKey}</Keycap>}
              </span>
            </button>
            <div role="group" aria-label="All species" className="flex flex-col gap-1.5">
              <Kicker>All species ({listed.length.toLocaleString()})</Kicker>
              <SpeciesRows species={listed} applied={NO_TAGS} keys={keys} onPick={pick} />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
