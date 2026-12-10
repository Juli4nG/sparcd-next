import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Species } from '@sparcd/bucket';
import { Dialog, DialogHeader, focusRing, quietLink } from '@sparcd/auth-ui';
import { speciesKey } from '../data/tags';
import { useSpeciesResults } from '../lib/useSpeciesResults';
import { panelLetters } from './keys';
import { SpeciesFilter, SpeciesRows } from './speciesParts';
import type { Keys } from './useKeys';

type Choosing = { number: number } | { letter: string };

/** What each key tags, and a way to choose another species for one. The choices are the person's own, saved with their uploads. */
export function KeysDialog({ keys, pickable, blankName, onClose }: { keys: Keys; pickable: Species[]; blankName: string; onClose: () => void }) {
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const back = useRef<string | null>(null);
  // Back from choosing, focus returns to the key's own Change button.
  useEffect(() => {
    if (choosing || !back.current) return;
    list.current?.querySelector<HTMLElement>(`[data-key="${back.current}"]`)?.focus();
    back.current = null;
  }, [choosing]);
  const done = () => {
    back.current = choosing && ('number' in choosing ? String(choosing.number + 1) : choosing.letter);
    setChoosing(null);
  };

  const label = choosing && ('number' in choosing ? String(choosing.number + 1) : choosing.letter.toUpperCase());
  return (
    <Dialog label="Keys" onClose={onClose} wide>
      <DialogHeader title={choosing ? `Choose a species for key ${label}` : 'Keys'} onClose={onClose} />
      {choosing ? (
        <Chooser keys={keys} pickable={pickable} choosing={choosing} onDone={done} />
      ) : (
        <div ref={list} className="flex flex-col gap-4 px-5 pt-3 pb-5">
          <p className="text-body text-ink">
            Press a key to tag the photo. Press it again to add one to the count. Your keys are saved with your uploads, so they work on any computer.
          </p>
          {keys.problem && (
            <p role="alert" className="text-body text-warn">
              {keys.problem === 'failed'
                ? "We couldn't save your keys yet. They work on this computer, and we'll try again with your next change."
                : 'Your keys changed in another window. Try again.'}
            </p>
          )}
          <section aria-label="Number keys" className="flex flex-col gap-1.5">
            <Heading>Number keys</Heading>
            <p className="text-small text-inkSoft">A key keeps its species. A key marked “for now” goes to the next species you tag often.</p>
            <ul className="border-y border-rule divide-y divide-ruleSoft">
              {keys.numbers.map((s, i) => (
                <Row
                  key={i}
                  cap={String(i + 1)}
                  species={s}
                  note={keys.kept[i] === null ? 'For now' : undefined}
                  onChange={() => setChoosing({ number: i })}
                />
              ))}
              <Row cap="0" name={blankName} note="Always" />
            </ul>
          </section>
          <section aria-label="Letter keys" className="flex flex-col gap-1.5">
            <Heading>Letter keys</Heading>
            <ul className="border-y border-rule divide-y divide-ruleSoft">
              {panelLetters(keys.labLetters).map((letter) => {
                const lab = keys.labLetters.get(letter);
                const own = letter in keys.own;
                return (
                  <Row
                    key={letter}
                    cap={letter.toUpperCase()}
                    species={keys.letters.get(letter)}
                    note={own ? `Your choice. The lab's is ${lab ? lab.name : 'nothing'}.` : undefined}
                    onChange={() => setChoosing({ letter })}
                  />
                );
              })}
            </ul>
          </section>
          <button onClick={onClose} className={`self-start ${quietLink}`}>
            Done
          </button>
        </div>
      )}
    </Dialog>
  );
}

function Chooser({ keys, pickable, choosing, onDone }: { keys: Keys; pickable: Species[]; choosing: Choosing; onDone: () => void }) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const isNumber = 'number' in choosing;
  // Number keys leave out the blank entry: it has 0.
  const listed = useMemo(() => (isNumber ? pickable.filter((s) => s.observationType !== 'blank') : pickable), [isNumber, pickable]);
  const results = useSpeciesResults(listed, query);
  const now = isNumber ? keys.numbers[choosing.number] : keys.letters.get(choosing.letter);
  const lab = isNumber ? undefined : keys.labLetters.get(choosing.letter);
  const choose = (s: Species | null | undefined) => {
    if (isNumber) keys.setNumber(choosing.number, s!);
    else keys.setLetter(choosing.letter, s);
    onDone();
    return true;
  };
  return (
    <div className="flex flex-col gap-3 px-5 pt-3 pb-5">
      <SpeciesFilter inputRef={input} query={query} onQuery={setQuery} top={query.trim() ? results[0] : undefined} onPick={choose} />
      {!isNumber && (
        <div className="flex flex-wrap gap-2">
          {now && (
            <button onClick={() => choose(null)} className={button}>
              No species on this key
            </button>
          )}
          {lab && lab !== now && (
            <button onClick={() => choose(undefined)} className={button}>
              Back to the lab's: {lab.name}
            </button>
          )}
        </div>
      )}
      <SpeciesRows
        species={results}
        applied={new Set(now ? [speciesKey(now)] : [])}
        letters={keys.letters}
        onPick={choose}
        empty={`No species matches “${query.trim()}”.`}
      />
      <button onClick={onDone} className={`self-start ${quietLink}`}>
        Back to all keys
      </button>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft">{children}</h3>;
}

function Row({ cap, species, name, note, onChange }: { cap: string; species?: Species; name?: string; note?: string; onChange?: () => void }) {
  const shown = name ?? species?.name;
  return (
    <li className="min-h-14 flex items-center gap-3 py-1.5">
      <kbd className="shrink-0 w-10 h-10 grid place-items-center border border-rule bg-panel font-mono text-lead text-ink">{cap}</kbd>
      <span className="flex-1 min-w-0">
        {shown ? (
          <span className="block truncate">
            <span className="text-body font-[600] text-ink">{shown}</span>{' '}
            {species?.scientificName && <span className="font-display italic text-small text-inkSoft">{species.scientificName}</span>}
          </span>
        ) : (
          <span className="block text-body text-inkSoft">Nothing</span>
        )}
        {note && <span className="block text-small text-inkSoft">{note}</span>}
      </span>
      {onChange && (
        <button data-key={cap.toLowerCase()} onClick={onChange} aria-label={`Change key ${cap}`} className={button}>
          Change
        </button>
      )}
    </li>
  );
}

const button = `shrink-0 h-10 px-3 border border-rule bg-panel text-body text-ink hover:border-ink ${focusRing}`;
