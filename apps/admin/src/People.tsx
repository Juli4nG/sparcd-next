import { useCallback, useEffect, useState } from 'react';
import { Dialog, bigPrimary, bigSecondary, focusRing } from '@sparcd/auth-ui';
import { isPersonCode, parseLab, type Session } from '@sparcd/bucket';
import { accessSummary, labAreas, type Area } from './access';
import { GateError, addPerson, changePerson, listPeople, newPassword, readSettings, reason, type Access, type Person, type SettingsFile } from './gate';
import { Check, ConfirmDialog, EditDialog, Page, Problem, TextField, Waiting, kicker, mainButton, plural, smallButton } from './ui';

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

export const readAreas = (session: Session) => readParsed(session, 'sites.csv', 'site list', labAreas);
export const readLabTagging = (session: Session) =>
  readParsed(session, 'lab.json', 'lab settings', (text) => text !== null && parseLab(text).labTagging === true);

export function People({ session, signOut }: { session: Session; signOut: () => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [areas, setAreas] = useState<Area[] | null>(null);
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
    readAreas(session).then(setAreas, failed);
    readLabTagging(session).then(setLabTagging, failed);
  }, [load, session]);

  return <PeopleView session={session} signOut={signOut} people={people} areas={areas} labTagging={labTagging} failed={settingsFailed ?? failed} reload={load} />;
}

/** The page with what has loaded so far. Adding a person and changing access wait for the people, the lab's areas and lab.json. */
export function PeopleView({ session, signOut, people, areas, labTagging, failed, reload }: {
  session: Session;
  signOut: () => void;
  people: Person[] | null;
  areas: Area[] | null;
  labTagging: boolean | null;
  failed: string | null;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState<Open | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const close = () => setOpen(null);
  const ready = people !== null && areas !== null && labTagging !== null;

  const change = async (code: string, fields: Parameters<typeof changePerson>[2]) => {
    await changePerson(session, code, fields);
    await reload();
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
              <PersonRow key={p.code} person={p} self={p.code === session.code} labTagging={labTagging} onOpen={(what) => setOpen({ what, person: p })} />
            ))}
          </ul>
        </>
      )}

      {open?.what === 'add' && ready && (
        <AddPerson
          people={people}
          areas={areas}
          onAdd={async (code, name, access) => {
            setShown({ code, name, password: await addPerson(session, code, name, access) });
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
          }}
          onClose={close}
        >
          <p>The old password stops working right away.</p>
          {open.person.code === session.code && <p>This is your own password. You'll be signed out, then sign in again with the new one.</p>}
        </ConfirmDialog>
      )}
      {open?.what === 'access' && ready && <AccessDialog person={open.person} areas={areas} onSave={(access) => change(open.person.code, access)} onClose={close} />}
      {open?.what === 'pause' && <PauseOrResume person={open.person} onChange={(status) => change(open.person.code, { status })} onClose={close} />}
      {shown && !open && <ShownOnce {...shown} own={ownPassword} onDone={ownPassword ? signOut : () => setShown(null)} />}
    </Page>
  );
}

