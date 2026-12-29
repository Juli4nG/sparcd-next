import { useCallback, useEffect, useRef, useState } from 'react';
import { quietLink } from '@sparcd/auth-ui';
import { limited, newestFirst, type Session } from '@sparcd/bucket';
import { reason, setRemoved } from './gate';
import { dayOf, readPeople, type LabPeople } from './labPeople';
import { readUploads, type Upload } from './uploadList';
import { ConfirmDialog, Page, Problem, Search, Waiting, kicker, plural, smallButton } from './ui';

/** Packages read at once; each is three tables, the helpers' tags and the archived uploads. */
const LANES = 4;

type Row = Upload[] | 'failed';
type Open = { what: 'archive' | 'bring back'; upload: Upload };

const siteOf = (u: Upload) => u.deployment.locationName || u.deployment.locationID || u.deployment.deploymentID;
const dateOf = (u: Upload) => dayOf(u.deployment.deploymentID.slice(-10));
/** The day an upload was archived where the admin is: `at` is a moment, unlike an upload's date. */
const archivedOn = (at: string) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const filesOf = ({ photos, videos }: Upload) => (videos ? `${plural(photos - videos, 'photo')}, ${plural(videos, 'video')}` : plural(photos, 'photo'));

/** `onChange` hears that an upload was archived or brought back. */
export function Uploads({ session, onChange }: { session: Session; onChange: () => void }) {
  const [lab, setLab] = useState<LabPeople | null>(null);
  const [rows, setRows] = useState<Map<string, Row>>(new Map());
  const [failed, setFailed] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  /** The latest read; an older one's answers are dropped. */
  const run = useRef(0);

  const readRow = useCallback(async ({ buckets, species }: LabPeople, code: string) => {
    const mine = run.current;
    const bucket = buckets.get(code);
    const row = bucket ? await readUploads(code, bucket, species).catch(() => 'failed' as const) : 'failed';
    if (mine === run.current) setRows((all) => new Map(all).set(code, row));
  }, []);

  const load = useCallback(async () => {
    const mine = ++run.current;
    setFailed(null);
    setLab(null);
    setRows(new Map());
    try {
      const read = await readPeople(session);
      if (mine !== run.current) return;
      setLab(read);
      await limited(read.people, LANES, (p) => readRow(read, p.code));
    } catch (err) {
      if (mine === run.current) setFailed(reason(err));
    }
  }, [session, readRow]);

  useEffect(() => {
    void load();
    return () => void run.current++;
  }, [load]);

  const nameOf = (code: string) => lab?.people.find((p) => p.code === code)?.name ?? code;
  const all = [...rows.values()].flatMap((r) => (r === 'failed' ? [] : r)).sort((a, b) => newestFirst(a.deployment, b.deployment));
  const unread = lab?.people.filter((p) => rows.get(p.code) === 'failed') ?? [];
  const q = query.trim().toLowerCase();
  const shown = all.filter((u) => [siteOf(u), u.deployment.locationID, nameOf(u.code), u.code, dateOf(u), u.deployment.deploymentID].join('\n').toLowerCase().includes(q));
  const current = shown.filter((u) => !u.removal);
  const archived = shown.filter((u) => u.removal);
  const archivedCount = all.filter((u) => u.removal).length;

  const summary = () => {
    if (!lab) return '';
    const loading = lab.people.length - rows.size;
    return [
      plural(all.length - archivedCount, 'upload'),
      archivedCount && `${archivedCount.toLocaleString()} archived`,
      loading && `${plural(loading, 'person', 'people')} still loading`,
    ]
      .filter(Boolean)
      .join(' · ');
  };

  const change = (u: Upload, out: boolean) => async () => {
    await setRemoved(session, u.code, u.deployment.deploymentID, out);
    onChange();
    if (lab) await readRow(lab, u.code);
  };

  const row = (u: Upload) => {
    const what = `${siteOf(u)}, ${dateOf(u)}, by ${nameOf(u.code)}`;
    return (
      <li key={`${u.code}/${u.deployment.deploymentID}`} data-testid="upload-row" className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className={`truncate text-body font-[600] ${u.removal ? 'text-inkSoft' : 'text-ink'}`}>
            {siteOf(u)} · {dateOf(u)}
          </p>
          <p className="truncate text-detail text-inkSoft">
            {nameOf(u.code)}
            {u.removal && ` · Archived by ${nameOf(u.removal.by)} on ${archivedOn(u.removal.at)}`}
          </p>
        </div>
        <span className="text-detail text-ink tabular-nums">
          {filesOf(u)} · {u.tagged.toLocaleString()} tagged
        </span>
        <div className="max-sm:w-full flex justify-end sm:w-32">
          {u.removal ? (
            <button aria-label={`Bring back ${what}`} onClick={() => setOpen({ what: 'bring back', upload: u })} className={smallButton}>
              Bring back
            </button>
          ) : u.uploading ? (
            <span className="h-10 inline-flex items-center text-detail text-inkSoft">Still uploading</span>
          ) : (
            <button aria-label={`Archive ${what}`} onClick={() => setOpen({ what: 'archive', upload: u })} className={smallButton}>
              Archive
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <Page
      title="Uploads"
      summary={summary()}
      action={
        <button onClick={load} disabled={!lab && !failed} className={smallButton}>
          Refresh
        </button>
      }
    >
      {!lab ? (
        <Waiting failed={failed} />
      ) : (
        <>
          {unread.length > 0 && (
            <Problem>
              {`Couldn't load the uploads of ${unread.map((p) => p.name).join(', ')}. `}
              <button
                onClick={() => {
                  setRows((r) => new Map([...r].filter(([code]) => !unread.some((p) => p.code === code))));
                  for (const p of unread) void readRow(lab, p.code);
                }}
                className={quietLink}
              >
                Try again
              </button>
            </Problem>
          )}
          <Search label="Find an upload by site, person or date" query={query} onQuery={setQuery} />
          {!current.length && rows.size === lab.people.length && <p className="text-body text-inkSoft">{q ? 'No uploads match.' : 'No uploads yet.'}</p>}
          {!!current.length && <ul className="bg-panel border border-rule divide-y divide-rule">{current.map(row)}</ul>}
          {!!archived.length && (
            <section aria-label="Archived uploads" className="flex flex-col gap-2">
              <h2 className={kicker}>Archived: hidden from everyone, nothing deleted</h2>
              <ul className="bg-panel border border-rule divide-y divide-rule">{archived.map(row)}</ul>
            </section>
          )}
        </>
      )}

      {open?.what === 'archive' && (
        <ConfirmDialog title="Archive this upload?" yes="Archive" onYes={change(open.upload, true)} onClose={() => setOpen(null)}>
          <p>
            <strong>
              {siteOf(open.upload)}, {dateOf(open.upload)}
            </strong>
            , uploaded by {nameOf(open.upload.code)}: {filesOf(open.upload)}, {open.upload.tagged.toLocaleString()} tagged.
          </p>
          <p>It goes from the Uploader, the Tagger, the Explorer and the Overview, for everyone. Its photos and tags stay stored, and you can bring it back here.</p>
        </ConfirmDialog>
      )}
      {open?.what === 'bring back' && (
        <ConfirmDialog title="Bring back this upload?" yes="Bring back" onYes={change(open.upload, false)} onClose={() => setOpen(null)}>
          <p>
            <strong>
              {siteOf(open.upload)}, {dateOf(open.upload)}
            </strong>
            , uploaded by {nameOf(open.upload.code)}, shows again in the Uploader, the Tagger, the Explorer and the Overview.
          </p>
        </ConfirmDialog>
      )}
    </Page>
  );
}
