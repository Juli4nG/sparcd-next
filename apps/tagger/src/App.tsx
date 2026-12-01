import { useEffect, useRef, useState } from 'react';
import { Dialog, Message, SettingChoice, Shell, focusRing } from '@sparcd/auth-ui';
import { loadConfig, type About, type Session, type Species } from '@sparcd/bucket';
import { loadCard, loadSettings, readCards, type Card, type CardSummary } from './data/card';
import { readHelpers, type Helper } from './data/helpers';
import { BROKEN_LINK, LinkGone, NothingToTag, loadShareCard, rememberLink, useShareEnded } from './data/share';
import { saveEverything, unsavedEdits, useTagging } from './data/useTagging';
import { deploymentLine, sharedLine, shortLine } from './cardLine';
import { Home } from './Home';
import { usePanelSide } from './panelSide';
import { hashOf, queueOf, routeOf, type Filters } from './queue';
import { endDate, ShareButton } from './tag/Share';
import { SimpleTag, type QueueStep } from './tag/Simple';

/** The hash keeps the place on reload: Home, the queue, one upload, or a shared one, each with Home's filters (see routeOf). */
export function App() {
  const [route, setRoute] = useState(() => routeOf(location.hash));
  const [leaving, setLeaving] = useState<{ go: () => void; failed: boolean } | null>(null);

  /** Leaving an upload waits for its tags to save; if they can't, the person decides. */
  const leave = async (go: () => void) => {
    if (!unsavedEdits()) {
      // A Not saved prompt from an earlier try, whose edits have saved since, goes too.
      setLeaving(null);
      return go();
    }
    setLeaving({ go, failed: false });
    if (await saveEverything()) {
      setLeaving(null);
      go();
    } else setLeaving({ go, failed: true });
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;

  useEffect(() => {
    const onHash = () => void leaveRef.current(() => setRoute(routeOf(location.hash)));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const place = route.view === 'card' ? `card:${route.card}` : route.view === 'share' ? `share:${route.url}` : route.view;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [place]);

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
        {(session) =>
          route.view === 'card' ? (
            <CardPage key={place} session={session} cardId={route.card} back={back} />
          ) : route.view === 'share' ? (
            <SharePage key={place} session={session} url={route.url} back={back} />
          ) : route.view === 'queue' ? (
            <QueuePage key={hashOf(route)} session={session} filters={route.filters} back={back} leave={leave} />
          ) : (
            <Home session={session} filters={route.filters} onFilters={onFilters} />
          )
        }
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

const SIDES = [
  ['left', 'Left'],
  ['right', 'Right'],
] as const;

function PanelSideSetting() {
  const [side, setSide] = usePanelSide();
  return <SettingChoice label="Species panel" value={side} options={SIDES} onChange={setSide} note="On wide screens" />;
}

/**
 * Every upload with photos left to tag, one after another, in Home's order. The list is read once on the way in;
 * a reload reads it again and so opens the first upload still not done, which is where the person was.
 */
function QueuePage({ session, filters, back, leave }: { session: Session; filters: Filters; back: string; leave: (go: () => void) => void }) {
  const [queue, setQueue] = useState<CardSummary[] | 'failed' | null>(null);
  const [at, setAt] = useState(0);
  useEffect(() => {
    readCards(session.bucket).then(
      (cards) => setQueue(queueOf(cards, filters)),
      () => setQueue('failed'),
    );
  }, [session, filters.site, filters.range]);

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
  const id = queue[at].deployment.deploymentID;
  return <CardPage key={id} session={session} cardId={id} back={back} queue={step} />;
}

function CardPage({ session, cardId, back, queue }: { session: Session; cardId: string; back: string; queue?: QueueStep }) {
  const [state, setState] = useState<{ card: Card | null; about: About; species: Species[] } | 'failed' | null>(null);
  const [helpers, setHelpers] = useState<Helper[]>([]);
  useEffect(() => {
    Promise.all([loadSettings(session), loadCard(session, cardId)]).then(
      ([settings, card]) => {
        setState({ ...settings, card });
        // Others' tags come after the photos; the screen works without them.
        if (card?.own)
          readHelpers(session.bucket, card.photos, settings.species, card.site.observations, cardId).then(
            (found) => setHelpers(found.get(cardId) ?? []),
            () => {},
          );
      },
      () => setState('failed'),
    );
  }, [session, cardId]);

  if (!state) return <Message>Loading the photos…</Message>;
  if (state === 'failed') return <Message warn>We couldn't open these photos. Check your internet connection, then reload the page.</Message>;
  if (!state.card)
    return (
      <Message warn>
        These photos aren't here. <a className="text-accent underline" href={back}>Go back to the start</a>.
      </Message>
    );
  return <CardScreen session={session} about={state.about} species={state.species} card={state.card} back={back} queue={queue} helpers={helpers} />;
}

/** An upload someone shared, opened from its link. Tags save to the person's own package and go back to the owner. */
function SharePage({ session, url, back }: { session: Session; url: string; back: string }) {
  const [state, setState] = useState<{ card: Card; about: About; species: Species[] } | { refused: string } | 'failed' | null>(null);
  useEffect(() => {
    loadConfig()
      .then((config) => Promise.all([loadSettings(session), loadShareCard(session, url, config.endpoint)]))
      .then(
        ([settings, card]) => {
          rememberLink(card.share.id, url, card.share.by, session.code, card.photos.length);
          setState({ ...settings, card });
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
  return <CardScreen session={session} about={state.about} species={state.species} card={state.card} back={back} />;
}

function CardScreen({ session, about, species, card, back, queue, helpers }: {
  session: Session;
  about: About;
  species: Species[];
  card: Card;
  back: string;
  queue?: QueueStep;
  helpers?: Helper[];
}) {
  const tagging = useTagging(session, about, card);
  return (
    <SimpleTag
      session={session}
      species={species}
      card={card}
      title={card.share ? sharedLine(card.deployment, card.share.by) : deploymentLine(card.deployment)}
      phoneTitle={card.share ? sharedLine(card.deployment, card.share.by) : deploymentLine(card.deployment, false)}
      tagging={tagging}
      back={back}
      queue={queue}
      helpers={helpers}
      actions={card.own && <ShareButton session={session} about={about} deployment={card.deployment} />}
      note={card.share && <ShareNote share={card.share} />}
    />
  );
}

/** Who shared the upload, and whether the helper's tags still reach them. */
function ShareNote({ share }: { share: NonNullable<Card['share']> }) {
  if (!useShareEnded(share)) return <>Shared by {share.by}. The link works until {endDate.format(share.ends)}.</>;
  return (
    <span className="text-warn">
      Shared by {share.by}. This share has ended: your tags are still saved for you, but they no longer reach {share.by}.
    </span>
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