function PersonRow({ person: p, self, labTagging, onOpen }: {
  person: Person;
  self: boolean;
  labTagging: boolean;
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
        <p data-testid="access" className="text-detail text-ink">{accessSummary(p, labTagging)}</p>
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

const KINDS = [
  { partner: false, label: 'Volunteer', hint: 'Uploads photos, and sees and tags their own.' },
  { partner: true, label: 'Partner', hint: 'Sees the areas you pick in the Explorer. Uploads nothing.' },
];

function AddPerson({ people, areas, onAdd, onClose }: { people: Person[]; areas: Area[]; onAdd: (code: string, name: string, access: Partial<Access>) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [partner, setPartner] = useState(false);
  const [seen, setSeen] = useState<string[]>([]);
  const problem = () => {
    if (!name.trim()) return 'Give the person a name.';
    if (people.some((p) => p.code === code)) return `${code} is already someone's login name.`;
    if (!isPersonCode(code)) return "A login name is 2 to 20 lowercase letters and digits and starts with a letter. It can't be settings, gate or admin.";
    return null;
  };
  return (
    <EditDialog
      title="Add a person"
      saveLabel="Add"
      dirty={!!(name || code)}
      problem={problem}
      onSave={() => onAdd(code, name.trim(), partner ? { canUpload: false, areas: seen } : {})}
      onClose={onClose}
    >
      <TextField label="Name" hint="As the rest of the lab knows them." value={name} onText={setName} data-autofocus />
      <TextField label="Login name" hint="Short and easy to type, such as ana. It can't be changed later." value={code} onText={(t) => setCode(t.trim().toLowerCase())} autoCapitalize="none" />
      <fieldset className="flex flex-col gap-1.5">
        <legend className={`${kicker} mb-1.5`}>Kind</legend>
        <div className="border border-rule bg-panel divide-y divide-ruleSoft">
          {KINDS.map((k) => (
            <label key={k.label} className="flex items-start gap-3 px-3.5 py-3 cursor-pointer">
              <input type="radio" name="kind" checked={partner === k.partner} onChange={() => setPartner(k.partner)} className={`mt-0.5 shrink-0 w-5 h-5 accent-accent ${focusRing}`} />
              <span className="flex flex-col gap-0.5">
                <span className="text-body font-[600] text-ink">{k.label}</span>
                <span className="text-small text-inkSoft">{k.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {partner && <AreaPicker label="Sees these areas" areas={areas} chosen={seen} onChange={setSeen} />}
    </EditDialog>
  );
}

/** A person's access, besides their own uploads (GATE.md, Area access). Admins have everything and never get here. */
function AccessDialog({ person: p, areas, onSave, onClose }: { person: Person; areas: Area[]; onSave: (access: Access) => Promise<void>; onClose: () => void }) {
  const [canUpload, setCanUpload] = useState(p.canUpload);
  const [seen, setSeen] = useState(p.areas);
  const [tags, setTags] = useState(p.areaAccess === 'tag');
  // A login that only views writes no tags, so tagging needs uploads on as well as an area.
  const canTag = canUpload && seen.length > 0;
  const areaAccess = tags && canTag ? 'tag' : 'view';
  const dirty = canUpload !== p.canUpload || areaAccess !== p.areaAccess || seen.join('\n') !== p.areas.join('\n');
  const gone = seen.filter((a) => !areas.some((x) => x.name === a));
  return (
    <EditDialog
      title={`Access for ${p.name}`}
      dirty={dirty}
      problem={() => (gone.length ? `${gone.join(', ')} ${gone.length === 1 ? "isn't an area" : "aren't areas"} in the site list any more. Clear ${gone.length === 1 ? 'it' : 'them'} to save.` : null)}
      onSave={() => onSave({ canUpload, areas: seen, areaAccess })}
      onClose={onClose}
    >
      <Check label="Uploads photos" checked={canUpload} onChange={setCanUpload}>
        With this off, the login only views data in the Explorer.
      </Check>
      <AreaPicker label="Also sees these areas" areas={areas} chosen={seen} onChange={setSeen} />
      <Check label="Can tag them" checked={areaAccess === 'tag'} disabled={!canTag} onChange={setTags}>
        Tags photos in other people's uploads in these areas, except photos marked as having people.
      </Check>
    </EditDialog>
  );
}

/** The lab's areas to tick, with any chosen one the site list no longer has, so it can be cleared. */
function AreaPicker({ label, areas, chosen, onChange }: { label: string; areas: Area[]; chosen: string[]; onChange: (areas: string[]) => void }) {
  const all = [...areas, ...chosen.filter((a) => !areas.some((x) => x.name === a)).map((name) => ({ name, sites: 0 }))];
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className={`${kicker} mb-1.5`}>{label}</legend>
      {all.length ? (
        <ul className="border border-rule bg-panel divide-y divide-ruleSoft">
          {all.map((a) => {
            const on = chosen.includes(a.name);
            return (
              <li key={a.name}>
                <label className="flex items-center gap-3 min-h-12 px-3.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => onChange(on ? chosen.filter((c) => c !== a.name) : [...chosen, a.name])}
                    className={`shrink-0 w-5 h-5 accent-accent ${focusRing}`}
                  />
                  <span className={`flex-1 text-body text-ink ${on ? 'font-[600]' : ''}`}>{a.name}</span>
                  <span className={`text-detail ${a.sites ? 'text-inkSoft' : 'text-warn'}`}>{a.sites ? plural(a.sites, 'site') : 'Not in the site list'}</span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-small text-inkSoft">The lab's sites have no areas yet. Give sites a range or area on the Sites page.</p>
      )}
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

/** Closes only with its own button: a stray click or Escape would lose the password. */
function ShownOnce({ name, code, password, own, onDone }: Shown & { own: boolean; onDone: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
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
          <button onClick={onDone} className={bigSecondary}>
            {own ? 'Sign out' : 'Done'}
          </button>
        </div>
        {copied === 'failed' && <Problem>Copying didn't work. Select the password above and copy it by hand.</Problem>}
      </div>
    </Dialog>
  );
}
