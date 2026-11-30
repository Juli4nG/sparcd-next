import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { focusRing } from './look';

/** The header's gear and the panel of choices under it. Closes like the app menu: Escape, or a click outside. */
export function Settings({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // The first choice, so tabbing forward reaches every one.
    panel.current?.querySelector<HTMLElement>('button')?.focus();
    const onDocClick = (e: MouseEvent) => {
      if (!container.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  return (
    <div
      ref={container}
      className="relative shrink-0"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        setOpen(false);
        button.current?.focus();
      }}
      // Tabbing on past the last choice closes the panel rather than leaving it over the page.
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label="Settings"
        title="Settings"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`w-10 h-10 grid place-items-center border border-rule hover:text-ink ${open ? 'bg-paperHover text-ink' : 'text-inkSoft'} ${focusRing}`}
      >
        <svg aria-hidden viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
      {open && (
        <div ref={panel} role="dialog" aria-label="Settings" className="absolute right-0 top-full mt-1 z-50 w-64 flex flex-col gap-5 p-4 bg-panel border border-rule shadow-md">
          {children}
        </div>
      )}
    </div>
  );
}

/** One setting in the panel: its name as a kicker, its choices side by side, and an optional note. */
export function SettingChoice<T extends string>({ label, value, options, onChange, note }: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  note?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <h2 id={id} className="text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft">
        {label}
      </h2>
      <div role="group" aria-labelledby={id} className="flex border border-rule divide-x divide-rule">
        {options.map(([v, name]) => (
          <button
            key={v}
            type="button"
            aria-pressed={v === value}
            onClick={() => onChange(v)}
            className={`flex-1 h-9 text-body ${v === value ? 'bg-ink text-paper' : 'bg-panel text-ink hover:bg-paperHover'} ${focusRing}`}
          >
            {name}
          </button>
        ))}
      </div>
      {note && <p className="text-small text-inkSoft">{note}</p>}
    </div>
  );
}
