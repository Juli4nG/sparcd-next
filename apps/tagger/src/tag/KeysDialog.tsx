import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Species } from '@sparcd/bucket';
import { Dialog, DialogHeader, focusRing, quietLink } from '@sparcd/auth-ui';
import { useSpeciesResults } from '../lib/useSpeciesResults';
import { byUse } from './favorites';
import { SHIFT, keyName, keyPressed, keysOf } from './keys';
import { Picture, SpeciesFilter } from './speciesParts';
import { useShiftTap, type Keys } from './useKeys';

const PRESS = 'Press a letter, a number from 1 to 9, or Shift.';

/** The species waiting for its key to be pressed; `zero` once 0 was pressed, which stays the blank key. */
type Waiting = { species: Species; zero: boolean };

/** Each species with its key, those the person tags most first. A species takes the next key pressed after Set key. */
export function KeysDialog({ keys, pickable, uses, blankName, onClose }: {
  keys: Keys;
  pickable: Species[];
  uses: Map<string, number>;
  blankName: string;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const filter = useRef<HTMLInputElement>(null);
  const results = useSpeciesResults(pickable, query);
  const searching = !!query.trim();
  const { often, rest } = useMemo(() => byUse(pickable, uses), [pickable, uses]);
  const labOf = useMemo(() => new Map([...keys.lab].map(([letter, s]) => [s, letter])), [keys.lab]);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [moved, setMoved] = useState<string | null>(null);

  const set = (s: Species, key: string) => {
    const had = keys.all.get(key);
    keys.set(s, key);
    setMoved(had && had !== s ? `Key ${keyName(key)} moved from ${had.name} to ${s.name}.` : null);
    setWaiting(null);
  };
  const clear = (s: Species) => {
    keys.clear(s);
    setMoved(null);
  };

  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (!waiting || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target instanceof HTMLInputElement) return;
    const key = keyPressed(e);
    if (!key) return;
    e.preventDefault();
    e.stopPropagation();
    if (key === '0') setWaiting({ ...waiting, zero: true });
    else set(waiting.species, key);
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, []);
  useShiftTap((e) => {
    if (waiting && !(e.target instanceof HTMLInputElement)) set(waiting.species, SHIFT);
  });

  // 0 marks a photo blank even in a lab whose list has no blank entry to show it on.
  const blankRow = !pickable.some((s) => s.observationType === 'blank') && (
    <li className="min-h-14 flex items-center gap-3 py-1.5">
      <span className="flex-1 min-w-40 text-body font-[600] text-ink">{blankName}</span>
      <Cap>0</Cap>
    </li>
  );
  const list = (species: Species[], first?: ReactNode) => (
    <ul className="border-y border-rule divide-y divide-ruleSoft">
      {first}
      {species.map((s) => {
        const own = keysOf(s, keys.all);
        const lab = labOf.get(s);
        return (
          <Row
            key={s.scientificName + s.name}
            species={s}
            caps={s.observationType === 'blank' ? ['0', ...own] : own}
            waiting={waiting?.species === s ? (waiting.zero ? `0 is for ${blankName}. ${PRESS}` : PRESS) : null}
            onSet={() => setWaiting({ species: s, zero: false })}
            onCancel={() => setWaiting(null)}
            onClear={own.length ? () => clear(s) : undefined}
            back={lab && own.join() !== lab.toUpperCase() ? { key: lab.toUpperCase(), go: () => set(s, lab) } : undefined}
          />
        );
      })}
    </ul>
  );

  // Escape, or a click outside, stops the wait for a key before it closes the dialog.
  return (
    <Dialog label="Keys" onClose={() => (waiting ? setWaiting(null) : onClose())} wide>
      <DialogHeader title="Keys" onClose={onClose} />
      <div className="flex flex-col gap-4 px-5 pt-3 pb-5">
        {keys.problem && (
          <p role="alert" className="text-body text-warn">
            {keys.problem === 'failed'
              ? "We couldn't save your keys yet. They work on this computer, and we'll try again with your next change."
              : 'Your keys changed in another window. Try again.'}
          </p>
        )}
        <p role="status" className={moved ? 'text-body text-ink' : 'sr-only'}>
          {moved}
        </p>
        <SpeciesFilter
          autoFocus
          inputRef={filter}
          query={query}
          onQuery={(q) => {
            setQuery(q);
            setWaiting(null);
          }}
          top={searching ? results[0] : undefined}
          onPick={(s) => {
            setWaiting({ species: s, zero: false });
            return true;
          }}
        />
        {searching ? (
          results.length ? (
            list(results)
          ) : (
            <p className="text-body text-inkSoft">No species matches “{query.trim()}”.</p>
          )
        ) : (
          <>
            {often.length > 0 && (
              <section aria-label="Tagged most often" className="flex flex-col gap-1.5">
                <Heading>Tagged most often</Heading>
                {list(often)}
              </section>
            )}
            <section aria-label={often.length ? 'Other species' : 'All species'} className="flex flex-col gap-1.5">
              <Heading>{often.length ? 'Other species' : 'All species'}</Heading>
              {list(rest, blankRow)}
            </section>
          </>
        )}
        <button onClick={onClose} className={`self-start ${quietLink}`}>
          Done
        </button>
      </div>
    </Dialog>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft">{children}</h3>;
}

/** One species: its keys and what can change them, or, while it waits for a key, what to press. */
function Row({ species: s, caps, waiting, onSet, onCancel, onClear, back }: {
  species: Species;
  caps: string[];
  waiting: string | null;
  onSet: () => void;
  onCancel: () => void;
  onClear?: () => void;
  /** The lab's letter for this species, when the person's keys took it off. */
  back?: { key: string; go: () => void };
}) {
  const setButton = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  const prompt = useId();
  // Focus goes to Cancel while waiting, and back to Set key after, unless it went somewhere else meanwhile.
  useEffect(() => {
    if (waiting) cancel.current?.focus();
    else if (was.current && document.activeElement === document.body) setButton.current?.focus();
    was.current = !!waiting;
  }, [!!waiting]);
  // Remove and Back go away once used, so focus stays on the row.
  const after = (change: () => void) => {
    change();
    setButton.current?.focus();
  };

  return (
    <li className="min-h-14 flex flex-wrap items-center gap-x-3 gap-y-1.5 py-1.5">
      <Picture species={s} />
      <span className="flex-1 min-w-40 truncate">
        <span className="text-body font-[600] text-ink">{s.name}</span>{' '}
        {s.scientificName && <span className="font-display italic text-small text-inkSoft">{s.scientificName}</span>}
      </span>
      {waiting ? (
        <>
          <span id={prompt} className="text-body text-ink">
            {waiting}
          </span>
          <button ref={cancel} onClick={onCancel} aria-describedby={prompt} className={button}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <span className="flex gap-1">
            {caps.length ? (
              caps.map((cap) => <Cap key={cap}>{cap}</Cap>)
            ) : (
              <span className="text-body text-inkSoft">No key</span>
            )}
          </span>
          <span className="flex flex-wrap gap-2">
            <button ref={setButton} onClick={onSet} aria-label={`Set key for ${s.name}`} className={button}>
              Set key
            </button>
            {onClear && (
              <button onClick={() => after(onClear)} aria-label={`Remove key from ${s.name}`} className={button}>
                Remove
              </button>
            )}
            {back && (
              <button onClick={() => after(back.go)} className={button}>
                Back to the lab's key, {back.key}
              </button>
            )}
          </span>
        </>
      )}
    </li>
  );
}

function Cap({ children }: { children: ReactNode }) {
  return <kbd className="min-w-10 h-10 px-2 grid place-items-center border border-rule bg-panel font-mono text-lead text-ink">{children}</kbd>;
}

const button = `shrink-0 h-10 px-3 border border-rule bg-panel text-body text-ink hover:border-ink ${focusRing}`;
