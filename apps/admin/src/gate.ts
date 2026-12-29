import type { Session } from '@sparcd/bucket';

/** What a person may do besides their own uploads (GATE.md, Area access). Dates are `YYYY-MM-DD`, null for no limit. */
export type Access = { canUpload: boolean; areas: string[]; sites: string[]; areaAccess: 'view' | 'tag'; dataFrom: string | null; dataTo: string | null };

export type Person = { code: string; name: string; status: 'active' | 'paused'; admin: boolean; createdAt: string; updatedAt?: string } & Access;

export class GateError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** What to tell someone when a call fails: the gate's own reason, or that it couldn't be reached. */
export const reason = (err: unknown): string =>
  err instanceof GateError ? err.message : "We couldn't reach the server. Check your internet connection, then try again.";
/** The same for a save, which may have gone through before the answer got lost. */
export const saveReason = (err: unknown): string =>
  err instanceof GateError ? err.message : "We lost the server's answer, so this may or may not be saved. Check your internet connection, then reload the page to see.";

async function call(session: Session, path: string, options?: Parameters<Session['gate']>[1]): Promise<Response> {
  const res = await session.gate(`/-/admin/${path}`, options);
  if (res.ok) return res;
  const { error } = (await res.json().catch(() => ({}))) as { error?: string };
  throw new GateError(res.status, error ?? `The server answered with an error (${res.status}).`);
}

/** Sent once: a second try could find its own first one done, and the password it made lost. */
const json = (value: unknown) => ({
  method: 'POST',
  once: true,
  headers: { 'content-type': 'application/json' },
  body: new TextEncoder().encode(JSON.stringify(value)),
});

const passwordOf = async (res: Response) => ((await res.json()) as { password: string }).password;

export const listPeople = async (session: Session): Promise<Person[]> => (await call(session, 'people')).json();

export const addPerson = async (session: Session, code: string, name: string, access: Partial<Access> = {}): Promise<string> =>
  passwordOf(await call(session, 'people', json({ code, name, ...access })));

export const newPassword = async (session: Session, code: string): Promise<string> =>
  passwordOf(await call(session, `people/${code}/password`, { method: 'POST', once: true }));

export const changePerson = async (session: Session, code: string, change: { name?: string; status?: Person['status']; updatedAt?: string } & Partial<Access>): Promise<Person> =>
  (await call(session, `people/${code}`, json(change))).json();

/** Archives an upload, out of what everyone sees, or brings it back (GATE.md, Removed uploads). Nothing stored is changed or deleted. */
export async function setRemoved(session: Session, code: string, deploymentID: string, removed: boolean): Promise<void> {
  await call(session, `uploads/${code}/${deploymentID}`, json({ removed }));
}

export type SettingsFile = 'lab.json' | 'species.json' | 'sites.csv';
/** `etag` is null when the file doesn't exist yet. */
export type Stored = { text: string | null; etag: string | null };

export async function readSettings(session: Session, file: SettingsFile): Promise<Stored> {
  try {
    const res = await call(session, `settings/${file}`);
    return { text: await res.text(), etag: res.headers.get('etag') };
  } catch (err) {
    if (err instanceof GateError && err.status === 404) return { text: null, etag: null };
    throw err;
  }
}

export async function writeSettings(session: Session, file: SettingsFile, text: string, etag: string | null): Promise<void> {
  await call(session, `settings/${file}`, {
    method: 'PUT',
    headers: {
      'content-type': file.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/json',
      ...(etag === null ? { 'if-none-match': '*' } : { 'if-match': etag }),
    },
    body: new TextEncoder().encode(text),
  });
}
