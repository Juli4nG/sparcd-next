import { useCallback, useEffect, useRef, useState } from 'react';
import { quietLink } from '@sparcd/auth-ui';
import { limited, parseSpecies, readLab, type Bucket, type Session, type Species } from '@sparcd/bucket';
import { listPeople, reason, type Person } from './gate';
import { percent, readNumbers, totalOf, type Numbers } from './numbers';
import { Page, Waiting, kicker, plural, smallButton } from './ui';

/** Packages read at once; each is three tables and the helpers' tags. */
const LANES = 4;

type Row = Numbers | 'failed';
type Lab = { people: Person[]; buckets: Map<string, Bucket>; species: Species[] };

const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayOf = (iso: string) => (iso ? day.format(new Date(`${iso}T00:00:00Z`)) : '–');

async function readPeople(session: Session): Promise<Lab> {
  const [people, lab, species] = await Promise.all([listPeople(session), readLab(session), session.settings.getText('species.json')]);
  return {
    people,
    buckets: new Map([[session.code, session.bucket], ...lab.people.map((p): [string, Bucket] => [p.code, p.bucket])]),
    species: species === null ? [] : parseSpecies(species),
  };
}

const COLUMNS = 'sm:grid-cols-[minmax(0,1fr)_5rem_5rem_6rem_9rem_7.5rem] sm:gap-x-4';

export function Overview({ session }: { session: Session }) {
  const [lab, setLab] = useState<Lab | null>(null);
  const [rows, setRows] = useState<Map<string, Row>>(new Map());
  const [failed, setFailed] = useState<string | null>(null);
  /** The latest read; an older one's answers are dropped. */
  const run = useRef(0);

  const readRow = useCallback(async ({ buckets, species }: Lab, code: string) => {
    const mine = run.current;
    const bucket = buckets.get(code);
    const row = bucket ? await readNumbers(bucket, species).catch(() => 'failed' as const) : 'failed';
    if (mine === run.current) setRows((all) => new Map(all).set(code, row));
  }, []);

  const retry = (read: Lab, code: string) => {
    setRows((all) => new Map([...all].filter(([c]) => c !== code)));
    void readRow(read, code);
  };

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

  const read = [...rows.values()].filter((r): r is Numbers => r !== 'failed');
  const total = totalOf(read);
  const summary = () => {
    if (!lab) return '';
    const loading = lab.people.length - rows.size;
    const lost = rows.size - read.length;
    return [plural(lab.people.length, 'person', 'people'), loading && `${loading} still loading`, lost && `${lost} not loaded, so the totals are too low`].filter(Boolean).join(' · ');
  };
  const photosWord = total.videos ? 'Photos and videos' : 'Photos';
  return (
    <Page
      title="Overview"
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
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px bg-rule border border-rule">
            {(
              [
                ['Uploads', total.uploads.toLocaleString(), ''],
                [photosWord, total.photos.toLocaleString(), ''],
                ['Tagged', total.tagged.toLocaleString(), percent(total)],
                ['Last upload', dayOf(total.last), ''],
              ] as const
            ).map(([label, value, extra]) => (
              <div key={label} className="bg-panel px-4 py-3 flex flex-col gap-1">
                <dt className={kicker}>{label}</dt>
                <dd className="font-display text-heading font-[600] text-ink tabular-nums leading-tight">
                  {value} {extra && <span className="text-body text-inkSoft">{extra}</span>}
                </dd>
              </div>
            ))}
          </dl>
          <div className="bg-panel border border-rule">
            <div aria-hidden className={`max-sm:hidden grid ${COLUMNS} px-4 py-2 border-b border-rule ${kicker}`}>
              <span>Person</span>
              <span>Status</span>
              <span className="text-right">Uploads</span>
              <span className="text-right">{total.videos ? 'Files' : 'Photos'}</span>
              <span className="text-right">Tagged</span>
              <span className="text-right">Last upload</span>
            </div>
            <ul className="divide-y divide-rule">
              {lab.people.map((p) => (
                <li key={p.code} data-testid="person-row">
                  <PersonRow person={p} row={rows.get(p.code)} onRetry={() => retry(lab, p.code)} />
                </li>
              ))}
            </ul>
          </div>
          <p className="text-small text-inkSoft">Tagged counts tags by the owner and by anyone who helped. The last upload is the date the uploader gave it.</p>
        </>
      )}
    </Page>
  );
}

function PersonRow({ person: p, row, onRetry }: { person: Person; row: Row | undefined; onRetry: () => void }) {
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 items-center px-4 py-3 ${COLUMNS}`}>
      <span className="min-w-0">
        <span className="block truncate text-body font-[600] text-ink">{p.name}</span>
        <span className="block truncate font-mono text-small text-inkSoft">{p.code}</span>
      </span>
      <span className={`text-detail ${p.status === 'paused' ? 'text-warn' : 'text-inkSoft'}`}>{p.status === 'paused' ? 'Paused' : 'Active'}</span>
      {!row ? (
        <span className="col-span-2 sm:col-span-4 sm:text-right text-detail text-inkSoft">Loading…</span>
      ) : row === 'failed' ? (
        <span className="col-span-2 sm:col-span-4 sm:text-right text-detail text-warn">
          Couldn't be loaded.{' '}
          <button onClick={onRetry} className={quietLink}>
            Try again
          </button>
        </span>
      ) : !row.uploads ? (
        <span className="col-span-2 sm:col-span-4 sm:text-right text-detail text-inkSoft">No uploads yet</span>
      ) : (
        <>
          <span className="sm:hidden col-span-2 text-detail text-ink tabular-nums">
            {plural(row.uploads, 'upload')} · {row.tagged.toLocaleString()} of {row.photos.toLocaleString()} tagged{row.photos > 0 && ` (${percent(row)})`} · <span className="whitespace-nowrap">{dayOf(row.last)}</span>
          </span>
          <Cell label="uploads">{row.uploads.toLocaleString()}</Cell>
          <Cell label={row.videos ? 'photos and videos' : 'photos'}>{row.photos.toLocaleString()}</Cell>
          <Cell label="tagged">
            {row.tagged.toLocaleString()} <span className="inline-block w-12 text-inkSoft">{percent(row)}</span>
          </Cell>
          <Cell label="last upload">{dayOf(row.last)}</Cell>
        </>
      )}
    </div>
  );
}

const Cell = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <span className="max-sm:hidden text-right text-detail text-ink tabular-nums">
    {children}
    <span className="sr-only"> {label}</span>
  </span>
);
