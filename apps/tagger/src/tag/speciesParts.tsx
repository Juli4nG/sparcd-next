import { useRef, useState, type ReactNode } from 'react';
import type { Species } from '@sparcd/bucket';
import { focusRing, press } from '@sparcd/auth-ui';
import { speciesTag } from '../data/tags';
import { keyOf } from './keys';
import { MAX_COUNT } from '../data/tags';

const fullName = (s: Species) => (s.scientificName ? `${s.name} (${s.scientificName})` : s.name);
/** On a tag's green the accent ring disappears. */
export const chipRing = 'focus-visible:outline focus-visible:outline-[3px] focus-visible:-outline-offset-[3px] focus-visible:outline-paper';
/** Reached with Tab, it scrolls out from under the tags that stay at the top. On what scrolls, not the panel: there the filter would scroll too. */
export const clearOfTags = 'scroll-mt-44';
export const chosen = (on: boolean) => (on ? 'bg-accentSoft border-accent' : 'bg-panel border-rule hover:border-ink');

export function Kicker({ children }: { children: ReactNode }) {
  return <h2 className="text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft">{children}</h2>;
}

/** A shortcut key, shown only where there's a keyboard and a mouse to go with it. */
export function Keycap({ children }: { children: ReactNode }) {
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
export function SpeciesFilter({ inputRef, query, onQuery, top, onPick, autoFocus }: {
  inputRef: React.RefObject<HTMLInputElement>;
  query: string;
  onQuery: (q: string) => void;
  top: Species | undefined;
  onPick: (s: Species) => boolean;
  /** Focused when its dialog opens. */
  autoFocus?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div className="bg-paper min-[900px]:sticky min-[900px]:top-0 min-[900px]:z-10 min-[900px]:pt-3 min-[900px]:pb-1">
      <div className="relative">
        <input
          ref={inputRef}
          data-autofocus={autoFocus || undefined}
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

export function SpeciesRows({ species, applied, keys, onPick, empty }: {
  species: Species[];
  applied: Set<string>;
  keys: Map<string, Species>;
  onPick: (s: Species) => void;
  empty?: string;
}) {
  if (!species.length) return <p className="py-2 text-body text-inkSoft">{empty}</p>;
  return (
    <ul className="border-y border-rule divide-y divide-ruleSoft">
      {species.map((s) => {
        const on = applied.has(speciesTag(s).key);
        const key = keyOf(s, keys);
        return (
          <li key={s.scientificName + s.name}>
            <button
              onClick={() => onPick(s)}
              aria-pressed={on}
              title={fullName(s)}
              className={`w-full h-11 flex items-center gap-2 px-2 text-left ${on ? 'bg-accentSoft' : 'hover:bg-panelHover'} ${clearOfTags} ${focusRing}`}
            >
              <Picture species={s} />
              <span className="flex-1 min-w-0 truncate">
                <span className="text-body text-ink">{s.name}</span> <span className="font-display italic text-small text-inkSoft">{s.scientificName}</span>
              </span>
              {on && (
                <span aria-hidden className="text-body text-ok">
                  ✓
                </span>
              )}
              {key && <Keycap>{key}</Keycap>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The lab's picture of a species. Its space is kept while it loads, so names stay lined up; a picture that can't load gives it back. */
export function Picture({ species: s }: { species: Species }) {
  const [state, setState] = useState<'loading' | 'ok' | 'none'>(s.speciesIconURL ? 'loading' : 'none');
  if (state === 'none') return null;
  return (
    <img
      src={s.speciesIconURL}
      alt=""
      loading="lazy"
      decoding="async"
      onLoad={() => setState('ok')}
      onError={() => setState('none')}
      className={`shrink-0 w-8 h-8 object-cover ${state === 'ok' ? '' : 'opacity-0'}`}
    />
  );
}

export function Favorite({ species: s, on, keycap, onClick }: { species: Species; on: boolean; keycap: string | null; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      title={fullName(s)}
      className={`min-w-0 h-12 flex items-center gap-2 pl-2 pr-1.5 border text-left ${chosen(on)} ${clearOfTags} ${press} ${focusRing}`}
    >
      <Picture species={s} />
      <span className="flex-1 min-w-0 flex flex-col">
        <span className="truncate text-body font-[600] leading-tight text-ink">{s.name}</span>
        <span className="truncate font-display italic text-small leading-tight text-inkSoft">{s.scientificName}</span>
      </span>
      {keycap && (
        <span className="self-start pt-0.5">
          <Keycap>{keycap}</Keycap>
        </span>
      )}
    </button>
  );
}

/**
 * − and + a step at a time, or a whole number from 1 to 999 typed in. A typed number counts once,
 * on Enter or leaving the box, so typing 25 is one change; Escape puts the old number back.
 * `inChip` sits on a tag's green and takes its text colour.
 */
export function Stepper({ value, onChange, label, inChip }: { value: number; onChange: (n: number) => void; label: string; inChip?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  // Escape blurs too, and the blur must not count what was typed.
  const escaped = useRef(false);
  const step = `${
    inChip ? 'w-7 hover:bg-paper/20 disabled:opacity-40' : 'w-9 h-9 text-ink hover:bg-paperHover disabled:text-ruleSoft'
  } grid place-items-center text-body disabled:hover:bg-transparent ${inChip ? chipRing : focusRing}`;
  return (
    <div role="group" aria-label={label} className={`shrink-0 flex ${inChip ? 'items-stretch border-l border-paper/40' : 'items-center border border-rule bg-panel'}`}>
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
        className={`${inChip ? 'w-9' : 'w-10 h-9 text-ink'} bg-transparent text-center text-body font-[600] tabular-nums ${inChip ? chipRing : focusRing}`}
      />
      <button onClick={() => onChange(value + 1)} disabled={value >= MAX_COUNT} aria-label="One more" className={step}>
        +
      </button>
    </div>
  );
}
