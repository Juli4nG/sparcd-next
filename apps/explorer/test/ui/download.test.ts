import { expect, it } from 'vitest';
import { downloadName } from '../../src/lib/download';

const ID = '9f2c'.repeat(16);

it('saves a photo under its name on the card, else its media ID with the stored extension', () => {
  expect(downloadName({ fileName: 'IMG_0042.JPG', mediaID: ID, original: `Media/${ID}/IMG_0042.JPG` })).toBe('IMG_0042.JPG');
  expect(downloadName({ fileName: '', mediaID: ID, original: `Media/${ID}/clip.v2.MP4` })).toBe(`${ID}.MP4`);
  expect(downloadName({ fileName: '', mediaID: ID, original: `Media/${ID}.d/noext` })).toBe(ID);
});
