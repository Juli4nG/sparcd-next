import { useEffect, useRef, useState } from 'react';
import { Dialog, EXPLORE_URL, Message, SettingChoice, Shell, focusRing } from '@sparcd/auth-ui';
import { loadConfig, type About, type Session, type Species } from '@sparcd/bucket';
import { loadCard, loadSettings, type Card, type CardSummary } from './data/card';
import { readHelpers, type Helper } from './data/helpers';
import { loadLabCard, readQueue } from './data/lab';
import { BROKEN_LINK, LinkGone, NothingToTag, loadShareCard, rememberLink, sendTags, useShareState } from './data/share';
import { answered, asking, saveEverything, unsavedEdits, useTagging } from './data/useTagging';
import { deploymentLine, sharedLine, shortLine } from './cardLine';
import { Home } from './Home';
import { usePanelSide } from './panelSide';
import { leaveFullScreen } from './fullScreen';
import { hashOf, routeOf, routeTo, type Filters, type Route } from './queue';
import { endDate, ShareButton } from './tag/Share';
import { loadKeys, type LoadedKeys } from './tag/keys';
import { PickTags } from './tag/PickTags';
import { SimpleTag, type QueueStep } from './tag/Simple';

const NO_FILTERS: Filters = { list: '', by: '', site: '', range: '' };

/** The hash keeps the place on reload: Home, the queue, one upload, another lab member's, or a shared one, each with Home's filters (see routeOf). */
export function App() {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  const [leaving, setLeaving] = useState<{ go: () => void; failed: boolean } | null>(null);

  const leaves = useRef(0);

  /** Leaving an upload waits for its tags to save; if they can't, the person decides. Asked to leave twice, it goes where the last one says. */
  const leave = async (go: () => void) => {
    const me = ++leaves.current;
    while (asking() || unsavedEdits()) {
      let failed = false;
      if (asking()) {
        // Which tags are right is asked on the upload, so it stays open until then.
        setLeaving(null);
        await answered();
      } else {
        setLeaving({ go, failed: false });
        failed = (await saveEverything()) === 'failed';
      }
      if (me !== leaves.current) return;
      if (failed) return setLeaving({ go, failed });
    }
    // A Not saved prompt from an earlier try, whose edits have saved since, goes too.
    setLeaving(null);
    go();
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  useEffect(() => {
    const onHash = () => void leaveRef.current(() => setRoute(routeOf(location.hash)));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const place = route.view === 'home' || route.view === 'queue' ? route.view : hashOf({ ...route, filters: NO_FILTERS });
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [place]);

  // Full screen lasts from photo to photo and upload to upload. Home has no button to leave it, so it ends there.
  useEffect(() => {
    if (route.view === 'home') leaveFullScreen();
  }, [route.view]);

  const back = hashOf({ view: 'home', filters: route.filters });
  // A filter change on Home replaces the hash, so it adds no history entry and doesn't pass through leave().
  const onFilters = (filters: Filters) => {
    history.replaceState(null, '', hashOf({ view: 'home', filters }));
    setRoute({ view: 'home', filters });
  };

  return (
    <>
      <Shell
        toolName="Tagger"
        beforeSignOut={(go) => void leave(go)}
        settings={<PanelSideSetting />}
        signInNote={route.view === 'share' ? 'Sign in to open the upload shared with you.' : undefined}
      >
        {(session) => <Page session={session} route={route} place={place} back={back} leave={leave} onFilters={onFilters} />}
      </Shell>
      {leaving && (
        <Leaving
          failed={leaving.failed}
          onRetry={() => leave(leaving.go)}
          onLeave={() => {
            setLeaving(null);
            leaving.go();
          }}
        />
      )}
    </>
  );
}

/**
 * What `route` shows a signed-in person. A login that only views data (GATE.md, `canUpload`) tags nothing, its own earlier
 * uploads included. A Tagger tags only the lab's uploads given it: no shared links or earlier uploads of its own, since their
 * tags save to its own package.
 */
export function Page({ session, route, place, back, leave, onFilters }: {
  session: Session;
  route: Route;
  place: string;
  back: string;
  leave: (go: () => void) => void;
  onFilters: (filters: Filters) => void;
}) {
  if (!session.canUpload && !session.tagger) return <ViewOnly />;
  if (session.tagger && !session.granted) return <Message>This login has no sites to tag yet. Ask the person who gave you the login to pick some.</Message>;
  if (session.tagger && (route.view === 'share' || route.view === 'card'))
    return (
      <Message>
        This login tags the lab's uploads, not {route.view === 'share' ? 'ones shared by link' : 'your own'}.{' '}
        <a className="text-accent underline" href={back}>
          Go to the uploads
        </a>
      </Message>
    );
  if (route.view === 'card' || route.view === 'lab')
    return <CardPage key={place} session={session} cardId={route.card} owner={route.view === 'lab' ? route.owner : undefined} back={back} />;
  if (route.view === 'share') return <SharePage key={place} session={session} url={route.url} back={back} />;
  if (route.view === 'queue') return <QueuePage key={hashOf(route)} session={session} filters={route.filters} back={back} leave={leave} />;
  return <Home session={session} filters={route.filters} onFilters={onFilters} />;
}

/** No tagging, and one way to the data. */
function ViewOnly() {
  return (
    <main className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8">
      <p className="text-body text-ink" data-testid="view-only">
        This login is for viewing the lab's data, not tagging.{' '}
        <a href={EXPLORE_URL} className={`text-accent underline underline-offset-4 ${focusRing}`}>
          Open the Explorer
        </a>
      </p>
    </main>
  );
}

const SIDES = [
  ['left', 'Left'],
  ['right', 'Right'],
] as const;

function PanelSideSetting() {
  const [side, setSide] = usePanelSide();
  return <SettingChoice label="Species panel" value={side} options={SIDES} onChange={setSide} note="On wide screens" />;
}

/**
 * Every upload with untagged photos in Home's list, one after another, in Home's order. The list is read once on the way in;
 * a reload reads it again and so opens the first upload still not done, which is where the person was.
 */
function QueuePage({ session, filters, back, leave }: { session: Session; filters: Filters; back: string; leave: (go: () => void) => void }) {
  const [queue, setQueue] = useState<CardSummary[] | 'failed' | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    readQueue(session, filters).then(setQueue, () => setQueue('failed'));
  }, [session, filters.list, filters.by, filters.site, filters.range]);

  if (!queue) return <Message>Loading the photos…</Message>;
  if (queue === 'failed') return <Message warn>We couldn't open these photos. Check your internet connection, then reload the page.</Message>;
  if (!queue.length)
    return (
      <Message>
        Every photo here is tagged.{' '}
        <a className="text-accent underline" href={back}>
          Back to uploads
        </a>
      </Message>
    );
  const next = queue[at + 1];
  const step: QueueStep = { at, total: queue.length, next: next ? shortLine(next.deployment) : null, onNext: () => leave(() => setAt(at + 1)) };
  const { by, deployment } = queue[at];
  return <CardPage key={hashOf(routeTo(queue[at], NO_FILTERS))} session={session} cardId={deployment.deploymentID} owner={by?.code} back={back} queue={step} />;
}

