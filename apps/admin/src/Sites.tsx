import { useMemo, useState } from 'react';
import type { Session } from '@sparcd/bucket';
import { formOf, putSite, rangesOf, readSites, removeSite, sameRange, siteId, siteProblem, splitPosition, writeSites, type SiteForm, type SiteList } from './siteList';
import { ConfirmDialog, EditDialog, Field, Page, Search, TextField, Waiting, inputClass, mainButton, smallButton } from './ui';
import { useSettingsFile, type Settings } from './useSettingsFile';

const GONE = 'Someone else took this site off the list. Close this and add it again if it should stay.';

type Open = { what: 'add' } | { what: 'edit' | 'remove'; site: SiteForm };

export function Sites({ session }: { session: Session }) {
  const { settings, failed } = useSettingsFile(session, 'sites.csv');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Open | null>(null);
  const list = useMemo(() => readSites(settings?.text ?? null), [settings?.text]);
  const q = query.trim().toLowerCase();
  const shown = list.rows.map(formOf).filter((s) => `${s.locationName}\n${s.locationID}\n${s.range}`.toLowerCase().includes(q));
  const close = () => setOpen(null);

  return (
    <Page
      title="Sites"
      summary={settings && `${list.rows.length.toLocaleString()} on the lab's list, with exact positions.`}
      action={
        settings && (
          <button onClick={() => setOpen({ what: 'add' })} className={mainButton}>
            Add a site
          </button>
        )
      }
    >
      {!settings ? (
        <Waiting failed={failed} />
      ) : (
        <>
          <Search label="Find a site" query={query} onQuery={setQuery} />
          {!shown.length && <p className="text-body text-inkSoft">{q ? 'No sites match.' : 'No sites yet.'}</p>}
          {!!shown.length && (
            <ul className="bg-panel border border-rule divide-y divide-rule">
              {shown.map((site) => (
                <li key={site.locationID} data-testid="site-row" className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5">
                  <div className="min-w-0 flex-1 basis-52">
                    <p className="truncate text-body font-[600] text-ink">{site.locationName}</p>
                    <p className="truncate text-small text-inkSoft">
                      {site.range && `${site.range} · `}
                      <span className="font-mono">{site.locationID}</span>
                    </p>
                  </div>
                  <p className="font-mono text-detail text-ink tabular-nums">
                    {site.latitude}, {site.longitude}
                  </p>
                  <div className="max-sm:w-full flex gap-2">
                    <button aria-label={`Edit ${site.locationName}`} onClick={() => setOpen({ what: 'edit', site })} className={smallButton}>
                      Edit
                    </button>
                    <button aria-label={`Remove ${site.locationName}`} onClick={() => setOpen({ what: 'remove', site })} className={smallButton}>
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {settings && (open?.what === 'add' || open?.what === 'edit') && (
        <EditSite settings={settings} list={list} before={open.what === 'edit' ? open.site : undefined} onClose={close} />
      )}
      {settings && open?.what === 'remove' && (
        <ConfirmDialog
          title={`Remove ${open.site.locationName}?`}
          yes="Remove"
          onReload={settings.reload}
          onYes={() => settings.save(writeSites(removeSite(list, open.site.locationID)))}
          onClose={close}
        >
          <p>People won't be able to pick it for new uploads. Uploads already made there keep their site.</p>
        </ConfirmDialog>
      )}
    </Page>
  );
}

const EMPTY: SiteForm = { locationID: '', locationName: '', latitude: '', longitude: '', range: '' };
/** The choice that opens a field for an area the list doesn't have yet. An area's name can't hold a | (siteProblem). */
const NEW = '|';

function EditSite({ settings, list, before, onClose }: { settings: Settings; list: SiteList; before?: SiteForm; onClose: () => void }) {
  const [form, setForm] = useState<SiteForm>(before ?? EMPTY);
  /** The ID follows the name until someone types their own. */
  const [ownId, setOwnId] = useState(false);
  const set = (change: Partial<SiteForm>) => setForm((f) => ({ ...f, ...change }));
  const next = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()])) as SiteForm;
  const gone = before && !list.rows.some((r) => r.locationID.trim() === before.locationID);
  const ranges = useMemo(() => rangesOf(list), [list]);
  const [choice, setChoice] = useState(form.range);
  const [typed, setTyped] = useState('');
  const match = choice === NEW && ranges.includes(sameRange(ranges, typed)) ? sameRange(ranges, typed) : null;
  const position = (key: 'latitude' | 'longitude', label: string, hint: string) => (
    <TextField
      label={label}
      hint={hint}
      value={form[key]}
      onText={(text) => set({ [key]: text })}
      onPaste={(e) => {
        const pair = splitPosition(e.clipboardData.getData('text'));
        if (!pair) return;
        e.preventDefault();
        set(pair);
      }}
    />
  );
  return (
    <EditDialog
      title={before ? `Edit ${before.locationName}` : 'Add a site'}
      dirty={JSON.stringify(next) !== JSON.stringify(before ?? EMPTY)}
      problem={() => (gone ? GONE : choice === NEW && !typed.trim() ? 'Give the new area a name.' : siteProblem(list, next, before?.locationID))}
      onSave={() => settings.save(writeSites(putSite(list, next, before?.locationID)))}
      onReload={async () => {
        await settings.reload();
        // The open form holds the older record, and saving it would undo the other person's change.
        if (before) onClose();
      }}
      onClose={onClose}
    >
      <TextField
        label="Name"
        value={form.locationName}
        onText={(locationName) => set(before || ownId ? { locationName } : { locationName, locationID: siteId(locationName) })}
        data-autofocus
      />
      <TextField
        label="Site ID"
        hint={before ? "It's part of every upload made here, so it can't change." : "It can't change once the site is saved."}
        value={form.locationID}
        disabled={!!before}
        autoCapitalize="none"
        onText={(locationID) => {
          setOwnId(true);
          set({ locationID });
        }}
      />
      <div className="grid sm:grid-cols-2 gap-5">
        {position('latitude', 'Latitude', 'Such as 31.84213')}
        {position('longitude', 'Longitude', 'Such as -110.61942')}
      </div>
      <Field label="Range or area" hint="Groups sites together. A person can be given a whole area at once.">
        {(ids) => (
          <select
            {...ids}
            value={choice}
            onChange={(e) => {
              setChoice(e.target.value);
              set({ range: e.target.value === NEW ? sameRange(ranges, typed) : e.target.value });
            }}
            className={inputClass}
          >
            <option value="">No area</option>
            {ranges.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
            <option value={NEW}>New area…</option>
          </select>
        )}
      </Field>
      {choice === NEW && (
        <TextField
          label="New area"
          hint={match ? `Saved as ${match}, the area already on the list.` : 'Such as East Range.'}
          value={typed}
          onText={(text) => {
            setTyped(text);
            set({ range: sameRange(ranges, text) });
          }}
        />
      )}
      {before && <p className="text-small text-inkSoft">Uploads already made here keep the name and position they were made with.</p>}
    </EditDialog>
  );
}
