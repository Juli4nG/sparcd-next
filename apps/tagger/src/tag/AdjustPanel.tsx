import { focusRing } from '@sparcd/auth-ui';
import { SLIDERS, type Adjust } from './view';

/** The sliders, in the page between the photo and the strip rather than over either. */
export function AdjustPanel({ word, value, onChange, keep, onKeep, canReset, onReset, onClose }: {
  word: string;
  value: Adjust;
  onChange: (a: Adjust) => void;
  /** Whether the sliders stay as set on the next photo, rather than going back to normal. */
  keep: boolean;
  onKeep: (on: boolean) => void;
  canReset: boolean;
  onReset: () => void;
  onClose: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={`Adjust the ${word}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onClose();
      }}
      className="shrink-0 flex flex-wrap sm:flex-nowrap items-end gap-x-4 gap-y-2 px-4 py-2 sm:px-3 border-y sm:border border-rule bg-panel"
    >
      <div className="w-full min-w-0 sm:flex-1 grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-1">
        {SLIDERS.map((s) => (
          <label key={s.id} className="min-w-0 flex flex-col text-small text-ink">
            <span className="flex justify-between gap-2">
              {s.label}
              <span className="font-mono text-inkSoft">
                {value[s.id]}
                {s.unit}
              </span>
            </span>
            <input
              type="range"
              min={s.min}
              max={s.max}
              step={5}
              value={value[s.id]}
              aria-label={s.label}
              aria-valuetext={`${value[s.id]}${s.unit}`}
              onChange={(e) => onChange({ ...value, [s.id]: Number(e.target.value) })}
              // After a drag, the arrow keys go back to moving between photos.
              onPointerUp={(e) => e.currentTarget.blur()}
              className={`w-full h-8 accent-ink ${focusRing}`}
            />
          </label>
        ))}
      </div>
      <div className="max-sm:w-full shrink-0 flex items-center gap-2">
        <label className="max-sm:mr-auto min-h-9 flex items-center gap-2 pr-1 text-small text-ink cursor-pointer whitespace-nowrap">
          <input type="checkbox" role="switch" checked={keep} onChange={(e) => onKeep(e.target.checked)} className={`shrink-0 w-4 h-4 accent-ink ${focusRing}`} />
          Keep for every photo
        </label>
        <button onClick={onReset} disabled={!canReset} className={`${button} px-3`}>
          Reset
        </button>
        <button onClick={onClose} aria-label="Close Adjust" className={`${button} w-9`}>
          ✕
        </button>
      </div>
    </div>
  );
}

const button = `h-9 border border-rule bg-panel text-body text-ink hover:border-ink disabled:border-ruleSoft disabled:text-inkMute ${focusRing}`;
