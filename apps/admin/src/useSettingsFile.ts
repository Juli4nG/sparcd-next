import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@sparcd/bucket';
import { GateError, readSettings, reason, writeSettings, type SettingsFile, type Stored } from './gate';

export type Settings = {
  text: string | null;
  /** Sends the file only when it changed. Throws a 412 GateError when someone else saved since it was read. */
  save: (text: string) => Promise<void>;
  reload: () => Promise<void>;
};

/** One settings file as last read; null while it loads. */
export function useSettingsFile(session: Session, file: SettingsFile): { settings: Settings | null; failed: string | null } {
  const [stored, setStored] = useState<Stored | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const reload = useCallback(async () => setStored(await readSettings(session, file)), [session, file]);
  useEffect(() => {
    reload().catch((err) => setFailed(reason(err)));
  }, [reload]);

  if (!stored) return { settings: null, failed };
  const save = async (text: string) => {
    if (text === stored.text) return;
    try {
      await writeSettings(session, file, text, stored.etag);
    } catch (err) {
      if (!(err instanceof GateError && err.status === 412)) throw err;
      // A save whose answer got lost is sent again and finds its own first try already stored.
      const latest = await readSettings(session, file);
      if (latest.text !== text) throw new GateError(412, 'Someone else saved changes since you opened this page. Load the latest, check it, then make your change again if it is still needed.');
      setStored(latest);
      return;
    }
    await reload();
  };
  return { settings: { text: stored.text, save, reload }, failed };
}
