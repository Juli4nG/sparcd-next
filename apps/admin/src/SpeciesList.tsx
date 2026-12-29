import { useMemo, useState } from 'react';
import { focusRing } from '@sparcd/auth-ui';
import type { Session, Species } from '@sparcd/bucket';
import {
  indexOfSpecies,
  keyName,
  putSpecies,
  readSpecies,
  SCIENTIFIC_STAYS,
  setExpired,
  SHIFT,
  speciesOf,
  speciesProblem,
  TYPES,
  writeSpecies,
  type Entry,
} from './speciesEntries';
import { GateError } from './gate';
import { ConfirmDialog, EditDialog, Field, Page, Search, TextField, Waiting, inputClass, kicker, mainButton, smallButton } from './ui';
import { useSettingsFile, type Settings } from './useSettingsFile';

const typeName = (type: Species['observationType']) => TYPES.find(([t]) => t === type)?.[1] ?? type;
const GONE = 'Someone else took this species off the list. Close this and add it again if it should stay.';

type Open = { what: 'add' } | { what: 'edit' | 'archive' | 'bring back' | 'remove'; species: Species };

export function SpeciesList({ session }: { session: Session }) {
  const { settings, failed } = useSettingsFile(session, 'species.json');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  const entries = useMemo(() => readSpecies(settings?.text ?? null), [settings?.text]);
  const list = useMemo(() => entries.map(speciesOf), [entries]);
  const q = query.trim().toLowerCase();
  const shown = list.filter((s) => `${s.name}\n${s.scientificName}`.toLowerCase().includes(q));
  const current = shown.filter((s) => !s.expired);
  const expired = shown.filter((s) => s.expired);
  const expiredCount = list.filter((s) => s.expired).length;
  const close = () => setOpen(null);
  /** Saves `change` made to the entry the dialog is about; one someone else removed meanwhile is left alone. */
  const saveEntry = (s: Species, change: (entries: Entry[], index: number) => Entry[]) => async () => {
    const index = indexOfSpecies(entries, s.scientificName);
    if (index >= 0) await settings!.save(writeSpecies(change(entries, index)));
  };
  const row = (s: Species) => (
    <li key={s.scientificName} data-testid="species-row" className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
      <Picture key={s.speciesIconURL} url={s.speciesIconURL} />
      <div className="min-w-0 flex-1">
        <p className={`truncate text-body font-[600] ${s.expired ? 'text-inkSoft' : 'text-ink'}`}>{s.name}</p>
        <p className="truncate font-display italic text-detail text-inkSoft">{s.scientificName}</p>
      </div>
      <span className="text-small text-inkSoft">{typeName(s.observationType)}</span>
      <span className="shrink-0 w-14 h-8 flex justify-end">
        {s.keyBinding && !s.expired && (
          <kbd title={`Key ${keyName(s.keyBinding)}`} className="min-w-8 h-8 px-1.5 grid place-items-center border border-rule font-mono text-small text-ink">
            {keyName(s.keyBinding)}
          </kbd>
        )}
      </span>
      <div className="max-sm:w-full flex gap-2">
        <button aria-label={`Edit ${s.name}`} onClick={() => setOpen({ what: 'edit', species: s })} className={smallButton}>
          Edit
        </button>
        {s.expired ? (
          <>
            <button aria-label={`Bring back ${s.name}`} onClick={() => setOpen({ what: 'bring back', species: s })} className={smallButton}>
              Bring back
            </button>
            <button aria-label={`Remove ${s.name}`} onClick={() => setOpen({ what: 'remove', species: s })} className={smallButton}>
              Remove
            </button>
          </>
        ) : (
          // The lab's blank entry only names "Nothing in the photo", which the Tagger always offers.
          s.observationType !== 'blank' && (
            <button aria-label={`Archive ${s.name}`} onClick={() => setOpen({ what: 'archive', species: s })} className={smallButton}>
              Archive
            </button>
          )
        )}
      </div>
    </li>
  );

  return (
    <Page
      title="Species"
      summary={
        settings &&
        `${(list.length - expiredCount).toLocaleString()} on the list people tag from.${expiredCount ? ` ${expiredCount.toLocaleString()} archived.` : ''}`
      }
      action={
        settings && (
          <button onClick={() => setOpen({ what: 'add' })} className={mainButton}>
            Add a species
          </button>
        )
      }
    >
      {!settings ? (
        <Waiting failed={failed} />
      ) : (
        <>
          <Search label="Find a species" query={query} onQuery={setQuery} />
          {!shown.length && <p className="text-body text-inkSoft">{q ? 'No species match.' : 'No species yet.'}</p>}
          {!!current.length && <ul className="bg-panel border border-rule divide-y divide-rule">{current.map(row)}</ul>}
          {!!expired.length && (
            <section aria-label="Archived species" className="flex flex-col gap-2">
              <h2 className={kicker}>Archived: not tagged any more, still named in searches and reports</h2>
              <ul className="bg-panel border border-rule divide-y divide-rule">{expired.map(row)}</ul>
            </section>
          )}
        </>
      )}

      {settings && (open?.what === 'add' || open?.what === 'edit') && (
        <EditSpecies settings={settings} entries={entries} before={open.what === 'edit' ? open.species : undefined} onClose={close} />
      )}
      {settings && open?.what === 'archive' && (
        <ConfirmDialog title={`Archive ${open.species.name}?`} yes="Archive" onReload={settings.reload} onYes={saveEntry(open.species, (e, i) => setExpired(e, i, true))} onClose={close}>
          <p>
            People can't tag it any more. Photos already tagged as {open.species.name} keep that tag and its name, in the Tagger and the Explorer.
            {open.species.keyBinding && ` Its key, ${keyName(open.species.keyBinding)}, becomes free.`}
          </p>
          <p>You can bring it back later.</p>
        </ConfirmDialog>
      )}
      {settings && open?.what === 'bring back' && (
        <ConfirmDialog title={`Bring back ${open.species.name}?`} yes="Bring back" onReload={settings.reload} onYes={saveEntry(open.species, (e, i) => setExpired(e, i, false))} onClose={close}>
          <p>People can tag it again.</p>
        </ConfirmDialog>
      )}
      {settings && open?.what === 'remove' && (
        <ConfirmDialog
          title={`Remove ${open.species.name}?`}
          yes="Remove"
          onReload={settings.reload}
          onYes={saveEntry(open.species, (e, i) => {
            // Someone may have brought it back since this opened; only an archived species is removed here.
            if (!speciesOf(e[i]).expired) throw new GateError(409, `Someone brought ${open.species.name} back meanwhile, so it stays on the list.`);
            return e.filter((_, j) => j !== i);
          })}
          onClose={close}
        >
          <p>
            Photos already tagged as {open.species.name} keep that tag, but the Tagger and the Explorer will show it only as {open.species.scientificName}.
          </p>
        </ConfirmDialog>
      )}
    </Page>
  );
}