/** One upload: the person's own, or the lab member's with this `owner` code. */
function CardPage({ session, cardId, owner, back, queue }: { session: Session; cardId: string; owner?: string; back: string; queue?: QueueStep }) {
  const [state, setState] = useState<{ card: Card | null; about: About; species: Species[]; keys: LoadedKeys } | 'failed' | null>(null);
  const [helpers, setHelpers] = useState<Helper[]>([]);
  useEffect(() => {
    const load = loadSettings(session);
    const loadingCard = owner ? load.then(({ species }) => loadLabCard(session, owner, cardId, species)) : loadCard(session, cardId);
    Promise.all([load, loadingCard, loadKeys(session)]).then(
      ([settings, card, keys]) => {
        setState({ ...settings, card, keys });
        // Others' tags come after the photos; the screen works without them.
        if (card?.own)
          readHelpers(session.bucket, card.photos, settings.species, card.observations, cardId).then(
            (found) => setHelpers(found.get(cardId) ?? []),
            () => {},
          );
      },
      () => setState('failed'),
    );
  }, [session, cardId, owner]);
  // The queue's next upload opens in full screen when the last one was. One that can't open has no button to leave it.
  const stopped = state === 'failed' || (!!state && !state.card);
  useEffect(() => {
    if (stopped) leaveFullScreen();
  }, [stopped]);

  if (!state) return <Message>Loading the photos…</Message>;
  if (state === 'failed') return <Message warn>We couldn't open these photos. Check your internet connection, then reload the page.</Message>;
  if (!state.card && owner)
    return (
      <Message>
        Nothing is left for you to tag in this upload.{' '}
        {queue?.next ? (
          <button className="text-accent underline" onClick={queue.onNext}>
            Next: {queue.next}
          </button>
        ) : (
          <a className="text-accent underline" href={back}>
            Back to uploads
          </a>
        )}
      </Message>
    );
  if (!state.card)
    return (
      <Message warn>
        These photos aren't here. <a className="text-accent underline" href={back}>Go back to the start</a>.
      </Message>
    );
  return <CardScreen session={session} about={state.about} species={state.species} keys={state.keys} card={state.card} back={back} queue={queue} helpers={helpers} />;
}

