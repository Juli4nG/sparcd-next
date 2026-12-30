import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { S3Error, deploymentId, parseLab, parseSites, readRemovals, readTable, removedUploads, type Lab, type Session, type Site } from '@sparcd/bucket';
import { Message, PawTrail, TAG_URL, useOnline, bigPrimary, bigSecondary, focusRing, quietLink } from '@sparcd/auth-ui';
import { cardLine, rangeOf } from './cardLine';
import { doneWords } from './done';
import { SeveralFolders, scanDrop, scanFileList, type CardFile } from './send/scan';
import { PhotoError, sendCard, type Details, type Outcome, type Progress } from './send/send';
import { daysAgo, folderOf, guessFromFolder } from './send/folder';
import { newPaceMemo, paceTick, type PaceMemo } from './send/pace';
import { newSiteId, ownSites, readSiteForm, splitPosition, type SiteForm } from './send/sites';
import { newStalls } from './send/stalls';
import { files, tally } from './send/words';
import type { ReadResult } from './workers/photo.worker';

type Step = 'card' | 'site' | 'newSite' | 'date' | 'notes' | 'send';

const longDay = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
/** "24 photos", or "22 photos and 2 videos" for a folder with videos. */
const counted = (names: string[]) => files(tally(names));
const namesOf = (card: CardFile[]) => card.map((c) => c.file.name);
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

type Deferred = { promise: Promise<Details>; resolve: (d: Details) => void };
const deferred = (): Deferred => {
  let resolve!: (d: Details) => void;
  const promise = new Promise<Details>((r) => (resolve = r));
  return { promise, resolve };
};