const EMPTY: Species = { name: '', scientificName: '', speciesIconURL: '', keyBinding: null, observationType: 'animal' };

function EditSpecies({ settings, entries, before, onClose }: { settings: Settings; entries: Entry[]; before?: Species; onClose: () => void }) {
  const [form, setForm] = useState<Species>(before ?? EMPTY);
  const set = (change: Partial<Species>) => setForm((f) => ({ ...f, ...change }));
  const next: Species = {
    ...form,
    name: form.name.trim(),
    scientificName: form.scientificName.trim(),
    speciesIconURL: form.speciesIconURL.trim(),
    keyBinding: form.keyBinding?.trim() || null,
  };
  const index = before && indexOfSpecies(entries, before.scientificName);
  const shift = form.keyBinding === SHIFT;
  return (
    <EditDialog
      title={before ? `Edit ${before.name}` : 'Add a species'}
      dirty={JSON.stringify(next) !== JSON.stringify(before ?? EMPTY)}
      problem={() => (index === -1 ? GONE : speciesProblem(entries, next, index))}
      onSave={() => settings.save(writeSpecies(putSpecies(entries, next, index)))}
      onReload={async () => {
        await settings.reload();
        // The open form holds the older record, and saving it would undo the other person's change.
        if (before) onClose();
      }}
      onClose={onClose}
    >
      <TextField label="Name" value={form.name} onText={(name) => set({ name })} data-autofocus />
      <TextField
        label="Scientific name"
        hint={before ? SCIENTIFIC_STAYS : 'Tags are stored under this name, so it can’t change later.'}
        value={form.scientificName}
        onText={(scientificName) => set({ scientificName })}
        readOnly={!!before}
      />
      <div className="grid sm:grid-cols-2 gap-5">
        <Field label="Key" hint="Optional. One letter, or Shift. Pressing it in the Tagger tags this species.">
          {(ids) => (
            <div className="flex gap-2">
              <input
                {...ids}
                value={shift ? '' : (form.keyBinding ?? '')}
                onChange={(e) => set({ keyBinding: e.target.value || null })}
                maxLength={1}
                autoComplete="off"
                spellCheck={false}
                className={`${inputClass} min-w-0`}
              />
              <button
                type="button"
                aria-pressed={shift}
                onClick={() => set({ keyBinding: shift ? null : SHIFT })}
                className={`shrink-0 h-11 px-4 border text-body ${shift ? 'bg-ink border-ink text-paper' : 'bg-panel border-rule text-ink hover:bg-paperHover'} ${focusRing}`}
              >
                Shift
              </button>
            </div>
          )}
        </Field>
        <Field label="Type">
          {(ids) => (
          <select {...ids} value={form.observationType} onChange={(e) => set({ observationType: e.target.value as Species['observationType'] })} className={inputClass}>
            {TYPES.map(([type, label]) => (
              <option key={type} value={type}>
                {label}
              </option>
            ))}
          </select>
          )}
        </Field>
      </div>
      <div className="flex items-start gap-4">
        <div className="flex-1 min-w-0">
          <TextField label="Picture" hint="Optional. The web address of a picture." value={form.speciesIconURL} onText={(speciesIconURL) => set({ speciesIconURL })} inputMode="url" />
        </div>
        <div className="pt-[22px]">
          <Picture key={next.speciesIconURL} url={next.speciesIconURL} />
        </div>
      </div>
    </EditDialog>
  );
}

/** The species picture, or an empty frame of the same size. */
function Picture({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) return <span aria-hidden className="block shrink-0 w-11 h-11 border border-ruleSoft" />;
  return <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} className="shrink-0 w-11 h-11 object-cover" />;
}
