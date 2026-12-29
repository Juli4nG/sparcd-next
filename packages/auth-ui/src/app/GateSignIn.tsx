import { useRef } from 'react';
import { Connection } from '../Connection';
import { loadPersistedConnection, saveSharedConnection } from '../session';
import { S3Error, isClockError, saveSignIn, signIn, type Config, type Session } from '@sparcd/bucket';

/** The Field Notebook sign-in, checked against the gate's /-/whoami. `note` says what opens after it. */
export function GateSignIn({
  config,
  toolName,
  note,
  onSignedIn,
}: {
  config: Config;
  toolName: string;
  note?: string;
  onSignedIn: (s: Session) => void;
}) {
  const session = useRef<Session>();
  return (
    <Connection
      gate
      toolName={toolName}
      note={note}
      initialConfig={{ accessKey: loadPersistedConnection()?.accessKey }}
      onTestConnection={async (c) => {
        try {
          session.current = await signIn(config, c.accessKey, c.secretKey);
          return { ok: true };
        } catch (err) {
          return {
            ok: false,
            category: isClockError(err) ? 'clock-skew' : err instanceof S3Error && err.status === 403 ? 'credentials-rejected' : 'unreachable',
          };
        }
      }}
      onConnect={(c, keep) => {
        saveSignIn(c.accessKey, c.secretKey, keep);
        saveSharedConnection(c, keep);
        onSignedIn(session.current!);
      }}
    />
  );
}