/** An upload someone shared, opened from its link. Tags save to the person's own package and go back to the owner. */
function SharePage({ session, url, back }: { session: Session; url: string; back: string }) {
  const [state, setState] = useState<{ card: Card; about: About; species: Species[]; keys: LoadedKeys } | { refused: string } | 'failed' | null>(null);
  useEffect(() => {
    loadConfig()
      .then((config) => Promise.all([loadSettings(session), loadShareCard(session, url, config.endpoint), loadKeys(session)]))
      .then(
        ([settings, card, keys]) => {
          rememberLink(card.share.id, url, card.share.by, session.code, card.photos.length);
          setState({ ...settings, card, keys });
          // The last send may have failed, or stopped as the page closed, and someone who is done makes no other save.
          if (card.tags.size) void sendTags(session.bucket, session.code, card.share);
        },
        (err) => setState(err instanceof LinkGone ? { refused: BROKEN_LINK } : err instanceof NothingToTag ? { refused: err.message } : 'failed'),
      );
  }, [session, url]);

  if (!state) return <Message>Loading the photos…</Message>;
  if (state === 'failed') return <Message warn>We couldn't open these photos. Check your internet connection, then reload the page.</Message>;
  if ('refused' in state)
    return (
      <Message warn>
        {state.refused}{' '}
        <a className="text-accent underline" href={back}>
          Go to your uploads
        </a>
      </Message>
    );
  return <CardScreen session={session} about={state.about} species={state.species} keys={state.keys} card={state.card} back={back} />;
}

function CardScreen({ session, about, species, keys, card, back, queue, helpers }: {
  session: Session;
  about: About;
  species: Species[];
  keys: LoadedKeys;
  card: Card;
  back: string;
  queue?: QueueStep;
  helpers?: Helper[];
}) {
  const tagging = useTagging(session, about, card);
  return (
    <>
      <SimpleTag
        species={species}
        savedKeys={keys}
        card={card}
        title={card.share ? sharedLine(card.deployment, card.share.by) : deploymentLine(card.deployment)}
        phoneTitle={card.share ? sharedLine(card.deployment, card.share.by) : deploymentLine(card.deployment, false)}
        tagging={tagging}
        back={back}
        queue={queue}
        helpers={helpers}
        actions={card.own && <ShareButton session={session} about={about} deployment={card.deployment} />}
        note={card.share ? <ShareNote card={card} share={card.share} own={tagging.withdrawn} /> : card.lab && <LabNote card={card} owner={card.lab.name} withdrawn={tagging.withdrawn} />}
      />
      {tagging.conflicts.length > 0 && <PickTags card={card} species={species} conflicts={tagging.conflicts} onPick={tagging.settle} />}
    </>
  );
}

const listed = new Intl.ListFormat('en');
/** The numbers of these photos in the upload, as the screen shows them. */
const numbersOf = (card: Card, ids: string[]) => {
  const some = new Set(ids);
  return card.photos.flatMap((p, i) => (some.has(p.mediaID) ? [(i + 1).toLocaleString()] : []));
};

/** Whose upload it is, and the photos taken back from this person while they tagged them (GATE.md, Lab tagging). */
export function LabNote({ card, owner, withdrawn }: { card: Card; owner: string; withdrawn: string[] }) {
  const at = numbersOf(card, withdrawn);
  return (
    <>
      Uploaded by {owner}. Your tags are saved with {owner}'s upload.
      {at.length > 0 && (
        <span role="alert" className="block text-warn">
          {at.length === 1 ? `Photo ${at[0]} isn't yours to tag any more. Your tags on it weren't saved.` : `Photos ${listed.format(at)} aren't yours to tag any more. Your tags on them weren't saved.`}{' '}
          Go on with the others.
        </span>
      )}
    </>
  );
}

/** Who shared the upload, whether the helper's tags still reach them, and the photos the helper has uploaded too since opening it. */
function ShareNote({ card, share, own }: { card: Card; share: NonNullable<Card['share']>; own: string[] }) {
  const state = useShareState(share);
  const at = numbersOf(card, own);
  return (
    <>
      {state === 'live' ? (
        <>
          Shared by {share.by}. The link works until {endDate.format(share.ends)}.
        </>
      ) : (
        <span className="text-warn">
          Shared by {share.by}.{' '}
          {state === 'ended' ? 'This share has ended: your' : 'You have more tags here than can be sent back: your latest'} tags are still saved for you, but they {state === 'ended' ? 'no longer' : "don't"} reach {share.by}.
        </span>
      )}
      {at.length > 0 && (
        <span role="alert" className="block text-warn">
          {at.length === 1 ? `Photo ${at[0]} is` : `Photos ${listed.format(at)} are`} in your own uploads now, so your tags here weren't saved. Tag {at.length === 1 ? 'it' : 'them'} there.
        </span>
      )}
    </>
  );
}

function Leaving({ failed, onRetry, onLeave }: { failed: boolean; onRetry: () => void; onLeave: () => void }) {
  if (!failed)
    return (
      <Dialog label="Saving" onClose={() => {}}>
        <p role="status" className="px-6 py-8 text-body text-center text-inkSoft">
          Saving…
        </p>
      </Dialog>
    );
  return (
    <Dialog label="Not saved" onClose={onRetry}>
      <p role="alert" className="px-6 pt-6 text-body text-warn">
        We couldn't save your latest tags yet. This computer keeps them and saves them next time you open these photos.
      </p>
      <div className="flex justify-end gap-3 p-6">
        <button onClick={onRetry} className={`h-14 px-5 border border-ink bg-ink text-paper text-body ${focusRing}`}>
          Try again
        </button>
        <button onClick={onLeave} className={`h-14 px-5 border border-rule text-body ${focusRing}`}>
          Leave anyway
        </button>
      </div>
    </Dialog>
  );
}
