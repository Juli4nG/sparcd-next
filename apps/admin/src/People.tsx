import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { Dialog, bigPrimary, bigSecondary, focusRing } from '@sparcd/auth-ui';
import { isPersonCode, parseLab, type Session } from '@sparcd/bucket';
import {
  KINDS,
  accessSummary,
  areaState,
  goneFrom,
  kindOf,
  labSites,
  recordOf,
  siteOn,
  toggleArea,
  toggleSite,
  type Given,
  type Kind,
  type SiteGroup,
} from './access';
import { GateError, addPerson, changePerson, listPeople, newPassword, readSettings, reason, type Access, type Person, type SettingsFile } from './gate';
import { ConfirmDialog, EditDialog, Page, Problem, TextField, Waiting, inputClass, kicker, mainButton, plural, smallButton } from './ui';
import { useUnsaved } from './unsaved';

type Open = { what: 'add' } | { what: 'rename' | 'password' | 'pause' | 'access'; person: Person };
type Shown = { code: string; name: string; password: string };

/** A settings file as this page needs it. One that loads but doesn't parse fails as a failed load does. */
async function readParsed<T>(session: Session, file: SettingsFile, what: string, parse: (text: string | null) => T): Promise<T> {
  const { text } = await readSettings(session, file);
  try {
    return parse(text);
  } catch {
    throw new GateError(200, `The ${what} on the server can't be read.`);
  }
}

export const readSiteGroups = (session: Session) => readParsed(session, 'sites.csv', 'site list', labSites);
export const readLabTagging = (session: Session) =>
  readParsed(session, 'lab.json', 'lab settings', (text) => text !== null && parseLab(text).labTagging === true);

