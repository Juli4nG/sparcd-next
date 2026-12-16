import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogHeader, EXPLORE_URL, Shell, bigPrimary, bigSecondary, focusRing } from '@sparcd/auth-ui';
import { Home } from './Home';
import { readLabUploadsOnce } from './lab';
import { SendFlow } from './SendFlow';

/** '' is the start, '#send' uploads a folder. The hash keeps the place on reload. */
export function App() {
  const [sending, setSending] = useState(false);
  const [hash, setHash] = useState(location.hash);
  /** Back or a link asked to leave while photos were uploading. */
  const [leaving, setLeaving] = useState(false);
  const guard = useRef({ sending, allow: false });
  guard.current.sending = sending;
  useEffect(() => {
    const onHash = () => {
      // Back, a phone's back gesture or a link would end the upload screen and stop the upload, so ask first.
      if (guard.current.sending && !guard.current.allow && location.hash !== '#send') {
        setLeaving(true);
        history.pushState(null, '', '#send');
        return;
      }
      guard.current.allow = false;
      setHash(location.hash);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [hash]);
  const stay = () => setLeaving(false);
  // The place they asked for is the entry just behind the '#send' put back on top.
  const leave = () => {
    guard.current.allow = true;
    history.back();
    setLeaving(false);
  };
  return (
    <Shell toolName="Uploader" busy={sending}>
      {(session, signOut) => (
        <>
          {!session.canUpload ? (
            <ViewOnly />
          ) : hash === '#send' ? (
            <SendFlow session={session} onSending={setSending} onSignIn={signOut} />
          ) : (
            <Home session={session} lab={readLabUploadsOnce(session)} />
          )}
          {leaving && (
            <Dialog label="Stop uploading?" onClose={stay}>
              <DialogHeader title="Stop uploading?" onClose={stay} />
              <div className="flex flex-col gap-5 px-5 py-5">
                <p className="text-body text-ink">
                  Your photos are still uploading. If you leave, the upload stops. To finish it later, upload the same folder again; photos already uploaded are not uploaded twice.
                </p>
                <div className="flex flex-wrap gap-3">
                  <button onClick={stay} className={`${bigPrimary} px-6`}>
                    Keep uploading
                  </button>
                  <button onClick={leave} className={bigSecondary}>
                    Leave
                  </button>
                </div>
              </div>
            </Dialog>
          )}
        </>
      )}
    </Shell>
  );
}

/** A login that only views data (GATE.md, `canUpload`): no upload flow, one way to the data. */
function ViewOnly() {
  return (
    <main className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8">
      <p className="text-body text-ink" data-testid="view-only">
        This login is for viewing the lab's data, not uploading.{' '}
        <a href={EXPLORE_URL} className={`text-accent underline underline-offset-4 ${focusRing}`}>
          Open the Explorer
        </a>
      </p>
    </main>
  );
}
