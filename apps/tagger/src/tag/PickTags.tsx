import type { Species } from '@sparcd/bucket';
import { Dialog, bigPrimary, bigSecondary } from '@sparcd/auth-ui';
import type { Card } from '../data/card';
import type { Conflict } from '../data/draft';
import { speciesKey, type PhotoTag } from '../data/tags';
import { Thumb } from './Photo';

/** Asked as an upload opens, when photos tagged here but never saved have been tagged elsewhere since. One answer for all of them. */
export function PickTags({ card, species, conflicts, onPick }: { card: Card; species: Species[]; conflicts: Conflict[]; onPick: (keep: 'saved' | 'here') => void }) {
  const names = new Map(species.map((s) => [speciesKey(s), s.name]));
  const list = (tags: PhotoTag[]) =>
    tags.map((t) => `${names.get(t.key) ?? (t.scientificName || (t.observationType === 'blank' ? 'Blank' : 'Unknown'))}${t.count > 1 ? ` ×${t.count}` : ''}`).join(', ') || 'No tags';
  const n = conflicts.length;
  const title = 'Which tags are right?';
  return (
    <Dialog label={title} onClose={() => {}}>
      <h2 className="border-b border-rule px-5 py-4 font-display text-body font-[600] text-ink">{title}</h2>
      <div className="flex flex-col gap-5 px-5 py-5">
        <p className="text-body text-ink">
          {n === 1 ? 'A photo you tagged on this computer never saved, and its tags have' : `${n.toLocaleString()} photos you tagged on this computer never saved, and their tags have`} been changed somewhere else since.
        </p>
        <ul className="max-h-[40dvh] overflow-y-auto border border-rule bg-panel divide-y divide-ruleSoft">
          {conflicts.map((c) => {
            const at = card.photos.findIndex((p) => p.mediaID === c.id) + 1;
            return (
              <li key={c.id} className="flex items-start gap-4 px-3 py-3">
                <div className="w-28 shrink-0">
                  <Thumb card={card} mediaID={c.id} alt={`Photo ${at}`} />
                </div>
                <dl className="min-w-0 grid gap-1 text-body text-ink">
                  <dt className="text-small text-inkSoft">Saved</dt>
                  <dd>{list(c.saved)}</dd>
                  <dt className="mt-1 text-small text-inkSoft">On this computer</dt>
                  <dd>{list(c.here)}</dd>
                </dl>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <button data-autofocus onClick={() => onPick('saved')} className={bigPrimary}>
            Keep the saved tags
          </button>
          <button onClick={() => onPick('here')} className={bigSecondary}>
            Use this computer's
          </button>
        </div>
      </div>
    </Dialog>
  );
}
