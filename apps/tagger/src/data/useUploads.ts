import { useEffect, useRef, useState } from 'react';
import { readPackageShown, type Session, type Species } from '@sparcd/bucket';
import { cardSummaries, loadSettings, type CardSummary } from './card';
import { helperNote, readHelpers, type Helper } from './helpers';
import { keepShown, readLabCards, type LabCards } from './lab';
import { sharedSummaries, type SharedSummary } from './share';
import { tagsFromRows } from './tags';

const EVERY_MS = 20_000;

/** Runs `job` at once, again every 20 s while the page shows, and when it shows again; never two at a time. */
function useEvery20s(job: () => Promise<void>) {
  const latest = useRef(job);
  latest.current = job;
  useEffect(() => {
    let live = true;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const visible = () => document.visibilityState === 'visible';
    const run = async () => {
      clearTimeout(timer);
      if (running) return;
      running = true;
      await latest.current();
      running = false;
      if (live && visible()) timer = setTimeout(run, EVERY_MS);
    };
    const onVisible = () => void (visible() ? run() : clearTimeout(timer));
    void run();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}

/**
 * What Home lists, kept fresh: the person's own uploads with `notes` on what helpers did, by deploymentID, the lab's, and those
 * shared with them. A part is null until it has been read once, and a failed read leaves what was there.
 */
export function useUploads(session: Session) {
  const [own, setOwn] = useState<{ cards: CardSummary[]; shared: SharedSummary[] } | null>(null);
  const [notes, setNotes] = useState(new Map<string, string>());
  const [lab, setLab] = useState<LabCards | null>(null);
  const [failed, setFailed] = useState(false);
  const [labFailed, setLabFailed] = useState(false);
  const known = useRef<Species[]>();

  const readOwn = async () => {
    const rows = await readPackageShown(session.bucket, true);
    // An upload still being written has its deployment before any of its photos.
    // A Tagger can't save tags on their own, from when they uploaded.
    setOwn(session.tagger ? { cards: [], shared: [] } : { cards: cardSummaries(rows).filter((c) => c.photos > 0), shared: sharedSummaries(rows, session.code) });
    setFailed(false);
    return rows;
  };
  const readNotes = async (rows: Awaited<ReturnType<typeof readOwn>>, species: Species[]) => {
    const tags = tagsFromRows(rows.observations);
    const note = (list: Helper[]) => list.map((h) => helperNote(h, (id) => tags.get(id))).join(' · ');
    const found = await readHelpers(session.bucket, rows.media, species, rows.observations);
    setNotes(new Map([...found].map(([id, list]) => [id, note(list)])));
  };
  useEvery20s(async () => {
    const species = known.current ? Promise.resolve(known.current) : loadSettings(session).then((s) => (known.current = s.species));
    const mine = readOwn();
    await Promise.all([
      mine.catch(() => setFailed(true)),
      // Others' tags come after the list; it works without them.
      Promise.all([mine, species]).then(([rows, list]) => readNotes(rows, list)).catch(() => {}),
      species
        .then((list) => readLabCards(session, list))
        .then(
          (next) => {
            setLab((shown) => keepShown(shown, next));
            setLabFailed(false);
          },
          () => setLabFailed(true),
        ),
    ]);
  });
  return { own, notes, lab, failed, labFailed };
}