export function SendFlow({ session, onSending, onSignIn }: { session: Session; onSending: (on: boolean) => void; onSignIn: () => void }) {
  const [settings, setSettings] = useState<{ lab: Lab; sites: Site[]; own: Site[]; removed: ReadonlyMap<string, unknown> } | 'failed'>();
  const [step, setStep] = useState<Step>('card');
  const [guessDate, setGuessDate] = useState<string>();
  const [site, setSite] = useState<Site>();
  const [date, setDate] = useState(daysAgo(0));
  const [notes, setNotes] = useState('');
  const [finishing, setFinishing] = useState(false);
  const [card, setCard] = useState<CardFile[]>([]);
  const [started, setStarted] = useState(false);
  /** Each folder's upload waits on its own answers. */
  const [details, setDetails] = useState(deferred);
  const lab = settings && settings !== 'failed' ? settings.lab : undefined;
  const upload = useUpload(session, lab, card, started, details.promise);

  useEffect(() => {
    Promise.all([
      session.settings.getText('lab.json'),
      session.settings.getText('sites.csv'),
      readTable(session.bucket, 'deployments'),
      readRemovals(session.bucket),
    ]).then(
      ([lab, csv, deployments, removals]) => {
        const sites = parseSites(csv!);
        setSettings({ lab: parseLab(lab!), sites, own: ownSites(deployments, session.code, sites), removed: removedUploads(removals) });
      },
      () => setSettings('failed'),
    );
  }, [session]);
  // Once signed out or stopped nothing more uploads by itself, so leaving or logging out loses nothing.
  const busy = started && !upload.outcome && !upload.error?.signIn && !upload.stopped;
  useEffect(() => {
    onSending(busy);
  }, [busy, onSending]);
  useEffect(() => () => onSending(false), [onSending]);
  useWakeLock(busy);
  useLeaveWarning(busy);

  if (!settings) return <Message>Loading…</Message>;
  if (settings === 'failed') return <Message warn>We couldn't load the list of sites. Check your internet connection, then reload the page.</Message>;

  const folder = folderOf(card);
  const bar = <UploadBar upload={upload} card={card} onSignIn={onSignIn} />;

  if (step === 'card')
    return (
      <Screen back="#" question="Choose the folder of photos">
        <CardPicker
          card={card}
          onCard={(files) => {
            const guess = guessFromFolder(folderOf(files), [...settings.sites, ...settings.own]);
            setCard(files);
            // A new folder starts from its own guesses, not the last folder's answers.
            setSite(guess.site);
            setGuessDate(guess.date);
            setDate(guess.date ?? daysAgo(0));
            setNotes('');
          }}
          onNext={() => {
            setDetails(deferred());
            setStarted(true);
            setStep('site');
          }}
        />
      </Screen>
    );
  if (step === 'site')
    return (
      <Screen onBack={() => (setStarted(false), setStep('card'))} question="Where was the camera?" folder={folder} bar={bar}>
        <SitePicker
          sites={settings.sites}
          own={settings.own}
          chosen={site}
          onPick={(s) => (setSite(s), setStep('date'))}
          onAdd={settings.lab.volunteerSites === false ? undefined : () => setStep('newSite')}
        />
      </Screen>
    );
  if (step === 'newSite')
    return (
      <Screen onBack={() => setStep('site')} question="Add a new site" folder={folder} bar={bar}>
        <NewSiteForm
          code={session.code}
          taken={[...settings.sites, ...settings.own]}
          onPick={(s) => (setSite(s), setStep('date'))}
          onAdd={(s) => {
            setSettings({ ...settings, own: [...settings.own, s] });
            setSite(s);
            setStep('date');
          }}
        />
      </Screen>
    );
  if (step === 'date')
    return (
      <Screen onBack={() => setStep('site')} question="When were these photos collected?" folder={folder} bar={bar}>
        <DatePicker date={date} guess={guessDate} onPick={(d) => (setDate(d), setStep('notes'))} />
      </Screen>
    );
  const line = cardLine({ range: rangeOf(site!.deploymentGroups), name: site!.locationName, id: site!.locationID, count: counted(namesOf(card)), date });
  const deploymentID = deploymentId(site!.locationID, date);
  if (step === 'notes')
    return (
      <Screen onBack={() => setStep('date')} question="Anything to add?" folder={folder} bar={bar}>
        <div className="flex flex-col gap-5">
          <p className="text-lead text-ink">{line}</p>
          {/* Photos sent into an upload an admin archived would show nowhere. */}
          {settings.removed.has(deploymentID) ? (
            <p role="alert" className="text-lead text-warn">
              An admin archived your upload from {site!.locationName} on {longDay(date)}. Go back and choose another date, or ask an admin to
              bring that upload back.
            </p>
          ) : (
            <>
              <label className="flex flex-col gap-2 text-body text-inkSoft">
                Notes (you can leave this empty)
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  className={`w-full px-4 py-3 border-2 border-ink bg-panel text-lead text-ink ${focusRing}`}
                />
              </label>
              <div>
                <button
                  disabled={finishing}
                  onClick={async () => {
                    // An admin may have archived it since this page read the list. Unread, the upload goes on: nothing is lost either way.
                    setFinishing(true);
                    const removed = await readRemovals(session.bucket).then(removedUploads, () => null);
                    setFinishing(false);
                    if (removed?.has(deploymentID)) return setSettings({ ...settings, removed });
                    details.resolve({ site: site!, deploymentID, comments: notes.trim() });
                    setStep('send');
                  }}
                  className={`${bigPrimary} px-8`}
                >
                  Finish
                </button>
              </div>
            </>
          )}
        </div>
      </Screen>
    );
  if (upload.outcome)
    return (
      <Done
        outcome={upload.outcome}
        card={card}
        site={site!.locationName}
        line={(count) => cardLine({ range: rangeOf(site!.deploymentGroups), name: site!.locationName, id: site!.locationID, count, date })}
        onRetry={upload.retry}
      />
    );
  return (
    <Screen question="Uploading your photos" folder={folder}>
      <BigProgress upload={upload} card={card} line={line} onSignIn={onSignIn} />
    </Screen>
  );
}

/**
 * A step changes the screen under the keyboard, so focus moves to the new
 * heading, unless the step already put it in a field. Back stays on screen
 * between steps, so focus left on it moves too.
 */
function useFocusHeading(key: string) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!document.activeElement?.matches('input, textarea, select')) heading.current?.focus();
  }, [key]);
  return heading;
}

