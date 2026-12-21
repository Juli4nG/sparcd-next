import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { Dialog, DialogHeader, PawTrail, bigPrimary, bigSecondary, focusRing } from '@sparcd/auth-ui';
import { GateError, saveReason } from './gate';
import { mayLeave, useUnsaved } from './unsaved';

export const plural = (n: number, word: string, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;

export const smallButton = `inline-flex items-center justify-center h-10 px-3 sm:px-4 bg-panel text-ink border border-rule text-detail font-[600] hover:bg-paperHover disabled:opacity-40 disabled:hover:bg-panel ${focusRing}`;
export const mainButton = `shrink-0 h-10 px-4 inline-flex items-center bg-ink text-paper border border-ink text-body font-[600] hover:opacity-90 disabled:opacity-40 ${focusRing}`;
export const inputClass = `w-full h-11 px-3 border border-rule bg-panel text-body text-ink placeholder:text-inkMute disabled:opacity-60 read-only:bg-paper read-only:text-inkSoft ${focusRing}`;
export const kicker = 'text-kicker uppercase font-[600] tracking-[0.16em] text-inkSoft';

export function Page({ title, summary, action, children }: { title: string; summary?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8 flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="font-display text-title leading-tight font-[600] text-ink">{title}</h1>
          <p className="min-h-6 text-body text-inkSoft">{summary}</p>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

/** What a page shows until its first read is in, or when it failed. */
export function Waiting({ failed }: { failed: string | null }) {
  if (failed)
    return (
      <div className="flex flex-col items-start gap-3">
        <Problem>{failed}</Problem>
        <button onClick={() => location.reload()} className={smallButton}>
          Reload the page
        </button>
      </div>
    );
  return (
    <div role="status" className="grid justify-items-center gap-4 py-10">
      <PawTrail />
      <p className="text-body text-inkSoft">Loading…</p>
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-body text-warn">
      {children}
    </p>
  );
}

type FieldIds = { id: string; 'aria-describedby'?: string };

/** The control takes the ids, so its name is the label alone and the hint is its description. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (ids: FieldIds) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={kicker}>
        {label}
      </label>
      {children({ id, 'aria-describedby': hint ? `${id}-hint` : undefined })}
      {hint && (
        <span id={`${id}-hint`} className="text-small text-inkSoft">
          {hint}
        </span>
      )}
    </div>
  );
}

export function TextField({
  label,
  hint,
  onText,
  ...input
}: { label: string; hint?: ReactNode; value: string; onText: (text: string) => void; 'data-autofocus'?: boolean } & Omit<ComponentProps<'input'>, 'onChange' | 'value'>) {
  return (
    <Field label={label} hint={hint}>
      {(ids) => <input autoComplete="off" spellCheck={false} {...input} {...ids} onChange={(e) => onText(e.target.value)} className={inputClass} />}
    </Field>
  );
}

export function Check({ label, checked, onChange, disabled, children }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <label className={`flex items-start gap-3 ${disabled ? 'opacity-60' : 'cursor-pointer'}`}>
      <input type="checkbox" aria-labelledby={id} aria-describedby={`${id}-hint`} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className={`mt-0.5 shrink-0 w-5 h-5 accent-accent ${focusRing}`} />
      <span className="flex flex-col gap-1 max-w-[44rem]">
        <span id={id} className="text-body font-[600] text-ink">{label}</span>
        <span id={`${id}-hint`} className="text-small text-inkSoft">{children}</span>
      </span>
    </label>
  );
}

export function Search({ label, query, onQuery }: { label: string; query: string; onQuery: (q: string) => void }) {
  return (
    <input
      type="search"
      value={query}
      onChange={(e) => onQuery(e.target.value)}
      placeholder={label}
      aria-label={label}
      autoComplete="off"
      spellCheck={false}
      className={inputClass}
    />
  );
}

/** Runs one save at a time and keeps what went wrong. `conflict` means someone else saved first. */
export function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; conflict: boolean } | null>(null);
  const run = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError({ text: saveReason(err), conflict: err instanceof GateError && err.status === 412 });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, fail: (text: string) => setError({ text, conflict: false }) };
}

export function SaveError({ save, onReload }: { save: ReturnType<typeof useSave>; onReload?: () => Promise<void> }) {
  if (!save.error) return null;
  return (
    <div className="flex flex-col items-start gap-3">
      <Problem>{save.error.text}</Problem>
      {save.error.conflict && onReload && (
        <button type="button" disabled={save.busy} onClick={() => save.run(onReload)} className={smallButton}>
          Load the latest
        </button>
      )}
    </div>
  );
}

/** A form in a dialog. `problem` is checked before `onSave`; nothing is sent when nothing changed. */
export function EditDialog({
  title,
  dirty,
  problem,
  onSave,
  onReload,
  onClose,
  saveLabel = 'Save',
  children,
}: {
  title: string;
  dirty: boolean;
  problem: () => string | null;
  onSave: () => Promise<void>;
  onReload?: () => Promise<void>;
  onClose: () => void;
  saveLabel?: string;
  children: ReactNode;
}) {
  const save = useSave();
  useUnsaved(dirty);
  const close = () => {
    if (!save.busy && mayLeave()) onClose();
  };
  const submit = async () => {
    if (save.busy) return;
    const wrong = problem();
    if (wrong) return save.fail(wrong);
    if (!dirty || (await save.run(onSave))) onClose();
  };
  return (
    <Dialog label={title} onClose={close}>
      <DialogHeader title={title} onClose={close} />
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-5 px-5 py-5"
      >
        <fieldset disabled={save.busy} className="contents">
          {children}
        </fieldset>
        <SaveError save={save} onReload={onReload} />
        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={save.busy} className={bigPrimary}>
            {save.busy ? 'Saving…' : saveLabel}
          </button>
          <button type="button" onClick={close} className={bigSecondary}>
            Cancel
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Asks before something is done. */
export function ConfirmDialog({
  title,
  yes,
  onYes,
  onReload,
  onClose,
  children,
}: {
  title: string;
  yes: string;
  onYes: () => Promise<void>;
  onReload?: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const save = useSave();
  const close = () => {
    if (!save.busy) onClose();
  };
  return (
    <Dialog label={title} onClose={close}>
      <DialogHeader title={title} onClose={close} />
      <div className="flex flex-col gap-5 px-5 py-5">
        <div className="flex flex-col gap-3 text-body text-ink">{children}</div>
        <SaveError save={save} onReload={onReload} />
        <div className="flex flex-wrap gap-3">
          <button disabled={save.busy} onClick={async () => (await save.run(onYes)) && onClose()} className={bigPrimary}>
            {yes}
          </button>
          <button onClick={close} className={bigSecondary}>
            Cancel
          </button>
        </div>
      </div>
    </Dialog>
  );
}
