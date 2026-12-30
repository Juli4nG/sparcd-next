import { longDate } from './cardLine';
import { mayGoLater, type Outcome, type Reason } from './send/send';
import { files, tally, uploadedLine, uploadedOf, wasWere, type Tally } from './send/words';

/** A sentence, and the files it is about. */
export type Note = { text: string; names?: string[] };

export type DoneWords = {
  /** Something from this folder is now in the chosen upload. */
  ok: boolean;
  heading: string;
  /** What the chosen upload got, for the line under the heading; absent when it got nothing. */
  here?: string;
  /** The files that didn't upload, a note for each reason. */
  failed: Required<Note>[];
  notes: Note[];
  /** Some of the files that didn't upload may go on another try. */
  retry: boolean;
  /** The upload to tag. */
  tagID?: string;
};

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const sorted = (names: string[]) => [...names].sort(collator.compare);
const counted = (names: string[]) => files(tally(names));
const one = (names: string[]) => names.length === 1;
const itThey = (names: string[]) => (one(names) ? 'it was' : 'they were');
/** "Owl Canyon, 19 November 2026": the date is the one in the deployment ID. */
const uploadAt = (site: string, deploymentID: string) => `${site}, ${longDate(deploymentID.slice(-10))}`;

/** What went wrong, in the order the Done screen lists them. */
const WHY: [Reason, (names: string[]) => string][] = [
  ['connection', (n) => `${counted(n)} didn’t upload because the connection dropped.`],
  ['unreadable', (n) => `${counted(n)} couldn’t be read from the folder.`],
  ['damaged', (n) => `${counted(n)} can’t be opened. ${one(n) ? 'The file' : 'The files'} may be damaged.`],
  ['notCleaned', (n) => `${counted(n)} couldn’t be cleaned of ${one(n) ? 'its' : 'their'} camera data, so ${one(n) ? 'it wasn’t' : 'they weren’t'} uploaded.`],
  ['tooBig', (n) => `${counted(n)} ${one(n) ? 'is' : 'are'} too big to upload (over 256 MB).`],
];

/** What the Done screen says. `site` is the name of the site the volunteer chose. */
export function doneWords(o: Outcome, cardNames: string[], site: string): DoneWords {
  const before = o.alreadySaved.filter((g) => g.deploymentID === o.deploymentID).flatMap((g) => g.names);
  const elsewhere = o.alreadySaved.filter((g) => g.deploymentID !== o.deploymentID);
  const kept = elsewhere.flatMap((g) => g.names);
  const lost = o.failed.map((f) => f.name);
  const all = tally(cardNames);
  const minus = (names: string[]): Tally => {
    const t = tally(names);
    return { photos: all.photos - t.photos, videos: all.videos - t.videos };
  };
  const here = minus([...lost, ...o.copies, ...kept]);
  const ok = here.photos + here.videos > 0;

  const heading = lost.length
    ? uploadedOf(minus(lost), all)
    : ok
      ? uploadedLine(here, all)
      : one(kept)
        ? `This ${tally(kept).videos ? 'video' : 'photo'} was already uploaded`
        : `These ${counted(kept)} were already uploaded`;

  const failed: Required<Note>[] = [];
  for (const [reason, text] of WHY) {
    const names = o.failed.filter((f) => f.reason === reason).map((f) => f.name);
    if (names.length) failed.push({ text: text(names), names: sorted(names) });
  }

  const notes: Note[] = [];
  if (before.length) notes.push({ text: `${counted(before)} ${wasWere(before)} already uploaded before.` });
  // A photo tagged through a share link has a row here, so it isn't uploaded again (FORMAT.md, Resume); its files are the sharer's.
  const shared = elsewhere.filter((g) => g.shared).flatMap((g) => g.names);
  if (shared.length) notes.push({ text: `${counted(shared)} ${one(shared) ? 'is' : 'are'} in an upload someone shared with you.` });
  for (const g of elsewhere.filter((g) => !g.shared)) {
    const where = `${counted(g.names)} ${one(g.names) ? 'is' : 'are'} already in your upload at ${uploadAt(g.site, g.deploymentID)}`;
    notes.push({ text: g.removed ? `${where}, which an admin removed. Ask an admin to bring it back.` : `${where}.` });
  }
  if (kept.length)
    notes.push({ text: `Photos stay in the upload they first came in with, so ${one(kept) ? 'it wasn’t' : 'they weren’t'} added to ${uploadAt(site, o.deploymentID)}.` });
  if (o.copies.length)
    notes.push({
      text: `${counted(o.copies)} ${one(o.copies) ? 'is a copy of another file' : 'are copies of other files'} in this folder, so ${itThey(o.copies)} uploaded once.`,
    });

  return {
    ok,
    heading,
    here: ok ? files(here) : undefined,
    failed,
    notes,
    retry: o.failed.some((f) => mayGoLater(f.reason)),
    tagID: o.cardHasPhotos ? o.deploymentID : elsewhere.length === 1 && !elsewhere[0].removed && !elsewhere[0].shared ? elsewhere[0].deploymentID : undefined,
  };
}
