import { useCallback, useEffect, useState } from 'react';
import { Dialog, bigPrimary, bigSecondary } from '@sparcd/auth-ui';
import { isPersonCode, type Session } from '@sparcd/bucket';
import { addPerson, changePerson, listPeople, newPassword, reason, type Person } from './gate';
import { ConfirmDialog, EditDialog, Page, Problem, TextField, Waiting, mainButton, smallButton } from './ui';

type Open = { what: 'add' } | { what: 'rename' | 'password' | 'pause'; person: Person };
type Shown = { code: string; name: string; password: string };

export function People({ session, signOut }: { session: Session; signOut: () => void }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const close = () => setOpen(null);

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
  }, [load]);

  const change = async (code: string, fields: Parameters<typeof changePerson>[2]) => {
    await changePerson(session, code, fields);
    await load();
  };

  const ownPassword = shown?.code === session.code;
  return (
    <Page
      title="People"
      summary="Everyone who can sign in to upload and tag photos."
      action={
        people && (
          <button onClick={() => setOpen({ what: 'add' })} className={mainButton}>
            Add a person
          </button>
        )
      }
    >
      {!people ? (
        <Waiting failed={failed} />
      ) : (
        <>
          {failed && <Problem>{failed}</Problem>}
          <ul className="bg-panel border border-rule divide-y divide-rule">
            {people.map((p) => (
              <PersonRow key={p.code} person={p} self={p.code === session.code} onOpen={(what) => setOpen({ what, person: p })} />
            ))}
          </ul>
        </>
      )}

      {open?.what === 'add' && (
        <AddPerson
          people={people!}
          onAdd={async (code, name) => {
            setShown({ code, name, password: await addPerson(session, code, name) });
            void load();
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
      {open?.what === 'pause' && <PauseOrResume person={open.person} onChange={(status) => change(open.person.code, { status })} onClose={close} />}
      {shown && !open && <ShownOnce {...shown} own={ownPassword} onDone={ownPassword ? signOut : () => setShown(null)} />}
    </Page>
  );
}

function PersonRow({ person: p, self, onOpen }: { person: Person; self: boolean; onOpen: (what: 'rename' | 'password' | 'pause') => void }) {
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
        {locked && <p className="text-small text-inkSoft">Other admins can be changed only with the server command.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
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

function AddPerson({ people, onAdd, onClose }: { people: Person[]; onAdd: (code: string, name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const problem = () => {
    if (!name.trim()) return 'Give the person a name.';
    if (people.some((p) => p.code === code)) return `${code} is already someone's login name.`;
    if (!isPersonCode(code)) return "A login name is 2 to 20 lowercase letters and digits and starts with a letter. It can't be settings, gate or admin.";
    return null;
  };
  return (
    <EditDialog title="Add a person" saveLabel="Add" dirty={!!(name || code)} problem={problem} onSave={() => onAdd(code, name.trim())} onClose={onClose}>
      <TextField label="Name" hint="As the rest of the lab knows them." value={name} onText={setName} data-autofocus />
      <TextField label="Login name" hint="Short and easy to type, such as ana. It can't be changed later." value={code} onText={(t) => setCode(t.trim().toLowerCase())} autoCapitalize="none" />
    </EditDialog>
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
