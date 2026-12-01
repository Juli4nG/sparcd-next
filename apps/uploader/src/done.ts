import { longDate } from './cardLine';
import type { Outcome } from './send/send';
import { files, tally, uploadedLine, wasWere, type Tally } from './send/words';

/** A sentence, and the files it is about. */
export type Note = { text: string; names?: string[] };

export type DoneWords = {
  /** Something from this folder is now in the chosen upload. */
  ok: boolean;
  heading: string;
  /** What the chosen upload got, for the line under the heading; absent when it got nothing. */
  here?: string;
  notes: Note[];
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

/** What the Done screen says. `site` is the name of the site the volunteer chose. */
export function doneWords(o: Outcome, cardNames: string[], site: string): DoneWords {
  const before = o.alreadySaved.filter((g) => g.deploymentID === o.deploymentID).flatMap((g) => g.names);
  const elsewhere = o.alreadySaved.filter((g) => g.deploymentID !== o.deploymentID);
  const kept = elsewhere.flatMap((g) => g.names);
  const all = tally(cardNames);
  const away = tally([...o.leftOut, ...o.notCleaned, ...o.tooBig, ...o.copies, ...kept]);
  const here: Tally = { photos: all.photos - away.photos, videos: all.videos - away.videos };
  const ok = here.photos + here.videos > 0;

  const heading = ok
    ? uploadedLine(here, all)
    : kept.length
      ? one(kept)
        ? `This ${tally(kept).videos ? 'video' : 'photo'} was already uploaded`
        : `These ${counted(kept)} were already uploaded`
      : 'Nothing was uploaded';

  const notes: Note[] = [];
  if (before.length) notes.push({ text: `${counted(before)} ${wasWere(before)} already uploaded before.` });
  for (const g of elsewhere) notes.push({ text: `${counted(g.names)} ${one(g.names) ? 'is' : 'are'} already in your upload at ${uploadAt(g.site, g.deploymentID)}.` });
  if (kept.length)
    notes.push({ text: `Photos stay in the upload they first came in with, so ${one(kept) ? 'it wasn’t' : 'they weren’t'} added to ${uploadAt(site, o.deploymentID)}.` });
  if (o.copies.length)
    notes.push({
      text: `${counted(o.copies)} ${one(o.copies) ? 'is a copy of another file' : 'are copies of other files'} in this folder, so ${itThey(o.copies)} uploaded once.`,
    });
  if (o.leftOut.length) notes.push({ text: `${counted(o.leftOut)} couldn’t be read, so ${itThey(o.leftOut)} left out.`, names: sorted(o.leftOut) });
  if (o.notCleaned.length)
    notes.push({
      text: `${counted(o.notCleaned)} couldn’t be cleaned of ${one(o.notCleaned) ? 'its' : 'their'} camera data, so ${one(o.notCleaned) ? 'it wasn’t' : 'they weren’t'} uploaded.`,
      names: sorted(o.notCleaned),
    });
  if (o.tooBig.length) notes.push({ text: `${counted(o.tooBig)} ${one(o.tooBig) ? 'is' : 'are'} too big to upload (over 256 MB).`, names: sorted(o.tooBig) });

  return {
    ok,
    heading,
    here: ok ? files(here) : undefined,
    notes,
    tagID: o.cardHasPhotos ? o.deploymentID : elsewhere.length === 1 ? elsewhere[0].deploymentID : undefined,
  };
}
