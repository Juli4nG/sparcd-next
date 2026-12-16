import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ViewOnly } from '../src/ViewOnly';

it('tells a Tagger the login tags and a partner it views, each with the way there', () => {
  const tagger = renderToStaticMarkup(<ViewOnly tagger />);
  expect(tagger).toContain('This login is for tagging the lab&#x27;s photos, not uploading.');
  expect(tagger).toContain('href="/tag/"');
  const partner = renderToStaticMarkup(<ViewOnly tagger={false} />);
  expect(partner).toContain('This login is for viewing the lab&#x27;s data, not uploading.');
  expect(partner).toContain('href="/explore/"');
});