function Screen({ question, back, onBack, folder, bar, children }: { question: string; back?: string; onBack?: () => void; folder?: string; bar?: ReactNode; children: ReactNode }) {
  const heading = useFocusHeading(question);
  return (
    <main className="relative h-full overflow-y-auto">
      <div className="max-w-[760px] mx-auto px-6 pt-6 pb-10">
        <div className="h-12 mb-4 flex items-center justify-between gap-4">
          {back !== undefined && (
            <a href={back} className={quietLink}>
              ← Back
            </a>
          )}
          {onBack && (
            <button onClick={onBack} className={quietLink}>
              ← Back
            </button>
          )}
          {folder && (
            <span className="ml-auto min-w-0 truncate text-detail text-inkSoft" data-testid="folder">
              Folder: <span className="font-mono text-detail text-ink">{folder}</span>
            </span>
          )}
        </div>
        {bar}
        <h1 ref={heading} tabIndex={-1} className="font-display text-title leading-tight font-[600] text-ink mb-6 outline-none">
          {question}
        </h1>
        {children}
      </div>
    </main>
  );
}

/** A double-click's second click lands on the next question, and isn't an answer to it. A key press counts no clicks. */
const firstClick = (e: MouseEvent) => e.detail < 2;

function SitePicker({ sites, own, chosen, onPick, onAdd }: { sites: Site[]; own: Site[]; chosen?: Site; onPick: (s: Site) => void; onAdd?: () => void }) {
  const [query, setQuery] = useState('');
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const mine = new Set(own.map((s) => s.locationID));
  const shown = [...sites, ...own]
    .filter((s) => words.every((w) => `${s.locationName} ${s.locationID}`.toLowerCase().includes(w)))
    .sort((a, b) => Number(b.locationID === chosen?.locationID) - Number(a.locationID === chosen?.locationID) || a.locationName.localeCompare(b.locationName));
  return (
    <div className="flex flex-col gap-4">
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && shown.length === 1 && onPick(shown[0])}
        placeholder="Type a site name or Site ID"
        aria-label="Find a site"
        autoComplete="off"
        spellCheck={false}
        className="w-full h-12 px-4 border-2 border-ink bg-panel text-lead text-ink placeholder:text-inkMute focus:outline focus:outline-[3px] focus:outline-offset-2 focus:outline-accent"
      />
      <ul aria-label="Sites" className="h-[min(52dvh,440px)] overflow-y-auto border border-rule bg-panel">
        {!shown.length && <li className="px-4 py-4 text-body text-inkSoft">No site has that name. Try a shorter word{onAdd ? ', or add a new site' : ''}.</li>}
        {shown.map((s) => (
          <li key={s.locationID} className="border-b border-ruleSoft last:border-b-0">
            <button
              onClick={(e) => firstClick(e) && onPick(s)}
              className={`w-full min-h-14 px-4 py-2 flex items-center gap-3 text-left text-lead ${
                s.locationID === chosen?.locationID ? 'bg-mark text-ink' : 'text-ink hover:bg-paperHover'
              } ${focusRing} -outline-offset-[3px]`}
            >
              <span className="flex-1 min-w-0">
                {s.locationName}
                {mine.has(s.locationID) ? (
                  <span className="block text-detail text-inkSoft">Your site</span>
                ) : (
                  rangeOf(s.deploymentGroups) && <span className="block text-detail text-inkSoft">{rangeOf(s.deploymentGroups)}</span>
                )}
              </span>
              <span className="shrink-0 font-mono text-detail text-inkSoft">{s.locationID}</span>
              <span aria-hidden className="text-inkMute text-heading">
                ›
              </span>
            </button>
          </li>
        ))}
      </ul>
      {onAdd && (
        <div>
          <button onClick={onAdd} className={bigSecondary}>
            Add a new site
          </button>
        </div>
      )}
    </div>
  );
}

