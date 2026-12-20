import { useEffect } from 'react';
import { Message, Shell } from '@sparcd/auth-ui';
import type { Session } from '@sparcd/bucket';
import { DisplaySettings } from './components/DisplaySettings';
import { Workspace } from './components/Workspace';
import { Progress } from './components/Progress';
import { rereadWhenShown, startReading } from './lib/opening';
import { OldSparcdSection } from './old/OldSparcd';
import { followOtherTabs, restoreOld, signOutOld } from './old/state';
import { useStore } from './store';

export function App() {
  useEffect(followOtherTabs, []);
  return (
    <Shell
      toolName="Explorer"
      settings={<DisplaySettings />}
      beforeSignOut={(go) => {
        signOutOld();
        go();
      }}
    >
      {(session) => <Explorer key={session.code} session={session} />}
    </Shell>
  );
}

function Explorer({ session }: { session: Session }) {
  const ready = useStore((s) => s.session === session);
  const model = useStore((s) => s.model);
  const progress = useStore((s) => s.progress);
  const checking = useStore((s) => s.checking);
  const error = useStore((s) => s.checkError);
  const failed = useStore((s) => s.failed);
  const oldStorage = useStore((s) => s.settings?.lab.oldSparcdStorage);

  useEffect(() => {
    useStore.getState().setSession(session);
    const stopReading = startReading(session);
    const stopWaiting = rereadWhenShown();
    return () => {
      stopReading();
      stopWaiting();
      useStore.getState().setSession(null);
    };
  }, [session]);

  useEffect(() => {
    if (ready && oldStorage) void restoreOld(session, oldStorage);
  }, [ready, session, oldStorage]);

  if (!ready) return null;
  if (model?.uploads.length) return <Workspace />;
  if (error) return <Message warn>We couldn't open the photos. {error}</Message>;
  if (!model || checking) {
    return (
      <Message
        action={
          <div className="opening">
            <Progress done={progress} label="Loading photos" />
            <span aria-hidden="true">{progress !== null && `${Math.round(progress * 100)}%`}</span>
          </div>
        }
      >
        Loading photos…
      </Message>
    );
  }
  if (failed.length) return <Message warn>We couldn't read the uploads. Check your internet connection, then reload the page.</Message>;
  if (!oldStorage) return <Message>No photos have been uploaded yet.</Message>;
  return (
    <div className="h-full grid grid-rows-[1fr_auto] bg-paper">
      <Message>No photos have been uploaded yet.</Message>
      <div className="oldempty">
        <OldSparcdSection />
      </div>
    </div>
  );
}
