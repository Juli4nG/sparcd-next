import { useEffect, useState } from 'react';
import { PawTrail, TAG_URL, bigPrimary, focusRing } from '@sparcd/auth-ui';
import { newestFirst, uploadDay, uploadingCount, type Deployment, type LabMember, type Session } from '@sparcd/bucket';
import { rangeOf } from './cardLine';
import type { LabUploads } from './lab';
import { readUploads, type Counts } from './uploads';

type List = 'mine' | 'everyone';
const LISTS: { id: List; label: string }[] = [
  { id: 'mine', label: 'My uploads' },
  { id: 'everyone', label: "Everyone's" },
];

/** One row: the person's own upload, whose counts may still be on the way, or someone else's with `by` and `mine` set. */
type Item = { deployment: Deployment; counts?: Counts; by?: LabMember; mine?: number; taggable?: boolean };

const tagHref = ({ deployment: d, by }: Item) =>
  `${TAG_URL}#${by ? `lab=${encodeURIComponent(by.code)}/${encodeURIComponent(d.deploymentID)}` : `card=${encodeURIComponent(d.deploymentID)}`}`;
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
/** "30 photos", "2 videos", or "32 photos and videos". */
const filesLine = ({ files, videos }: Counts) => (!videos ? plural(files, 'photo') : videos === files ? plural(files, 'video') : `${files.toLocaleString()} photos and videos`);
const names = new Intl.ListFormat('en');

/** As the Tagger lists them: newest first, the person's own first on the same day. */
const inOrder = (items: Item[]) =>
  items.sort((a, b) => uploadDay(b.deployment).localeCompare(uploadDay(a.deployment)) || Number(!!a.by) - Number(!!b.by) || newestFirst(a.deployment, b.deployment));

// Date, site, [who uploaded,] photos, progress, the way in: the Tagger's Home table. Below 640px a row folds into two lines.
const COLUMNS = {
  mine: 'sm:grid-cols-[6.5rem_minmax(0,1fr)_6rem_9.5rem_4rem] sm:gap-x-6',
  everyone: 'sm:grid-cols-[6.5rem_minmax(0,1fr)_7rem_6rem_9.5rem_4rem] sm:gap-x-6',
};

/**
 * Always opens on My uploads. The list shows once deployments.csv is in; the counts follow. Everyone's waits for `lab`, the
 * lab's uploads as read once for the page.
 */
