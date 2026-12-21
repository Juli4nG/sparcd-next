import { useEffect, useState } from 'react';
import { plural } from '@/lib/format';
import { checkForUploads } from '@/lib/opening';
import { useStore } from '@/store';
import { UPDATE_ICON } from './icons';
import { Progress } from './Progress';

export function ago(at: number, now: number): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return 'Updated just now';
  if (min < 60) return `Updated ${min} min ago`;
  if (min < 24 * 60) return `Updated ${Math.floor(min / 60)} h ago`;
  return `Updated ${plural(Math.floor(min / (24 * 60)), 'day')} ago`;
}

/** How old what is shown is, and Update. Coming back after an update, "Updated just now" is read out. */
export function Update() {
  const checking = useStore((s) => s.checking);
  const checkedAt = useStore((s) => s.checkedAt);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [checkedAt]);
  return (
    <div className="update">
      <span className="updated" aria-live="polite">
        {!checking && checkedAt !== null && ago(checkedAt, now)}
      </span>
      <button type="button" className="btn updatebtn" disabled={checking} onClick={checkForUploads}>
        {UPDATE_ICON}
        {checking ? 'Updating…' : 'Update'}
      </button>
    </div>
  );
}

/** Along the foot of the top bar while an update is under way. */
export function UpdateProgress() {
  const checking = useStore((s) => s.checking);
  const progress = useStore((s) => s.progress);
  return checking && <Progress done={progress} label="Updating" />;
}
