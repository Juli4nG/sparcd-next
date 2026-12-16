import { useId, useState, type ReactNode } from 'react';
import { bigPrimary, focusRing } from '@sparcd/auth-ui';
import { parseLab, type Session } from '@sparcd/bucket';
import { EMPTY_LAB, ROUNDING, SHARE_LINKS, formOfLab, labProblem, mergeLab, type LabForm } from './lab';
import { Field, Page, SaveError, TextField, Waiting, inputClass, useSave } from './ui';
import { useUnsaved } from './unsaved';
import { useSettingsFile, type Settings } from './useSettingsFile';

export function LabSettings({ session }: { session: Session }) {
  const { settings, failed } = useSettingsFile(session, 'lab.json');
  return (
    <Page title="Lab settings" summary="People get a change the next time they open or reload an app.">
      {settings ? <LabFormView settings={settings} /> : <Waiting failed={failed} />}
    </Page>
  );
}

function LabFormView({ settings }: { settings: Settings }) {
  const text = settings.text ?? EMPTY_LAB;
  /** Only what was changed here, so loading the latest keeps it and takes the rest from what is stored. */
  const [changes, setChanges] = useState<Partial<LabForm>>({});
  const [saved, setSaved] = useState(false);
  const save = useSave();
  const form = { ...formOfLab(parseLab(text)), ...changes };
  const next = mergeLab(text, form);
  const dirty = next !== text;
  useUnsaved(dirty);

  const set = (change: Partial<LabForm>) => {
    setSaved(false);
    setChanges((c) => ({ ...c, ...change }));
  };
  const submit = async () => {
    const problem = labProblem(form);
    if (problem) return save.fail(problem);
    if (await save.run(() => settings.save(next))) {
      setChanges({});
      setSaved(true);
    }
  };
  const zones = Intl.supportedValuesOf('timeZone');

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !save.busy) void submit();
      }}
    >
      <fieldset disabled={save.busy} className="flex flex-col gap-5">
        <div className="bg-panel border border-rule divide-y divide-rule [&>*]:px-4 [&>*]:py-5">
          <div className="grid sm:grid-cols-2 gap-5">
            <TextField label="Lab name" value={form.title} onText={(title) => set({ title })} />
            <Field label="Time zone" hint="For photos whose camera didn't record one.">
              {(ids) => (
              <select {...ids} value={form.timeZone} onChange={(e) => set({ timeZone: e.target.value })} className={inputClass}>
                {(zones.includes(form.timeZone) ? zones : [form.timeZone, ...zones]).map((z) => (
                  <option key={z} value={z}>
                    {z.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
              )}
            </Field>
          </div>

          <div className="flex flex-col gap-2">
            <div className="sm:w-1/2 sm:pr-2.5">
              <Field label="Round site positions">
                {(ids) => (
                <select {...ids} value={form.decimals ?? ''} onChange={(e) => set({ decimals: e.target.value === '' ? null : Number(e.target.value) })} className={inputClass}>
                  {ROUNDING.map(([decimals, label]) => (
                    <option key={label} value={decimals ?? ''}>
                      {label}
                    </option>
                  ))}
                </select>
                )}
              </Field>
            </div>
            <p className="text-small text-inkSoft max-w-[44rem]">
              {form.decimals === null
                ? "Everyone who signs in sees exactly where the lab's sites are."
                : 'People see roughly where a site is, not exactly where the camera stands. Admins still see exact positions on the Sites page.'}{' '}
              Uploads already made keep the position they were made with.
            </p>
          </div>

          <Check label="Volunteers may add their own sites" checked={form.volunteerSites} onChange={(volunteerSites) => set({ volunteerSites })}>
            With this off, people pick only from the lab's site list.
          </Check>

          <Check label="Tag together as a lab" checked={form.labTagging} onChange={(labTagging) => set({ labTagging })}>
            With this on, everyone who signs in can see and tag everyone's photos, except photos marked as having people. Those stay with their owner and the lab's admins. Admins see and tag everyone's uploads either way.{' '}
            {form.decimals === null ? (
              <strong className="font-[600] text-warn">Site rounding is off, so they also see the exact position of every upload, including sites volunteers added.</strong>
            ) : (
              'Other people see only rounded positions, including for sites volunteers added.'
            )}
          </Check>

          <div>
            <div className="sm:w-1/2 sm:pr-2.5">
              <Field label="Who can make share links" hint="A share link lets someone else tag one upload for 7 days.">
                {(ids) => (
                <select {...ids} value={form.shareLinks} onChange={(e) => set({ shareLinks: e.target.value as LabForm['shareLinks'] })} className={inputClass}>
                  {SHARE_LINKS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                )}
              </Field>
            </div>
          </div>
        </div>

        <SaveError save={save} onReload={settings.reload} />
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" disabled={!dirty} className={bigPrimary}>
            {save.busy ? 'Saving…' : 'Save changes'}
          </button>
          <p role="status" className={`text-body ${dirty ? 'text-inkSoft' : 'text-ok'}`}>
            {dirty && !save.busy ? 'Not saved yet.' : saved && !dirty ? 'Saved.' : ''}
          </p>
        </div>
      </fieldset>
    </form>
  );
}

function Check({ label, checked, onChange, children }: { label: string; checked: boolean; onChange: (on: boolean) => void; children: ReactNode }) {
  const id = useId();
  return (
    <label className="flex items-start gap-3 cursor-pointer">
      <input type="checkbox" aria-labelledby={id} aria-describedby={`${id}-hint`} checked={checked} onChange={(e) => onChange(e.target.checked)} className={`mt-0.5 shrink-0 w-5 h-5 accent-accent ${focusRing}`} />
      <span className="flex flex-col gap-1 max-w-[44rem]">
        <span id={id} className="text-body font-[600] text-ink">{label}</span>
        <span id={`${id}-hint`} className="text-small text-inkSoft">{children}</span>
      </span>
    </label>
  );
}
