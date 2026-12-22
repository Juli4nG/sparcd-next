import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { VideoPlayer } from '@sparcd/auth-ui';
import { formatTimestamp24, photoAt, type Model } from '@/data';
import { downloadName, isCrossOrigin, saveFrom } from '@/lib/download';
import { fmtN, formatPosition } from '@/lib/format';
import { keepLink, originalOf, thumbJob, useOriginal, useThumb, viewJob } from '@/lib/thumbs';
import { isOldPhotoKey } from '@/old/state';
import { useStore } from '@/store';
import { DOWNLOAD_ICON } from './icons';

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
/** The video's seek bar takes the arrows. */
const onSeekBar = (t: EventTarget | null) => t instanceof Element && !!t.closest('[role=slider]');

/**
 * One photo over the page, which stays where it was underneath. Prev and next
 * (and ← →) walk the photos in view in their current order; Close or Esc hands
 * focus back to what opened it.
 */
export function PhotoDetail({
  model,
  order,
  index,
  onIndex,
  onClose,
}: {
  model: Model;
  order: number[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const display = useStore((s) => s.display);
  const card = useRef<HTMLDivElement>(null);
  const prev = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const i = order[index];
  const photo = photoAt(model, i);
  const site = model.sites[photo.site];
  // The thumbnail shows at once, ahead of every grid tile; the larger view replaces it once it arrives.
  const { thumb, failed } = useThumb(photo.video ? null : thumbJob(model, i), -2);
  const { thumb: view } = useThumb(photo.video ? null : viewJob(model, i), -1);
  // A link that outlives the panel's first minutes: Open full size, Download and the video, and an old photo's larger view.
  const key = originalOf(model, i);
  const { url: link, failed: gone } = useOriginal(key);
  const full = isOldPhotoKey(key) ? link : (view?.url ?? null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const showToast = useStore((s) => s.showToast);
  const name = downloadName(photo);
  const saveLabel = photo.video ? 'Download video' : 'Download photo';
  // Files being fetched to save, by stored key, when they can't be saved straight from their origin. By key,
  // so stepping away and back, or a link signed anew meanwhile, doesn't save the same file twice.
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const download = (e: MouseEvent) => {
    const url = link!;
    if (!isCrossOrigin(url)) return;
    e.preventDefault();
    if (saving.has(key)) return;
    const what = key;
    setSaving((s) => new Set(s).add(what));
    saveFrom(url, name)
      .catch(() => showToast(photo.video ? 'This video could not be downloaded' : 'This photo could not be downloaded'))
      .finally(() =>
        setSaving((s) => {
          const left = new Set(s);
          left.delete(what);
          return left;
        }),
      );
  };

  const step = (d: number) => onIndex((index + d + order.length) % order.length);
  const stepRef = useRef(step);
  stepRef.current = step;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // The page keeps its place but doesn't scroll behind the panel.
  useLayoutEffect(() => {
    const html = document.documentElement;
    const before = html.style.overflow;
    html.style.overflow = 'hidden';
    next.current?.focus();
    return () => {
      html.style.overflow = before;
    };
  }, []);

  useEffect(() => {
    // The video goes with its photo, and focus on its controls would fall out of the panel with it.
    const walk = (d: -1 | 1, from: EventTarget | null) => {
      if (from instanceof Element && from.closest('.detail-img')) (d < 0 ? prev : next).current?.focus();
      stepRef.current(d);
    };
    const onKey = (e: KeyboardEvent) => {
      // In full screen Esc leaves full screen, and another photo would take the video out of it.
      if (document.fullscreenElement) return;
      if (e.key === 'Escape') closeRef.current();
      else if (e.key === 'ArrowLeft' && !onSeekBar(e.target)) walk(-1, e.target);
      else if (e.key === 'ArrowRight' && !onSeekBar(e.target)) walk(1, e.target);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  // Tab stays inside the panel.
  const trap = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const items = [...card.current!.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const tags = photo.detections.map((d) => ({ species: model.detections.species[d], count: model.detections.count[d] }));
  const species = [...new Set(tags.map((t) => t.species))].map((s) => model.species[s]);
  const fields: [string, string][] = [
    ['Date and time', formatTimestamp24(photo.timestamp) || '—'],
    ['Count', tags.length ? tags.map((t) => `${fmtN(t.count)} ${model.species[t.species].name}`).join(', ') : '—'],
    [model.people[photo.person].old ? 'Collection' : 'Person', model.people[photo.person].name],
    ['Location', site.noLocation ? 'No location set' : site.name || '—'],
    ['Location ID', site.locationId || '—'],
    ...(site.range ? ([['Range', site.range]] as [string, string][]) : []),
    ['Coordinates', formatPosition(site.position, display)],
    ['Comments', photo.comments || '—'],
    ['Upload', model.uploads[photo.upload].id],
    ['File name', photo.fileName],
    ['Media type', photo.mimeType || '—'],
  ];

  return createPortal(
    <div
      className="detail"
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-title"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div ref={card} className="detail-card" onKeyDown={trap}>
        <div className="detail-img" data-photo={i}>
          {photo.video ? (
            <>
              {/* A link signed again while it plays keeps its place: the player carries on where it was. */}
              {link && <VideoPlayer key={key} src={link} label={`Video ${photo.fileName}`} />}
              {!link && isOldPhotoKey(key) && <span className="noprev">{gone ? 'This video could not be shown' : 'Loading…'}</span>}
            </>
          ) : (
            <>
              {thumb && <img className="under" src={thumb.url} alt="" />}
              {failed && !full && <span className="noprev">This photo could not be shown</span>}
              {full && (
                <img
                  key={full}
                  className={loaded === full ? 'full on' : 'full'}
                  src={full}
                  alt={`Photo ${photo.fileName}`}
                  onLoad={() => setLoaded(full)}
                />
              )}
            </>
          )}
          {photo.video && <span className="badge play">Video</span>}
        </div>
        <div className="detail-side">
          <div className="detail-nav">
            <button ref={prev} type="button" className="btn sm" aria-label="Previous photo" onClick={() => step(-1)}>
              ‹ Prev
            </button>
            <button ref={next} type="button" className="btn sm" aria-label="Next photo" onClick={() => step(1)}>
              Next ›
            </button>
            <span className="rowcount" aria-live="polite">
              {fmtN(index + 1)} of {fmtN(order.length)}
            </span>
            <span className="flex-1" />
            <button type="button" className="btn sm" onClick={onClose}>
              Close
            </button>
          </div>
          <div>
            <div className="taglabel">All tags on this photo</div>
            <h2 id="detail-title">{species.length ? species.map((s) => s.name).join(', ') : 'Untagged'}</h2>
            <div className="sci">{species.length ? species.map((s) => s.scientificName).filter(Boolean).join(', ') : 'Not tagged yet'}</div>
          </div>
          <dl className="fields">
            {fields.map(([k, v]) => (
              <div key={k} className="contents" data-field={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <div className="detail-acts">
            {link ? (
              <a className="btn sm" href={link} target="_blank" rel="noopener" onClick={() => keepLink(link)} onAuxClick={() => keepLink(link)}>
                Open full size
              </a>
            ) : (
              <span className="btn sm" aria-disabled="true">
                Open full size
              </span>
            )}
            {link ? (
              <a className="btn sm" href={link} download={name} aria-disabled={saving.has(key) || undefined} onClick={download}>
                {DOWNLOAD_ICON}
                {saveLabel}
              </a>
            ) : (
              <span className="btn sm" aria-disabled="true">
                {DOWNLOAD_ICON}
                {saveLabel}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
