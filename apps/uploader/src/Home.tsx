import { useEffect, useState } from 'react';
import { PawTrail, TAG_URL, focusRing } from '@sparcd/auth-ui';
import type { Deployment, Session } from '@sparcd/bucket';
import { rangeOf } from './cardLine';
import { readUploads, type Counts } from './uploads';

const tagHref = (d: Deployment) => `${TAG_URL}#card=${encodeURIComponent(d.deploymentID)}`;
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
/** "30 photos", "2 videos", or "32 photos and videos". */
const filesLine = ({ files, videos }: Counts) => (!videos ? plural(files, 'photo') : videos === files ? plural(files, 'video') : `${files.toLocaleString()} photos and videos`);

// Date, site, photos, progress, the way in: the Tagger's Home table. Below 640px a row folds into two lines.
const COLUMNS = 'sm:grid-cols-[6.5rem_minmax(0,1fr)_6rem_9.5rem_4rem] sm:gap-x-6';

/** The list shows once deployments.csv is in; the counts follow. */
export function Home({ session }: { session: Session }) {
  const [uploads, setUploads] = useState<Deployment[] | null>(null);
  const [counts, setCounts] = useState<Map<string, Counts> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const read = readUploads(session.bucket);
    read.uploads.then(setUploads, () => {});
    read.counts.then(setCounts, () => setFailed(true));
  }, [session]);

  const total = counts && [...counts.values()].reduce((t, c) => ({ files: t.files + c.files, videos: t.videos + c.videos, tagged: t.tagged + c.tagged }), { files: 0, videos: 0, tagged: 0 });
  const summary = !uploads
    ? ''
    : !uploads.length
      ? 'No uploads yet.'
      : [plural(uploads.length, 'upload'), total && `${filesLine(total)}, ${total.tagged.toLocaleString()} tagged`].filter(Boolean).join(' · ');

  return (
    <main className="relative h-full overflow-y-auto">
      <div className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8 flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <h1 className="font-display text-title leading-tight font-[600] text-ink">Uploads</h1>
            <p className="min-h-6 text-body text-inkSoft" data-testid="summary">
              {summary}
            </p>
          </div>
          <a
            href="#send"
            className={`shrink-0 h-10 px-4 inline-flex items-center bg-ink text-paper border border-ink text-body font-[600] hover:opacity-90 ${focusRing}`}
          >
            Upload photos
          </a>
        </div>

        {failed ? (
          <p role="alert" className="text-body text-warn">
            We couldn't load your uploads. Check your internet connection, then reload the page.
          </p>
        ) : (
          !uploads && (
            <div role="status" className="grid justify-items-center gap-4 py-10">
              <PawTrail />
              <p className="text-body text-inkSoft">Loading…</p>
            </div>
          )
        )}
        {!!uploads?.length && (
          <div className="bg-panel border border-rule">
            <div aria-hidden className={`max-sm:hidden grid ${COLUMNS} px-4 py-2 border-b border-rule text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft`}>
              <span>Date</span>
              <span>Site</span>
              <span className="text-right">{total?.videos ? 'Photos and videos' : 'Photos'}</span>
              <span>Progress</span>
            </div>
            <ul className="divide-y divide-rule">
              {uploads.map((d) => (
                <li key={d.deploymentID} data-testid="upload-row">
                  <Row upload={d} counts={counts?.get(d.deploymentID)} failed={failed} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </main>
  );
}

function Row({ upload: d, counts: c, failed }: { upload: Deployment; counts: Counts | undefined; failed: boolean }) {
  const range = rangeOf(d.deploymentGroups);
  const count = (n: 'files' | 'tagged') => (c ? c[n].toLocaleString() : failed ? '' : '…');
  const left = c && c.files - c.tagged;
  return (
    <a
      href={tagHref(d)}
      className={`group grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 items-center px-4 py-3 ${COLUMNS} hover:bg-panelHover ${focusRing}`}
    >
      <span className="max-sm:col-start-2 max-sm:row-start-1 font-mono text-detail text-ink tabular-nums">{d.deploymentID.slice(-10)}</span>
      <span className="min-w-0 max-sm:contents">
        <span className="max-sm:col-start-1 max-sm:row-start-1 block truncate text-body font-[600] text-ink">{d.locationName || d.locationID}</span>
        <span className="max-sm:col-start-1 max-sm:row-start-2 block truncate text-small text-inkSoft">
          {range}
          {range && d.locationID && ' · '}
          <span className="font-mono">{d.locationID}</span>
        </span>
      </span>
      <span className="max-sm:hidden text-right text-detail text-ink tabular-nums">
        {count('files')}
        <span className="sr-only"> {c?.videos ? 'photos and videos' : 'photos'}</span>
      </span>
      {/* As the Tagger's list shows it. */}
      <span className="max-sm:col-start-2 max-sm:row-start-2 flex flex-col gap-1 max-sm:items-end">
        <span className={`text-detail tabular-nums whitespace-nowrap ${left === 0 && c?.files ? 'text-ok' : 'text-ink'}`}>
          {!c || c.files === 0 ? (
            c ? 'No photos' : count('tagged')
          ) : (
            <>
              <span className="sm:hidden">{left ? `${left.toLocaleString()} of ${count('files')} left` : `${count('files')} of ${count('files')} done`}</span>
              <span className="max-sm:hidden">{left ? `${left.toLocaleString()} left` : 'Done'}</span>
            </>
          )}
        </span>
        {c && c.files > 0 && (
          <span aria-hidden className="max-sm:hidden block h-1 w-full max-w-[8rem] bg-ruleSoft">
            <span className="block h-full bg-ok" style={{ width: `${(c.tagged / c.files) * 100}%` }} />
          </span>
        )}
      </span>
      <span className="max-sm:hidden text-right text-body text-accent whitespace-nowrap group-hover:underline underline-offset-4">Tag →</span>
    </a>
  );
}