/** A site of the volunteer's own, kept only in their uploads' deployments.csv rows. */
function NewSiteForm({ code, taken, onPick, onAdd }: { code: string; taken: Site[]; onPick: (s: Site) => void; onAdd: (s: Site) => void }) {
  const [form, setForm] = useState<SiteForm>({ name: '', latitude: '', longitude: '' });
  const [tried, setTried] = useState(false);
  const { site, problems, existing } = readSiteForm(form, code, taken);
  // A name that is already a site is said at once, before the position is typed.
  const shows = (key: keyof SiteForm) => tried || (key === 'name' && !!existing);
  const field = (key: keyof SiteForm, label: string, autoFocus = false) => (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-2 text-body text-inkSoft">
        {label}
        <input
          value={form[key]}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
          // Only a paste splits a pair: typed, "31,5" is a decimal comma to correct, not two numbers.
          onPaste={(e) => {
            const pair = key !== 'name' && splitPosition(e.clipboardData.getData('text'));
            if (!pair) return;
            e.preventDefault();
            setForm({ ...form, ...pair });
          }}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={shows(key) && !!problems[key]}
          aria-describedby={`${key}-problem`}
          className={`w-full h-12 px-4 border-2 border-ink bg-panel text-lead text-ink ${key === 'name' ? '' : 'font-mono'} ${focusRing}`}
        />
      </label>
      <span id={`${key}-problem`} className="text-body text-warn">
        {shows(key) && problems[key]}
      </span>
    </div>
  );
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (site) onAdd(site);
      }}
      className="flex flex-col gap-5 max-w-[560px]"
    >
      {field('name', 'Site name', true)}
      {existing ? (
        <div className="-mt-2">
          <button type="button" onClick={() => onPick(existing)} className={bigSecondary}>
            Use {existing.locationName}
          </button>
        </div>
      ) : (
        <p className="-mt-2 text-detail text-inkSoft">
          Site ID: <span className="font-mono text-detail text-ink">{newSiteId(code, form.name) || '–'}</span>
        </p>
      )}
      <div className="grid grid-cols-2 gap-4">
        {field('latitude', 'Latitude')}
        {field('longitude', 'Longitude')}
      </div>
      <p className="-mt-2 text-small text-inkSoft">
        In decimal degrees, as a phone map shows them, for example <span className="font-mono text-small text-ink">31.84213, -110.61942</span>.
      </p>
      <div>
        <button type="submit" className={`${bigPrimary} px-8`}>
          Add this site
        </button>
      </div>
    </form>
  );
}

function DatePicker({ date, guess, onPick }: { date: string; guess?: string; onPick: (d: string) => void }) {
  const [other, setOther] = useState(date !== daysAgo(0) && date !== daysAgo(1) && date !== guess ? date : '');
  const [left, setLeft] = useState(false);
  // A date field takes "26" as the year 0026. Typing 2026 passes through 0002 and 0020, so nothing is said until the field is left.
  const early = !!other && other < '2000-01-01';
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(other) && !early && other <= daysAgo(0);
  const choice = (iso: string, label: string) => (
    <button onClick={(e) => firstClick(e) && onPick(iso)} className={`${bigSecondary.replace('bg-panel ', iso === date ? 'bg-mark ' : 'bg-panel ').replace('h-12 ', 'min-h-12 py-1.5 ')} w-full justify-between`}>
      <span>{label}</span>
      <span className="text-body font-[400] text-inkSoft">{longDay(iso)}</span>
    </button>
  );
  return (
    <div className="flex flex-col gap-4 max-w-[560px]">
      {guess && guess !== daysAgo(0) && guess !== daysAgo(1) && choice(guess, 'From the folder name')}
      {choice(daysAgo(0), 'Today')}
      {choice(daysAgo(1), 'Yesterday')}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label htmlFor="other-day" className="text-body text-inkSoft">
          Another day:
        </label>
        <input
          id="other-day"
          type="date"
          value={other}
          max={daysAgo(0)}
          onChange={(e) => setOther(e.target.value)}
          onBlur={() => setLeft(true)}
          onKeyDown={(e) => e.key === 'Enter' && (ok ? onPick(other) : setLeft(true))}
          aria-invalid={left && early}
          aria-describedby="other-day-problem"
          className={`h-12 px-3 border border-rule bg-panel text-body text-ink ${focusRing}`}
        />
        <button disabled={!ok} onClick={() => onPick(other)} className={bigPrimary}>
          Next
        </button>
      </div>
      <p id="other-day-problem" role="alert" className="text-body text-warn">
        {left && early && `Type all four digits of the year, such as ${daysAgo(0).slice(0, 4)}.`}
      </p>
    </div>
  );
}

