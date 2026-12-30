import { useEffect, useRef, useState } from 'react';
import { createShare, type About, type Deployment, type Session } from '@sparcd/bucket';
import { Dialog, DialogHeader, bigPrimary, focusRing } from '@sparcd/auth-ui';
import { rangeOf, shortLine } from '../cardLine';
import { liveLinks } from '../data/share';
import { saveEverything } from '../data/useTagging';

type Link = { id: string; link: string; ends: number };

export const endDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });

/** The owner's Share button on one of their uploads, and the dialog that makes and lists its links. None for someone the lab doesn't let make links. */
export function ShareButton({ session, about, deployment }: { session: Session; about: About; deployment: Deployment }) {
  const [open, setOpen] = useState(false);
  if (!session.canShare) return null;
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={`shrink-0 h-9 px-3 inline-flex items-center border border-rule bg-panel text-body text-ink hover:border-ink ${focusRing}`}
      >
        Share
      </button>
      {open && <ShareDialog session={session} about={about} deployment={deployment} onClose={() => setOpen(false)} />}
    </>
  );
}

function ShareDialog({ session, about, deployment, onClose }: { session: Session; about: About; deployment: Deployment; onClose: () => void }) {
  const [links, setLinks] = useState<Link[] | 'failed' | null>(null);
  const [making, setMaking] = useState<'idle' | 'busy' | 'unsaved' | 'failed'>('idle');
  const [made, setMade] = useState<string>();
  const id = deployment.deploymentID;
  const range = rangeOf(deployment.deploymentGroups);
  useEffect(() => {
    liveLinks(session.bucket, id).then(setLinks, () => setLinks('failed'));
  }, [session, id]);

  const make = async () => {
    setMaking('busy');
    try {
      // The link shows what's stored, and a Human tag may still be waiting to be.
      const end = await saveEverything();
      // On 'asking', which tags are right is asked on top of this dialog.
      if (end !== 'saved') return setMaking(end === 'failed' ? 'unsaved' : 'idle');
      await createShare(session.bucket, id, about);
      const next = await liveLinks(session.bucket, id);
      setLinks(next);
      setMade(next[0]?.id);
      setMaking('idle');
    } catch {
      setMaking('failed');
    }
  };

  return (
    <Dialog label="Share for tagging" onClose={onClose}>
      <DialogHeader title={`Share ${shortLine(deployment)}`} onClose={onClose} />
      <div className="flex flex-col gap-4 p-5">
        <p className="text-body text-ink">
          Anyone with this link can see these photos for 7 days, without signing in. To tag them, a helper signs in with their own login.
        </p>
        <p className="text-body font-[600] text-ink">
          Only photos you or a helper tagged Human are left out. Before you create a link, tag every photo with people in it as Human.
        </p>
        <p className="text-detail text-inkSoft">
          {range ? `Helpers see the area, ${range}, but not the site's name, and the site's position is rounded.` : "Helpers don't see the site's name, and its position is rounded."}
        </p>
        <p className="text-detail text-inkSoft">Their tags show up here for you to use or leave. Yours always come first.</p>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={make} disabled={making === 'busy'} className={bigPrimary}>
            {making === 'busy' ? 'Creating…' : 'Create link'}
          </button>
          {making === 'unsaved' && (
            <p role="alert" className="text-body text-warn">
              We couldn't save your latest tags yet, so we didn't create a link. Try again once they're saved.
            </p>
          )}
          {making === 'failed' && (
            <p role="alert" className="text-body text-warn">
              We couldn't create a link. Check your internet connection, then try again.
            </p>
          )}
        </div>
        {links === 'failed' ? (
          <p role="alert" className="text-body text-warn">
            We couldn't load the links you made before. Check your internet connection, then reopen this.
          </p>
        ) : (
          !!links?.length && (
            <ul aria-label="Links" className="flex flex-col border-t border-rule divide-y divide-ruleSoft">
              {links.map((l) => (
                <LinkRow key={l.id} link={l} fresh={l.id === made} />
              ))}
            </ul>
          )
        )}
      </div>
    </Dialog>
  );
}

function LinkRow({ link, fresh }: { link: Link; fresh: boolean }) {
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  // Without the clipboard (a page not on https), the link is selected for the person to copy.
  const copy = () =>
    navigator.clipboard?.writeText(link.link).then(
      () => setCopied(true),
      () => input.current?.select(),
    ) ?? input.current?.select();
  return (
    <li className="flex flex-col gap-1.5 py-3">
      <span className="text-detail text-inkSoft">
        {fresh && <span className="font-[600] text-ok">New link. </span>}
        Works until {endDate.format(link.ends)}
      </span>
      <span className="flex gap-2">
        <input
          ref={input}
          readOnly
          value={link.link}
          aria-label="Share link"
          onFocus={(e) => e.currentTarget.select()}
          className={`flex-1 min-w-0 h-10 px-2 bg-panel border border-rule font-mono text-small text-ink ${focusRing}`}
        />
        <button
          onClick={copy}
          className={`shrink-0 h-10 min-w-[5.5rem] px-3 border border-ink bg-ink text-paper text-body font-[600] hover:opacity-90 ${focusRing}`}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </span>
    </li>
  );
}