/** `onChange` hears that a person was added, renamed, paused or resumed. */
export function People({ session, signOut, onChange }: { session: Session; signOut: () => void; onChange: () => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [groups, setGroups] = useState<SiteGroup[] | null>(null);
  const [labTagging, setLabTagging] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Apart from the people's, so a list of people that loads later never hides a settings file that didn't.
  const [settingsFailed, setSettingsFailed] = useState<string | null>(null);

  const load = useCallback(
    () =>
      listPeople(session).then(
        (list) => {
          setPeople(list);
          setFailed(null);
        },
        (err) => setFailed(reason(err)),
      ),
    [session],
  );
  useEffect(() => {
    void load();
    const failed = (err: unknown) => setSettingsFailed(reason(err));
    readSiteGroups(session).then(setGroups, failed);
    readLabTagging(session).then(setLabTagging, failed);
  }, [load, session]);

  return <PeopleView session={session} signOut={signOut} people={people} groups={groups} labTagging={labTagging} failed={settingsFailed ?? failed} reload={load} onChange={onChange} />;
}

/** The page with what has loaded so far. Adding a person and changing access wait for the people, the lab's sites and lab.json. */
export function PeopleView({ session, signOut, people, groups, labTagging, failed, reload, onChange }: {
  session: Session;
  signOut: () => void;
  people: Person[] | null;
  groups: SiteGroup[] | null;
  labTagging: boolean | null;
  failed: string | null;
  reload: () => Promise<void>;
  onChange: () => void;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const close = () => setOpen(null);
  const ready = people !== null && groups !== null && labTagging !== null;
  const names = useMemo(() => new Map((groups ?? []).flatMap((g) => g.sites.map((s) => [s.id, s.name]))), [groups]);

  const change = async (code: string, fields: Parameters<typeof changePerson>[2]) => {
    await changePerson(session, code, fields);
    if ('name' in fields || 'status' in fields) onChange();
    await reload();
  };

  /** The dialog saves everything it shows, so it must not have been changed since. */
  const changeAccess = async (person: Person, access: Access) => {
    try {
      await change(person.code, { ...access, updatedAt: person.updatedAt });
    } catch (err) {
      if (!(err instanceof GateError && err.status === 412)) throw err;
      throw new GateError(412, `Someone else saved changes to ${person.name} since you opened this page. Load the latest, then make your change again if it is still needed.`);
    }
  };

  const ownPassword = shown?.code === session.code;
  return (
    <Page
      title="People"
      summary="Everyone who can sign in to upload and tag photos."
      action={
        people && (
          <button disabled={!ready} onClick={() => setOpen({ what: 'add' })} className={mainButton}>
            Add a person
          </button>
        )
      }
    >
      {!ready ? (
        <Waiting failed={failed} />
      ) : (
        <>
          {failed && <Problem>{failed}</Problem>}
          <ul className="bg-panel border border-rule divide-y divide-rule">
            {people.map((p) => (
              <PersonRow key={p.code} person={p} self={p.code === session.code} summary={accessSummary(p, labTagging, names)} onOpen={(what) => setOpen({ what, person: p })} />
            ))}
          </ul>
        </>
      )}

      {open?.what === 'add' && ready && (
        <AddPerson
          people={people}
          groups={groups}
          onAdd={async (code, name, access) => {
            setShown({ code, name, password: await addPerson(session, code, name, access) });
            onChange();
            void reload();
          }}
          onClose={close}
        />
      )}
      {open?.what === 'rename' && <Rename person={open.person} onRename={(name) => change(open.person.code, { name })} onClose={close} />}
      {open?.what === 'password' && (
        <ConfirmDialog
          title={`New password for ${open.person.name}?`}
          yes="Make a new password"
          onYes={async () => {
            const { code, name } = open.person;
            setShown({ code, name, password: await newPassword(session, code) });
            // The record has a new updatedAt, which a change of access after this has to send.
            if (code !== session.code) void reload();
          }}
          onClose={close}
        >
          <p>The old password stops working right away.</p>
          {open.person.code === session.code && <p>This is your own password. You'll be signed out, then sign in again with the new one.</p>}
        </ConfirmDialog>
      )}
      {open?.what === 'access' && ready && (
        <AccessDialog
          person={open.person}
          groups={groups}
          onSave={(access) => changeAccess(open.person, access)}
          onReload={async () => {
            await reload();
            // The open dialog holds the older record, and saving it would undo the other admin's change.
            close();
          }}
          onClose={close}
        />
      )}
      {open?.what === 'pause' && <PauseOrResume person={open.person} onChange={(status) => change(open.person.code, { status })} onClose={close} />}
      {shown && !open && <ShownOnce {...shown} own={ownPassword} onDone={ownPassword ? signOut : () => setShown(null)} />}
    </Page>
  );
}

function PersonRow({ person: p, self, summary, onOpen }: {
  person: Person;
  self: boolean;
  summary: string;
  onOpen: (what: 'rename' | 'password' | 'pause' | 'access') => void;
}) {
  const locked = p.admin && !self;
  return (
    <li data-testid="person-row" className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="truncate text-body font-[600] text-ink">{p.name}</p>
        <p className="text-small text-inkSoft">
          <span className="font-mono">{p.code}</span>
          {p.admin && ` · Admin${self ? ' (you)' : ''}`}
          {p.status === 'paused' && <span className="text-warn"> · Paused</span>}
        </p>
        <p data-testid="access" className="text-detail text-ink">{summary}</p>
        {locked && <p className="text-small text-inkSoft">Other admins can be changed only with the server command.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button disabled={p.admin} title={p.admin ? 'Admins see and tag everything.' : undefined} onClick={() => onOpen('access')} className={smallButton}>
          Access
        </button>
        <button disabled={locked} onClick={() => onOpen('rename')} className={smallButton}>
          Rename
        </button>
        <button disabled={locked} onClick={() => onOpen('password')} className={smallButton}>
          New password
        </button>
        <button disabled={locked || self} title={self ? "You can't pause yourself." : undefined} onClick={() => onOpen('pause')} className={`${smallButton} w-20 sm:w-24`}>
          {p.status === 'paused' ? 'Resume' : 'Pause'}
        </button>
      </div>
    </li>
  );
}

function PauseOrResume({ person: p, onChange, onClose }: { person: Person; onChange: (status: Person['status']) => Promise<void>; onClose: () => void }) {
  if (p.status === 'paused')
    return (
      <ConfirmDialog title={`Resume ${p.name}?`} yes="Resume" onYes={() => onChange('active')} onClose={onClose}>
        <p>They can sign in again with the same password.</p>
      </ConfirmDialog>
    );
  return (
    <ConfirmDialog title={`Pause ${p.name}?`} yes="Pause" onYes={() => onChange('paused')} onClose={onClose}>
      <p>They can't sign in, upload or tag until you resume them. An upload they have running stops.</p>
      <p>Nothing they uploaded or tagged is removed.</p>
    </ConfirmDialog>
  );
}

type Dates = Pick<Access, 'dataFrom' | 'dataTo'>;

type DateInputs = Record<keyof Dates, RefObject<HTMLInputElement>>;
const useDateInputs = (): DateInputs => ({ dataFrom: useRef<HTMLInputElement>(null), dataTo: useRef<HTMLInputElement>(null) });
/** No photo here is older. A year typed as 26 is the year 26. */
const FIRST_DAY = '2000-01-01';

/** What stops access being saved: something given the site list no longer has, a date that isn't one, or dates that run backwards. */
function accessProblem(given: Given, dates: Dates, inputs: DateInputs, groups: SiteGroup[]): string | null {
  const gone = goneFrom(given, groups);
  const names = [...gone.areas, ...gone.sites];
  if (names.length) return `${names.join(', ')} ${names.length === 1 ? "isn't" : "aren't"} in the site list any more. Clear ${names.length === 1 ? 'it' : 'them'} to save.`;
  // A date left half typed, or February 31, has no value, as an empty one has none, and may fire no event: only the input knows.
  for (const [field, which] of [['dataFrom', 'first'], ['dataTo', 'last']] as const)
    if (!inputs[field].current!.validity.valid) return `The ${which} date isn't a full date. Give its month, day and four-digit year, or clear all of it.`;
  if (dates.dataFrom && dates.dataTo && dates.dataFrom > dates.dataTo) return 'The first date is after the last one.';
  return null;
}

function AddPerson({ people, groups, onAdd, onClose }: { people: Person[]; groups: SiteGroup[]; onAdd: (code: string, name: string, access: Access) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<Kind>('volunteer');
  const [given, setGiven] = useState<Given>({ areas: [], sites: [] });
  const [dates, setDates] = useState<Dates>({ dataFrom: null, dataTo: null });
  const inputs = useDateInputs();
  const problem = () => {
    if (!name.trim()) return 'Give the person a name.';
    if (people.some((p) => p.code === code)) return `${code} is already someone's login name.`;
    if (!isPersonCode(code)) return "A login name is 2 to 20 lowercase letters and digits and starts with a letter. It can't be settings, gate, admin or backups.";
    return accessProblem(given, dates, inputs, groups);
  };
  return (
    <EditDialog
      title="Add a person"
      saveLabel="Add"
      dirty={!!(name || code)}
      problem={problem}
      onSave={() => onAdd(code, name.trim(), { ...recordOf(kind), ...given, ...dates })}
      onClose={onClose}
    >
      <TextField label="Name" hint="As the rest of the lab knows them." value={name} onText={setName} data-autofocus />
      <TextField label="Login name" hint="Short and easy to type, such as ana. It can't be changed later." value={code} onText={(t) => setCode(t.trim().toLowerCase())} autoCapitalize="none" />
      <KindChoice kind={kind} onChange={setKind} />
      <SitePicker kind={kind} groups={groups} given={given} onChange={setGiven} />
      <DateRange dates={dates} inputs={inputs} onChange={setDates} />
    </EditDialog>
  );
}

/** A person's access, besides their own uploads (GATE.md, Area access). Admins have everything and never get here. */
export function AccessDialog({ person: p, groups, onSave, onReload, onClose }: { person: Person; groups: SiteGroup[]; onSave: (access: Access) => Promise<void>; onReload?: () => Promise<void>; onClose: () => void }) {
  const [kind, setKind] = useState(kindOf(p));
  const [given, setGiven] = useState<Given>({ areas: p.areas, sites: p.sites });
  const [dates, setDates] = useState<Dates>({ dataFrom: p.dataFrom, dataTo: p.dataTo });
  const inputs = useDateInputs();
  const same = (a: string[], b: string[]) => a.join('\n') === b.join('\n');
  const dirty =
    kind !== kindOf(p) || !same(given.areas, p.areas) || !same(given.sites, p.sites) || dates.dataFrom !== p.dataFrom || dates.dataTo !== p.dataTo;
  return (
    <EditDialog
      title={`Access for ${p.name}`}
      dirty={dirty}
      problem={() => accessProblem(given, dates, inputs, groups)}
      onSave={() => onSave({ ...recordOf(kind), ...given, ...dates })}
      onReload={onReload}
      onClose={onClose}
    >
      <KindChoice kind={kind} onChange={setKind} />
      <SitePicker kind={kind} groups={groups} given={given} onChange={setGiven} />
      <DateRange dates={dates} inputs={inputs} onChange={setDates} />
    </EditDialog>
  );
}

function KindChoice({ kind, onChange }: { kind: Kind; onChange: (kind: Kind) => void }) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className={`${kicker} mb-1.5`}>Kind</legend>
      <div className="border border-rule bg-panel divide-y divide-ruleSoft">
        {KINDS.map((k) => (
          <label key={k.kind} className="flex items-start gap-3 px-3.5 py-3 cursor-pointer">
            <input type="radio" name="kind" checked={kind === k.kind} onChange={() => onChange(k.kind)} className={`mt-0.5 shrink-0 w-5 h-5 accent-accent ${focusRing}`} />
            <span className="flex flex-col gap-0.5">
              <span className="text-body font-[600] text-ink">{k.label}</span>
              <span className="text-small text-inkSoft">{k.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const PICKER_LABEL: Record<Kind, string> = { volunteer: 'Also sees and tags these sites', tagger: 'Tags these sites', partner: 'Sees these sites' };
const box = `shrink-0 w-5 h-5 accent-accent ${focusRing}`;

/**
 * The lab's sites by area, each area opening to its sites. An area's box gives the whole area, sites added to it later
 * too; a site's box gives that site alone. Anything given that the site list no longer has is listed last, to clear.
 */
export function SitePicker({ kind, groups, given, onChange }: { kind: Kind; groups: SiteGroup[]; given: Given; onChange: (given: Given) => void }) {
  // Areas with only some sites given open, so it shows which.
  const [open, setOpen] = useState(() => new Set(groups.filter((g) => groups.length === 1 || areaState(given, g) === 'mixed').map((g) => g.area)));
  const gone = goneFrom(given, groups);
  const flip = (area: string | null) => setOpen((o) => new Set(o.has(area) ? [...o].filter((a) => a !== area) : [...o, area]));
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className={`${kicker} mb-1.5`}>{PICKER_LABEL[kind]}</legend>
      {groups.length ? (
        <ul className="border border-rule bg-panel divide-y divide-ruleSoft">
          {groups.map((g) => (
            <AreaRow key={g.area ?? ''} group={g} given={given} open={open.has(g.area)} onOpen={() => flip(g.area)} onChange={onChange} />
          ))}
        </ul>
      ) : (
        <p className="text-small text-inkSoft">The lab has no sites yet. Add them on the Sites page.</p>
      )}
      {gone.areas.length + gone.sites.length > 0 && (
        <ul aria-label="Not in the site list" className="border border-rule bg-panel divide-y divide-ruleSoft">
          {[...gone.areas.map((a) => ({ key: a, clear: () => onChange({ ...given, areas: given.areas.filter((x) => x !== a) }) })), ...gone.sites.map((id) => ({ key: id, clear: () => onChange({ ...given, sites: given.sites.filter((x) => x !== id) }) }))].map(
            ({ key, clear }) => (
              <li key={key}>
                <label className="flex items-center gap-3 min-h-12 px-3.5 cursor-pointer">
                  <input type="checkbox" checked onChange={clear} className={box} />
                  <span className="flex-1 text-body font-[600] text-ink">{key}</span>
                  <span className="text-detail text-warn">Not in the site list</span>
                </label>
              </li>
            ),
          )}
        </ul>
      )}
    </fieldset>
  );
}

function AreaRow({ group: g, given, open, onOpen, onChange }: { group: SiteGroup; given: Given; open: boolean; onOpen: () => void; onChange: (given: Given) => void }) {
  const id = useId();
  const state = areaState(given, g);
  const on = g.sites.filter((s) => siteOn(given, g, s.id)).length;
  const name = g.area ?? 'No area';
  const sites = plural(g.sites.length, 'site');
  const count = state === 'on' ? `Whole area, ${sites}` : state === 'mixed' ? `${on.toLocaleString()} of ${sites}` : sites;
  const area = g.area;
  return (
    <li>
      <div className="flex items-center gap-3 min-h-12 px-3.5">
        {area === null ? (
          <span className={`flex-1 text-body text-ink ${on ? 'font-[600]' : ''}`}>{name}</span>
        ) : (
          <label className="flex flex-1 items-center gap-3 min-h-12 cursor-pointer">
            <input
              type="checkbox"
              checked={state === 'on'}
              ref={(el) => {
                if (el) el.indeterminate = state === 'mixed';
              }}
              onChange={() => onChange(toggleArea(given, { ...g, area }))}
              className={box}
            />
            <span className={`flex-1 text-body text-ink ${state === 'off' ? '' : 'font-[600]'}`}>{name}</span>
          </label>
        )}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onOpen}
          className={`shrink-0 inline-flex items-center gap-2 h-10 px-2 text-detail text-inkSoft hover:text-ink ${focusRing}`}
        >
          {count}
          <span className="sr-only"> in {name}</span>
          <span aria-hidden>{open ? '▴' : '▾'}</span>
        </button>
      </div>
      {open && (
        <ul id={id} className="border-t border-ruleSoft pb-1">
          {g.sites.map((s) => {
            const checked = siteOn(given, g, s.id);
            return (
              <li key={s.id}>
                <label className="flex items-center gap-3 min-h-11 pl-11 pr-3.5 cursor-pointer">
                  <input type="checkbox" checked={checked} onChange={() => onChange(toggleSite(given, g, s.id))} className={box} />
                  <span className={`flex-1 min-w-0 text-body text-ink ${checked ? 'font-[600]' : ''}`}>{s.name}</span>
                  <span className="font-mono text-small text-inkSoft">{s.id}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

/** Photos taken from one day to another, both optional. */
function DateRange({ dates, inputs, onChange }: { dates: Dates; inputs: DateInputs; onChange: (dates: Dates) => void }) {
  const id = useId();
  const day = (field: keyof Dates, label: string) => (
    <label className="flex flex-1 basis-44 items-center gap-2 text-body text-ink">
      {label}
      <input ref={inputs[field]} type="date" min={FIRST_DAY} value={dates[field] ?? ''} aria-describedby={`${id}-hint`} onChange={(e) => onChange({ ...dates, [field]: e.target.value || null })} className={inputClass} />
    </label>
  );
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className={`${kicker} mb-1.5`}>Photos taken</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {day('dataFrom', 'from')}
        {day('dataTo', 'to')}
      </div>
      <span id={`${id}-hint`} className="text-small text-inkSoft">
        Optional. Of others' uploads, they see only photos taken on these days. Leave a date empty for no limit.
      </span>
    </fieldset>
  );
}

function Rename({ person: p, onRename, onClose }: { person: Person; onRename: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(p.name);
  return (
    <EditDialog
      title={`Rename ${p.name}`}
      dirty={name.trim() !== p.name}
      problem={() => (name.trim() ? null : 'Give the person a name.')}
      onSave={() => onRename(name.trim())}
      onClose={onClose}
    >
      <TextField label="Name" hint="The login name stays the same." value={name} onText={setName} data-autofocus />
    </EditDialog>
  );
}

/** Closes only with its own button: a stray click or Escape would lose the password, and Back or a reload asks first. */
function ShownOnce({ name, code, password, own, onDone }: Shown & { own: boolean; onDone: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const [done, setDone] = useState(false);
  useUnsaved(!done, "Leave this password? It won't be shown again.");
  // Only once the guard above is off, since signing out asks it too.
  useEffect(() => {
    if (done) onDone();
  }, [done]);
  const copy = () =>
    navigator.clipboard.writeText(password).then(
      () => setCopied('yes'),
      () => setCopied('failed'),
    );
  const title = own ? 'Your new password' : `Password for ${name}`;
  return (
    <Dialog label={title} onClose={() => {}}>
      <h2 className="border-b border-rule px-5 py-4 font-display text-body font-[600] text-ink">{title}</h2>
      <div className="flex flex-col gap-5 px-5 py-5">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 items-baseline border border-rule bg-panel px-4 py-3">
          <dt className="text-small text-inkSoft">Login name</dt>
          <dd className="font-mono text-body text-ink break-all">{code}</dd>
          <dt className="text-small text-inkSoft">Password</dt>
          <dd className="font-mono text-body text-ink break-words select-all" data-testid="password">
            {password}
          </dd>
        </dl>
        <p className="text-body text-ink">
          This password won't be shown again. {own ? "Copy it now. You'll be signed out, then you sign in again with it." : `Copy it now and give it to ${name}. If it's lost, you can make a new one.`}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={copy} className={bigPrimary}>
            {copied === 'yes' ? 'Copied ✓' : 'Copy password'}
          </button>
          <button onClick={() => setDone(true)} className={bigSecondary}>
            {own ? 'Sign out' : 'Done'}
          </button>
        </div>
        {copied === 'failed' && <Problem>Copying didn't work. Select the password above and copy it by hand.</Problem>}
      </div>
    </Dialog>
  );
}