const NOT_TAKEN = {
  empty: 'No photos in that folder. Choose another one.',
  failed: 'That folder couldn’t be read. Try again.',
  several: 'You dropped more than one folder. Each upload is for one site and date, so choose one folder at a time.',
};

function CardPicker({ card, onCard, onNext }: { card: CardFile[]; onCard: (c: CardFile[]) => void; onNext: () => void }) {
  const [state, setState] = useState<'idle' | 'looking' | keyof typeof NOT_TAKEN>('idle');
  const [hover, setHover] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const latest = useRef(0);

  const take = async (found: Promise<CardFile[]> | CardFile[]) => {
    const scan = ++latest.current;
    setState('looking');
    try {
      const files = [...(await found)].sort((a, b) => collator.compare(a.path, b.path));
      if (scan !== latest.current) return;
      onCard(files);
      setState(files.length ? 'idle' : 'empty');
    } catch (err) {
      if (scan !== latest.current) return;
      onCard([]);
      setState(err instanceof SeveralFolders ? 'several' : 'failed');
    }
  };

  const problem = state === 'idle' || state === 'looking' ? null : NOT_TAKEN[state];
  const found = state === 'idle' && card.length > 0;
  return (
    <div className="flex flex-col gap-6">
      <div
        onDragOver={(e) => (e.preventDefault(), setHover(true))}
        onDragLeave={() => setHover(false)}
        onDrop={(e: DragEvent) => {
          e.preventDefault();
          setHover(false);
          void take(scanDrop(e.dataTransfer.items));
        }}
        className={`h-[300px] flex flex-col items-center justify-center gap-5 px-8 text-center border-2 border-dashed ${
          hover ? 'border-accent bg-accentSoft' : problem ? 'border-warn bg-panel' : 'border-rule bg-panel'
        }`}
      >
        {state === 'looking' ? (
          <>
            <PawTrail />
            <p className="text-lead text-inkSoft">Looking for photos…</p>
          </>
        ) : found ? (
          <>
            <p className="font-display text-hero leading-tight font-[600] text-ink" data-testid="found">
              {counted(namesOf(card))} found
            </p>
            {folderOf(card) && (
              <p className="-mt-3 text-body text-inkSoft">
                in <span className="font-mono text-body text-ink">{folderOf(card)}</span>
              </p>
            )}
            <button onClick={onNext} className={`${bigPrimary} px-8`}>
              Next
            </button>
          </>
        ) : (
          <>
            {problem && <p className="text-lead text-warn">{problem}</p>}
            <button onClick={() => picker.current!.click()} className={`${bigPrimary} px-8`}>
              Choose the folder
            </button>
            <p className="text-body text-inkSoft">or drag it here</p>
          </>
        )}
      </div>
      <div className="h-12">
        {found && (
          <button onClick={() => picker.current!.click()} className={quietLink}>
            Choose a different folder
          </button>
        )}
      </div>
      <input
        ref={picker}
        type="file"
        aria-label="Folder of photos"
        hidden
        // @ts-expect-error webkitdirectory is not in React's input attributes
        webkitdirectory=""
        onChange={(e) => {
          if (e.target.files) void take(scanFileList(e.target.files));
          e.target.value = '';
        }}
      />
    </div>
  );
}

/** `message` shows while uploading starts again by itself, `stopped` once it has stopped trying. */
type Problem = { message: string; stopped?: string; signIn?: boolean };

function explain(err: unknown): Problem {
  const cause = err instanceof PhotoError ? err.cause : err;
  if (cause instanceof S3Error && cause.status === 403) return { message: 'You were signed out. Sign in again, then upload the same folder. Photos already uploaded are not uploaded twice.', signIn: true };
  if (cause instanceof Error && cause.name === 'NotFoundError')
    return {
      message: 'The photos couldn’t be read. Check the folder is still there. Uploading will try again by itself.',
      stopped: 'Uploading stopped because the photos couldn’t be read. Check the folder is still there, then try again.',
    };
  return {
    message: 'Uploading paused for a moment. It will carry on by itself.',
    stopped: 'Uploading stopped because the connection dropped. Check your internet connection, then try again.',
  };
}

