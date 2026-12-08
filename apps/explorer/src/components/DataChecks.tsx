import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { dataChecks, onlyLocations, resetFilters } from '@/data';
import { describeCheck, type CheckTarget } from '@/lib/checkText';
import { useStore } from '@/store';
import { Popover } from './Popover';

export function useDataChecks() {
  const model = useStore((s) => s.model)!;
  return useMemo(() => dataChecks(model).map((c) => describeCheck(model, c)), [model]);
}

/** Show what a check is about: its locations alone, with Undo and Back. */
export function useShowTarget() {
  const model = useStore((s) => s.model)!;
  const drillDown = useStore((s) => s.drillDown);
  return (t: CheckTarget) => {
    drillDown(
      t.message,
      (s) => {
        const clear = resetFilters(s.filters).state;
        return {
          filters: { ...clear, locations: onlyLocations(model, t.locations), photoTag: t.view === 'photos' ? 'all' : clear.photoTag },
          separate: t.separate ?? s.separate,
          view: t.view ?? s.view,
        };
      },
      scrollY,
    );
    document.getElementById('table')?.scrollIntoView({ block: 'start' });
  };
}

export function DataChecksPanel({
  anchor,
  onClose,
  focus,
}: {
  anchor: RefObject<HTMLElement>;
  onClose: (refocus: boolean) => void;
  /** The check to land on, by its key, as a location's flag asks. */
  focus?: string;
}) {
  const checks = useDataChecks();
  const focused = useRef<HTMLLIElement>(null);
  // After the panel's own first focus: the check asked for, its action in reach.
  useEffect(() => {
    const li = focused.current;
    if (!li) return;
    const box = li.closest<HTMLElement>('.pop');
    if (box) box.scrollTop = Math.max(0, li.offsetTop - box.clientHeight / 3);
    li.querySelector('button')?.focus({ preventScroll: true });
  }, []);
  const separate = useStore((s) => s.separate);
  const setSeparate = useStore((s) => s.setSeparate);
  const show = useShowTarget();
  return (
    <Popover anchor={anchor} label="Data checks" onClose={onClose}>
      <div className="sect">
        <h3>Data checks</h3>
        {checks.length ? (
          <ul className="dqlist">
            {checks.map((c, i) => (
              <li key={i} ref={c.key && c.key === focus ? focused : undefined} className={c.key && c.key === focus ? 'focus' : undefined}>
                <span>{c.text}</span>
                {c.action && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      onClose(false);
                      show(c.action!.target);
                    }}
                  >
                    {c.action.label}
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="fine">No problems found.</p>
        )}
      </div>
      <div className="sect">
        <div className="row">
          <span id="separate-label" className="text-small font-[500]">
            Show each location ID separately
          </span>
          <div className="flex-1" />
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={separate}
            aria-labelledby="separate-label"
            onClick={() => setSeparate(!separate)}
          />
        </div>
      </div>
    </Popover>
  );
}
