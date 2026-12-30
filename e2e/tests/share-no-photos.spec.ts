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

test('a link to photos that are all tagged Human opens and says it has none', async () => {
  folder = await makeFolder(sia, 'owl-canyon', 2, 11);
  await uploadFolder(sia, 'sharer', folder);
  await tagFromFilter(sia, 1, 'Human');
  await tagFromFilter(sia, 2, 'Human');
  await saved(sia);
  await sam.goto(await makeLink(sia));
  await signIn(sam, 'sharee');
  await expect(sam.getByText('This upload has no photos.')).toBeVisible();
  await expect(sam.getByRole('link', { name: 'Back to uploads' })).toBeVisible();
});
