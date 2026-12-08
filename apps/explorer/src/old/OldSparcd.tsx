// "Old SPARC'd data" in the sidebar, and its dialog: sign in with the old
// login, then pick collections and dates to read.

import { useEffect, useState, type FormEvent } from 'react';
import { Dialog, DialogHeader, bigPrimary, focusRing } from '@sparcd/auth-ui';
import { isoDate } from '@/data';
import { fmtN, monthName, plural } from '@/lib/format';
import { useStore } from '@/store';
import { loadOld, signInOld, signOutOld, useOld } from './state';

const label = 'block font-[600] text-kicker tracking-[0.16em] uppercase text-inkSoft mb-1.5';
const input = `w-full bg-paper border border-rule px-3 py-2 text-small font-mono text-ink ${focusRing}`;
const problem = 'border border-warn bg-paper px-3 py-2.5 text-small text-warn';

/** A year back from today, and today. */
function lastYear(): { from: string; to: string } {
  const today = new Date();
  const from = new Date(today);
  from.setFullYear(today.getFullYear() - 1);
  return { from: isoDate(from), to: isoDate(today) };
}

const progressText = (p: { done: number; total: number | null }) =>
  p.total === null ? 'Listing uploads…' : `Reading ${fmtN(p.done)} of ${fmtN(p.total)} uploads`;

function SignInStep({ endpoint }: { endpoint: string }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(await signInOld(endpoint, login, password));
    setBusy(false);
  };
  return (
    <form className="px-5 py-5 space-y-4" onSubmit={(e) => void submit(e)}>
      <p className="text-small text-inkSoft">Sign in with your old SPARC'd login. It's separate from your SPARC'd Next login and is used only with the old server.</p>
      <div>
        <span className={label}>Server</span>
        <p className="text-small font-mono text-ink break-all" data-testid="old-server">
          {endpoint}
        </p>
      </div>
      <div>
        <label htmlFor="old-login" className={label}>
          Username
        </label>
        <input id="old-login" className={input} autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value)} data-autofocus />
      </div>
      <div>
        <label htmlFor="old-password" className={label}>
          Password
        </label>
        <input
          id="old-password"
          type="password"
          className={input}
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      {error && (
        <p role="alert" className={problem}>
          {error}
        </p>
      )}
      <button type="submit" className={`${bigPrimary} w-full`} disabled={busy || !login.trim() || !password.trim()}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}

function PickStep({ onLoaded }: { onLoaded: () => void }) {
  const { collections, skipped, picked: before, from: was, to: until, progress, error } = useOld();
  const loaded = useStore((s) => s.old);
  const fallback = lastYear();
  const [picked, setPicked] = useState<string[]>(before);
  const [from, setFrom] = useState(was || fallback.from);
  const [to, setTo] = useState(until || fallback.to);
  const [started, setStarted] = useState(false);
  const all = collections!.map((c) => c.uuid);
  const every = picked.length === all.length && all.length > 0;
  const wrongWay = Boolean(from && to && from > to);

  // Done once a load started here has landed.
  useEffect(() => {
    if (started && !progress && !error && loaded) onLoaded();
  }, [started, progress, error, loaded, onLoaded]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setStarted(true);
    void loadOld(picked, from, to);
  };
  return (
    <form className="px-5 py-5 space-y-5" onSubmit={submit}>
      <fieldset>
        <legend className={label}>Collections</legend>
        {collections!.length ? (
          <>
            <label className="flex items-center gap-2.5 min-h-10 text-small font-[600] text-ink border-b border-ruleSoft">
              <input type="checkbox" className="w-4 h-4 accent-accent" checked={every} onChange={() => setPicked(every ? [] : all)} />
              Select all
            </label>
            <ul className="max-h-[40dvh] overflow-y-auto" data-testid="old-collections">
              {collections!.map((c) => (
                <li key={c.uuid}>
                  <label className="flex items-center gap-2.5 min-h-10 text-body text-ink">
                    <input
                      type="checkbox"
                      className="w-4 h-4 accent-accent"
                      checked={picked.includes(c.uuid)}
                      onChange={(e) => setPicked(e.target.checked ? [...picked, c.uuid] : picked.filter((u) => u !== c.uuid))}
                    />
                    {c.name}
                  </label>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-small text-inkSoft">This login can't read any collections.</p>
        )}
        {skipped > 0 && <p className="mt-2 text-small text-inkSoft">{plural(skipped, 'collection')} this login can't read {skipped === 1 ? 'is' : 'are'} not listed.</p>}
      </fieldset>
      <fieldset>
        <legend className={label}>Photos taken from / to</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <input type="date" aria-label="Photos taken from" className={input} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} required />
          <input type="date" aria-label="Photos taken to" className={input} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} required />
        </div>
        {wrongWay && <p className="mt-2 text-small text-warn">The first date comes after the second.</p>}
      </fieldset>
      {progress && (
        <p role="status" className="text-small text-inkSoft">
          {progressText(progress)}
        </p>
      )}
      {error && (
        <p role="alert" className={problem}>
          {error}
        </p>
      )}
      <button type="submit" className={`${bigPrimary} w-full`} disabled={!picked.length || !from || !to || wrongWay || progress !== null}>
        {progress ? 'Loading…' : 'Load'}
      </button>
    </form>
  );
}

function OldDialog({ endpoint, onClose }: { endpoint: string; onClose: () => void }) {
  const signedIn = useOld((s) => s.server !== null && s.collections !== null);
  return (
    <Dialog label="Old SPARC'd data" onClose={onClose}>
      <DialogHeader title={signedIn ? "Pick old SPARC'd data" : "Sign in to old SPARC'd"} onClose={onClose} />
      {signedIn ? <PickStep onLoaded={onClose} /> : <SignInStep endpoint={endpoint} />}
    </Dialog>
  );
}

/** The sidebar's "Old SPARC'd data": shown only when the lab names an old storage server. */
export function OldSparcdSection() {
  const endpoint = useStore((s) => s.settings?.lab.oldSparcdStorage);
  const old = useStore((s) => s.old);
  const progress = useOld((s) => s.progress);
  const error = useOld((s) => s.error);
  const signedIn = useOld((s) => s.server !== null);
  const [open, setOpen] = useState(false);
  if (!endpoint) return null;
  const photos = old?.people.reduce((n, p) => n + p.rows.media.length, 0) ?? 0;
  return (
    <section className="oldsec" aria-labelledby="old-sparcd-head" data-testid="old-sparcd">
      <h3 id="old-sparcd-head" className="side-more">
        Old SPARC'd data
      </h3>
      {progress && !open && (
        <p role="status" className="oldsec-line">
          {progressText(progress)}
        </p>
      )}
      {old && (
        <p className="oldsec-line" data-testid="old-summary">
          {plural(old.people.length, 'collection')} · {monthName(old.from)} to {monthName(old.to)} · {plural(photos, 'photo')}
        </p>
      )}
      {old && old.failed > 0 && <p className="oldsec-line fine">{plural(old.failed, 'upload')} couldn't be read.</p>}
      {error && !open && <p className="oldsec-line warn">{error}</p>}
      <div className="oldsec-acts">
        {old || signedIn ? (
          <>
            <button type="button" className="btn sm" onClick={() => setOpen(true)} disabled={progress !== null}>
              Change
            </button>
            <button type="button" className="linkbtn" onClick={signOutOld}>
              Sign out of old SPARC'd
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={() => setOpen(true)} disabled={progress !== null}>
            Add old SPARC'd data
          </button>
        )}
      </div>
      {open && <OldDialog endpoint={endpoint} onClose={() => setOpen(false)} />}
    </section>
  );
}