export function Home({ session, lab: reading }: { session: Session; lab: Promise<LabUploads> }) {
  const [list, setList] = useState<List>('mine');
  const [uploads, setUploads] = useState<Deployment[] | null>(null);
  const [counts, setCounts] = useState<Map<string, Counts> | null>(null);
  const [failed, setFailed] = useState(false);
  const [lab, setLab] = useState<LabUploads | 'failed' | null>(null);

  useEffect(() => {
    const read = readUploads(session.bucket);
    read.uploads.then(setUploads, () => {});
    read.counts.then(setCounts, () => setFailed(true));
  }, [session]);
  useEffect(() => void reading.then(setLab, () => setLab('failed')), [reading]);

  const mine: Item[] | null = uploads && uploads.map((d) => ({ deployment: d, counts: counts?.get(d.deploymentID) }));
  const everyone = mine && lab ? inOrder([...mine, ...(lab === 'failed' ? [] : lab.uploads)]) : null;
  const items = list === 'mine' ? mine : everyone;
  const missing = lab === 'failed' ? ['the lab'] : (lab?.failed.map((p) => p.name) ?? []);

  const known = items?.flatMap((i) => (i.counts ? [i.counts] : [])) ?? [];
  const total = !!items && known.length === items.length && known.reduce((t, c) => ({ files: t.files + c.files, videos: t.videos + c.videos, tagged: t.tagged + c.tagged }), { files: 0, videos: 0, tagged: 0 });
  const summary = !items
    ? ''
    : !items.length
      ? list === 'mine'
        ? "You haven't uploaded any photos yet"
        : 'No uploads yet.'
      : [list === 'mine' ? plural(items.length, 'upload') : `${plural(items.length, 'upload')} from the lab`, total && `${filesLine(total)}, ${total.tagged.toLocaleString()} tagged`]
          .filter(Boolean)
          .join(' · ');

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
          {/* With no uploads of their own, the button sits in the empty list instead. */}
          {!(list === 'mine' && uploads?.length === 0) && (
            <a
              href="#send"
              className={`shrink-0 h-10 px-4 inline-flex items-center bg-ink text-paper border border-ink text-body font-[600] hover:opacity-90 ${focusRing}`}
            >
              Upload photos
            </a>
          )}
        </div>

        <Lists list={list} counts={{ mine: mine?.length, everyone: everyone?.length }} onPick={setList} />

        {failed && (
          <p role="alert" className="text-body text-warn">
            We couldn't load your uploads. Check your internet connection, then reload the page.
          </p>
        )}
        {!items ? (
          !failed && (
            <div role="status" className="grid justify-items-center gap-4 py-10">
              <PawTrail />
              <p className="text-body text-inkSoft">Loading…</p>
            </div>
          )
        ) : !items.length ? (
          list === 'mine' && <NoUploads onEveryone={() => setList('everyone')} />
        ) : (
          <div className="bg-panel border border-rule">
            <div aria-hidden className={`max-sm:hidden grid ${COLUMNS[list]} px-4 py-2 border-b border-rule text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft`}>
              <span>Date</span>
              <span>Site</span>
              {list === 'everyone' && <span>Uploaded by</span>}
              <span className="text-right">{total && total.videos ? 'Photos and videos' : 'Photos'}</span>
              <span>Progress</span>
            </div>
            <ul className="divide-y divide-rule">
              {items.map((i) => (
                <li key={tagHref(i)} data-testid={i.by ? 'lab-row' : 'upload-row'}>
                  <Row item={i} columns={list} failed={failed} admin={session.admin} />
                </li>
              ))}
            </ul>
          </div>
        )}

        {list === 'everyone' && missing.length > 0 && (
          <p role="alert" className="text-body text-warn">
            We couldn't load {names.format(missing.map((name) => `${name}'s`))} uploads. Check your internet connection, then reload the page.
          </p>
        )}
      </div>
    </main>
  );
}

/** My uploads, then Everyone's: the same two, in the same place, as in the Tagger. */
function Lists({ list, counts, onPick }: { list: List; counts: Record<List, number | undefined>; onPick: (l: List) => void }) {
  return (
    <div role="group" aria-label="Whose uploads" className="flex gap-8 border-b border-rule">
      {LISTS.map((l) => (
        <button
          key={l.id}
          onClick={() => onPick(l.id)}
          aria-pressed={list === l.id}
          className={`relative -mb-px min-h-11 pt-1 pb-3 inline-flex items-baseline gap-2 text-lead font-[600] whitespace-nowrap ${list === l.id ? 'text-ink' : 'text-inkSoft hover:text-ink'} ${focusRing}`}
        >
          {l.label}{' '}
          {counts[l.id] !== undefined && <span className="text-body font-[400] tabular-nums">({counts[l.id]!.toLocaleString()})</span>}
          {list === l.id && <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-ink" />}
        </button>
      ))}
    </div>
  );
}

/** My uploads for someone who hasn't uploaded yet: one way in. */
function NoUploads({ onEveryone }: { onEveryone: () => void }) {
  return (
    <section aria-labelledby="no-uploads" className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center bg-panel border border-rule px-6 py-8 sm:px-10 sm:py-10">
      <div className="flex flex-col gap-2">
        <h2 id="no-uploads" className="font-display text-heading font-[600] text-ink">
          Your uploads will be listed here
        </h2>
        <p className="max-w-[35rem] text-lead text-inkSoft">
          When you bring back a camera's photos, upload them here. To see what others in the lab have uploaded, open{' '}
          <button onClick={onEveryone} className={`text-accent underline underline-offset-4 ${focusRing}`}>
            Everyone's
          </button>
          .
        </p>
      </div>
      <a href="#send" className={bigPrimary}>
        Upload photos
      </a>
    </section>
  );
}

function Row({ item, columns, failed, admin }: { item: Item; columns: List; failed: boolean; admin: boolean }) {
  const { deployment: d, counts: c, by } = item;
  const range = rangeOf(d.deploymentGroups);
  const count = (n: 'files' | 'tagged') => (c ? c[n].toLocaleString() : failed ? '' : '…');
  const left = c && c.files - c.tagged;
  const everyone = columns === 'everyone';
  // An upload whose run hasn't finished, as its uploader and admins see it.
  const expected = !by || admin ? uploadingCount(d) : undefined;
  const soFar = c && expected !== undefined && (
    <>
      <span className="whitespace-nowrap">
        {c.files.toLocaleString()} of {expected.toLocaleString()}
      </span>{' '}
      uploaded
    </>
  );
  // Someone else's upload that's all tagged, none of it by this person, has nothing to open in the Tagger, nor has one they may not tag.
  const opens = !by || (!!item.taggable && (!!left || !!item.mine));
  const cells = (
    <>
      <span className="max-sm:col-start-2 max-sm:row-start-1 font-mono text-detail text-ink tabular-nums">{d.deploymentID.slice(-10)}</span>
      <span className="min-w-0 max-sm:contents">
        <span className="max-sm:col-start-1 max-sm:row-start-1 block truncate text-body font-[600] text-ink">{d.locationName || d.locationID}</span>
        <span className="max-sm:col-start-1 max-sm:row-start-2 block truncate text-small text-inkSoft">
          {range}
          {range && d.locationID && ' · '}
          <span className="font-mono">{d.locationID}</span>
        </span>
        {everyone && <span className="sm:hidden max-sm:col-span-2 max-sm:row-start-3 block truncate text-small text-ink">Uploaded by {by ? by.name : 'you'}</span>}
        {!!item.mine && (
          <span className="max-sm:col-span-2 max-sm:row-start-4 block truncate text-small font-[600] text-ink">You tagged {item.mine.toLocaleString()} here</span>
        )}
        {soFar && <span className="sm:hidden max-sm:col-span-2 block text-small text-warn tabular-nums">{soFar}</span>}
      </span>
      {everyone && <span className={`max-sm:hidden truncate text-body text-ink ${by ? '' : 'font-[600]'}`}>{by ? by.name : 'You'}</span>}
      {soFar ? (
        <span className="max-sm:hidden text-right text-detail text-warn tabular-nums">{soFar}</span>
      ) : (
        <span className="max-sm:hidden text-right text-detail text-ink tabular-nums">
          {count('files')}
          <span className="sr-only"> {c?.videos ? 'photos and videos' : 'photos'}</span>
        </span>
      )}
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
      {opens && <span className="max-sm:hidden text-right text-body text-accent whitespace-nowrap group-hover:underline underline-offset-4">Tag →</span>}
    </>
  );
  const layout = `grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 items-center px-4 py-3 ${COLUMNS[columns]}`;
  return opens ? (
    <a href={tagHref(item)} className={`group ${layout} hover:bg-panelHover ${focusRing}`}>
      {cells}
    </a>
  ) : (
    <div className={layout}>{cells}</div>
  );
}