function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let asking = false;
    let gone = false;
    const acquire = () => {
      if (asking || (lock && !lock.released) || document.visibilityState !== 'visible') return;
      asking = true;
      navigator.wakeLock.request('screen').then(
        (l) => {
          asking = false;
          if (gone) void l.release();
          else lock = l;
        },
        () => (asking = false),
      );
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, [active]);
}

function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
}

/** Reading photos is quick next to uploading them, so it fills only the first part of the bar. */
const READING_SHARE = 0.15;
const RETRY_MS = 8000;

type Upload = {
  progress?: Progress;
  error?: Problem;
  /** What to say once uploading has stopped starting again by itself. */
  stopped?: string;
  online: boolean;
  outcome?: Outcome;
  /** Starts the folder again; only what isn't stored yet goes up. */
  retry: () => void;
};

/**
 * Uploads the folder from the moment it's chosen; the rows wait for `details`.
 * Carries on by itself after a pause, until that keeps getting nowhere.
 */
function useUpload(session: Session, lab: Lab | undefined, card: CardFile[], started: boolean, details: Promise<Details>): Upload {
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState<Problem>();
  const [stopped, setStopped] = useState<string>();
  const [outcome, setOutcome] = useState<Outcome>();
  const [attempt, setAttempt] = useState(0);
  const reads = useRef(new Map<File, ReadResult>());
  const folder = useRef({ card, mine: new Set<string>(), stalls: newStalls(), sending: false });
  if (folder.current.card !== card) folder.current = { card, mine: new Set(), stalls: newStalls(), sending: false };
  const online = useOnline();

  useEffect(() => {
    if (!started || !lab) return;
    const stop = new AbortController();
    const f = folder.current;
    setError(undefined);
    setStopped(undefined);
    if (!f.sending) setProgress(undefined);
    sendCard({
      session,
      lab,
      details,
      card,
      reads: reads.current,
      mine: f.mine,
      onProgress: (p) => {
        if (stop.signal.aborted) return;
        // A run that starts again reads from `reads` at once, then waits on storage; the count stays where it was meanwhile.
        if (p.phase === 'reading' && f.sending) return;
        if (p.phase !== 'reading') {
          f.sending = true;
          f.stalls.uploaded(p.done - p.failed);
        }
        setProgress(p);
      },
      signal: stop.signal,
    }).then(
      (o) => !stop.signal.aborted && setOutcome(o),
      (err) => {
        if (stop.signal.aborted) return;
        console.error(err);
        const problem = explain(err);
        setError(problem);
        if (problem.stopped && f.stalls.stalled(navigator.onLine)) setStopped(problem.stopped);
      },
    );
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, started, !!lab]);

  useEffect(() => {
    if (!error || error.signIn || stopped || !online) return;
    const timer = setTimeout(() => setAttempt((a) => a + 1), RETRY_MS);
    return () => clearTimeout(timer);
  }, [error, stopped, online]);

  const retry = () => {
    folder.current.stalls.reset();
    setOutcome(undefined);
    setAttempt((a) => a + 1);
  };
  return { progress, error, stopped, online, outcome, retry };
}

/**
 * Speed and time left in plain words. The rate is smoothed; time left shows
 * only once it has settled, changes at most every 15 seconds, and may grow by a
 * quarter at most, so it never leaps from minutes to hours.
 */
