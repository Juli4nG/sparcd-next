import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { makeLink, saved, signIn, tagFromFilter, uploadFolder } from './tagging';

let sia: Page;
let sam: Page;
let folder: Folder;

test.beforeEach(async ({ browser }) => {
  sia = await (await browser.newContext()).newPage();
  sam = await (await browser.newContext()).newPage();
  for (const page of [sia, sam]) await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
});

test.afterEach(async () => {
  await sia.context().close();
  await sam.context().close();
  if (folder) rmSync(dirname(folder.dir), { recursive: true, force: true });
});

test('someone who tagged photos from a link and uploads the same folder is told which stay in the shared upload', async () => {
  folder = await makeFolder(sia, 'owl-canyon', 3, 10);
  await uploadFolder(sia, 'sharer', folder);
  await sam.goto(await makeLink(sia));
  await signIn(sam, 'sharee');
  await tagFromFilter(sam, 1, 'Bobcat');
  await tagFromFilter(sam, 2, 'Coyote');
  await saved(sam);
  await sam.goto('/upload/#send');
  await sam.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await sam.getByRole('button', { name: 'Next' }).click();
  await sam.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await sam.getByRole('button', { name: /^From the folder name/ }).click();
  await sam.getByRole('button', { name: 'Finish' }).click();
  await expect(sam.getByTestId('saved')).toHaveText('1 photo is uploaded');
  await expect(sam.getByText('2 photos are in an upload someone shared with you.')).toBeVisible();
});
