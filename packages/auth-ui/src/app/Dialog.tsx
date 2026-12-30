import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The open dialogs, the one on top last. `back` is what had focus on the page before. */
const open: { box: HTMLElement; back: HTMLElement | null }[] = [];

const focusIn = (box: HTMLElement) => (box.querySelector<HTMLElement>('[data-autofocus]') ?? box.querySelector<HTMLElement>(FOCUSABLE))?.focus();

/** True while any Dialog is open, wherever it was opened: a screen's shortcuts wait for it. */
export const dialogOpen = () => open.length > 0;

/** A modal card: keeps Tab inside, closes on Escape or a click outside, and gives focus back. Starts on `data-autofocus`, else the first control. */
export function Dialog({ label, onClose, children, wide }: { label: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const box = ref.current!;
    const me = { box, back: document.activeElement as HTMLElement | null };
    open.push(me);
    focusIn(box);
    const onKey = (e: KeyboardEvent) => {
      // Keys are for the dialog on top.
      if (open[open.length - 1] !== me) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close.current();
      }
      if (e.key !== 'Tab') return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const [first, last] = [items[0], items[items.length - 1]];
      const at = document.activeElement as HTMLElement;
      // Focus on a heading, or on nothing here, counts as before the first control.
      if (e.shiftKey ? at === first || !items.includes(at) : at === last || !box.contains(at)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      const at = open.indexOf(me);
      open.splice(at, 1);
      const [above, below] = [open[at], open[at - 1]];
      // One still open on top keeps focus, and gives it back to the page in this one's place.
      if (above) above.back = me.back;
      else if (below && !below.box.contains(me.back)) focusIn(below.box);
      else me.back?.focus();
    };
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[200] grid place-items-center bg-ink/40 p-6" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${wide ? 'max-w-[720px]' : 'max-w-[560px]'} max-h-[90dvh] overflow-y-auto bg-paper border border-rule shadow-xl`}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function DialogHeader({ title, onClose }: { title: ReactNode; onClose: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-rule px-5 py-3">
      <h2 className="font-display text-body font-[600] text-ink min-w-0">{title}</h2>
      <button
        onClick={onClose}
        className="shrink-0 w-10 h-10 grid place-items-center border border-rule text-small text-inkSoft hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        aria-label="Close"
      >
        ✕
      </button>
    </div>
  );
}