function usePace(progress: Progress | undefined, card: CardFile[], paused: boolean): { speed: string; left: string } {
  const [pace, setPace] = useState(NO_PACE);
  const avgBytes = card.length ? card.reduce((n, c) => n + c.file.size, 0) / card.length : 0;
  const memo = useRef<PaceMemo>(newPaceMemo());
  const latest = useRef(progress);
  latest.current = progress;
  const stopped = useRef(paused);
  stopped.current = paused;
  useEffect(() => {
    const id = setInterval(() => {
      const p = latest.current;
      if (!p || p.phase !== 'sending' || stopped.current) return;
      const next = paceTick(memo.current, p, performance.now(), avgBytes);
      if (next) setPace((old) => ({ speed: next.speed, left: next.left ?? old.left }));
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avgBytes]);
  // Nothing moves while offline or paused; the estimate starts again once it does.
  useEffect(() => {
    if (!paused) return;
    memo.current = newPaceMemo();
    setPace(NO_PACE);
  }, [paused]);
  return paused ? NO_PACE : pace;
}

const NO_PACE = { speed: '', left: '' };

function counts(upload: Upload, card: CardFile[]) {
  const p = upload.progress;
  const total = p?.total ?? card.length;
  const done = p?.done ?? 0;
  const sending = p && p.phase !== 'reading' ? p : undefined;
  const share = total ? done / total : 0;
  const pct = (sending ? READING_SHARE + (1 - READING_SHARE) * share : READING_SHARE * share) * 100;
  return {
    total,
    uploaded: sending ? done - sending.failed : 0,
    failed: sending?.failed ?? 0,
    already: sending?.already ?? 0,
    uploading: !!sending,
    pct,
    waiting: p?.phase === 'waiting',
  };
}

const uploadedCount = (c: { uploaded: number; total: number }) => `${c.uploaded.toLocaleString()} of ${c.total.toLocaleString()} uploaded`;

/** Uploading stopped and won't start again by itself. */
function Stopped({ message, onRetry, big }: { message: string; onRetry: () => void; big?: boolean }) {
  return (
    <div className="flex flex-col items-start gap-4">
      <p role="alert" className={`${big ? 'text-lead' : 'text-body'} text-warn`}>
        {message}
      </p>
      <button onClick={onRetry} className={`${bigPrimary} px-8`}>
        Try again
      </button>
    </div>
  );
}

function Bar({ pct, thick }: { pct: number; thick?: boolean }) {
  return (
    <div
      className={`${thick ? 'h-10 border-2' : 'h-3 border'} bg-paperHover border-ink overflow-hidden`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
    >
      <span className="block h-full bg-ok transition-[width] duration-300 ease-out" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** The upload keeps going above the questions. */
function UploadBar({ upload, card, onSignIn }: { upload: Upload; card: CardFile[]; onSignIn: () => void }) {
  const c = counts(upload, card);
  const { speed, left } = usePace(upload.progress, card, !upload.online || !!upload.error);
  if (upload.error?.signIn)
    return (
      <div className="mb-6 flex flex-col items-start gap-4 px-4 py-4 border border-ruleSoft bg-panel" data-testid="upload-bar">
        <p role="alert" className="text-body text-warn">
          {upload.error.message}
        </p>
        <button onClick={onSignIn} className={bigPrimary}>
          Sign in again
        </button>
      </div>
    );
  if (upload.stopped)
    return (
      <div className="mb-6 flex flex-col gap-3 px-4 py-4 border border-ruleSoft bg-panel" data-testid="upload-bar">
        <p className="text-detail text-inkSoft tabular-nums">{uploadedCount(c)}</p>
        <Stopped message={upload.stopped} onRetry={upload.retry} />
      </div>
    );
  return (
    <div className="min-h-16 mb-6 flex flex-col justify-center gap-2 px-4 py-3 border border-ruleSoft bg-panel" data-testid="upload-bar">
      <Bar pct={c.pct} />
      <p className="text-detail text-inkSoft tabular-nums">
        {!upload.online
          ? 'No internet. Uploading will carry on when it’s back.'
          : c.waiting
            ? `${c.failed ? uploadedCount(c) : `All ${counted(namesOf(card))} uploaded`}. Answer the questions to finish.`
            : c.uploading
              ? [uploadedCount(c), speed, left].filter(Boolean).join(' · ')
              : 'Getting the photos ready…'}
      </p>
    </div>
  );
}

function BigProgress({ upload, card, line, onSignIn }: { upload: Upload; card: CardFile[]; line: string; onSignIn: () => void }) {
  const c = counts(upload, card);
  const { speed, left } = usePace(upload.progress, card, !upload.online || !!upload.error);
  const { error, online } = upload;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-lead text-inkSoft">{line}</p>
      <Bar pct={c.pct} thick />
      <p className="h-12 font-display text-title font-[600] text-ink tabular-nums" data-testid="sent-count">
        {c.uploading || upload.stopped ? uploadedCount(c) : 'Getting the photos ready…'}
      </p>
      <p className="h-8 text-lead text-ink tabular-nums" data-testid="pace">
        {[speed, left].filter(Boolean).join(' · ')}
      </p>
      <p className="h-8 text-body text-inkSoft">
        {[c.already > 0 && `${c.already.toLocaleString()} already saved`, c.failed > 0 && `${c.failed.toLocaleString()} couldn’t be uploaded`].filter(Boolean).join(' · ')}
      </p>
      {upload.stopped ? (
        <Stopped message={upload.stopped} onRetry={upload.retry} big />
      ) : error?.signIn ? (
        <div className="flex flex-col items-start gap-4">
          <p role="alert" className="text-lead text-warn">
            {error.message}
          </p>
          <button onClick={onSignIn} className={`${bigPrimary} px-8`}>
            Sign in again
          </button>
        </div>
      ) : !online ? (
        <p role="status" className="text-lead text-warn">
          No internet. Uploading will carry on when it’s back.
        </p>
      ) : error ? (
        <p role="status" className="text-lead text-inkSoft">
          {error.message}
        </p>
      ) : (
        <p className="text-lead text-inkSoft">You can leave this open. The screen stays awake until it’s done.</p>
      )}
    </div>
  );
}

const SHOWN_NAMES = 5;

/** The files a note is about: a few in a line, the rest behind "and N more". */
function Names({ names }: { names: string[] }) {
  const list = (n: string[]) => <span className="font-mono text-detail text-ink break-all">{n.join(', ')}</span>;
  if (names.length <= SHOWN_NAMES + 1) return <p className="-mt-4">{list(names)}</p>;
  return (
    <details className="-mt-4">
      <summary className={`cursor-pointer text-detail text-inkSoft ${focusRing}`}>
        {list(names.slice(0, SHOWN_NAMES))} and {names.length - SHOWN_NAMES} more
      </summary>
      <p className="mt-1">{list(names.slice(SHOWN_NAMES))}</p>
    </details>
  );
}

function Done({ outcome, card, site, line, onRetry }: { outcome: Outcome; card: CardFile[]; site: string; line: (count: string) => string; onRetry: () => void }) {
  const words = doneWords(outcome, card.map((c) => c.path), site);
  const heading = useFocusHeading(words.heading);
  return (
    <main className="relative h-full overflow-y-auto">
      <div className="max-w-[760px] mx-auto px-6 pt-[72px] pb-10 flex flex-col items-start gap-6">
        {words.ok && !words.failed.length && (
          <p aria-hidden className="w-16 h-16 grid place-items-center rounded-full bg-ok text-paper text-hero">
            ✓
          </p>
        )}
        <h1 ref={heading} tabIndex={-1} className="font-display text-hero leading-tight font-[600] text-ink outline-none" data-testid="saved">
          {words.heading}
        </h1>
        {words.here && <p className="-mt-2 text-lead text-inkSoft">{line(words.here)}</p>}
        {words.failed.map((n) => (
          <div key={n.text} className="contents">
            <p className="text-lead text-ink">{n.text}</p>
            <Names names={n.names} />
          </div>
        ))}
        {words.notes.map((n) => (
          <div key={n.text} className="contents">
            <p className="text-lead text-inkSoft">{n.text}</p>
            {n.names && <Names names={n.names} />}
          </div>
        ))}
        <div className="mt-4 flex flex-wrap gap-4">
          {words.retry && (
            <button onClick={onRetry} className={`${bigPrimary} px-8`}>
              Try again
            </button>
          )}
          {words.tagID && (
            <a href={`${TAG_URL}#card=${encodeURIComponent(words.tagID)}`} className={words.retry ? bigSecondary : `${bigPrimary} px-8`}>
              Tag them now
            </a>
          )}
          <a href="#" className={bigSecondary}>
            Back to the start
          </a>
        </div>
      </div>
    </main>
  );
}
