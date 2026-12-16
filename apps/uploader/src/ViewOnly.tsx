import { EXPLORE_URL, TAG_URL, focusRing } from '@sparcd/auth-ui';

/** A login that doesn't upload (GATE.md, `canUpload`): no upload flow, and the one way to what it does. A Tagger tags, a partner views. */
export function ViewOnly({ tagger }: { tagger: boolean }) {
  return (
    <main className="max-w-[1040px] mx-auto px-4 py-6 sm:px-6 sm:py-8">
      <p className="text-body text-ink" data-testid="view-only">
        {tagger ? "This login is for tagging the lab's photos, not uploading." : "This login is for viewing the lab's data, not uploading."}{' '}
        <a href={tagger ? TAG_URL : EXPLORE_URL} className={`text-accent underline underline-offset-4 ${focusRing}`}>
          {tagger ? 'Open the Tagger' : 'Open the Explorer'}
        </a>
      </p>
    </main>
  );
}
