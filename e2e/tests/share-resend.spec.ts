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

test("a helper's last tags, which didn't reach the owner, go when the link is opened again", async () => {
  folder = await makeFolder(sia, 'owl-canyon', 2, 9);
  await uploadFolder(sia, 'sharer', folder);
  const drops = /\/shared\/[a-z2-7]{26}\/tags\//;
  await sam.route(drops, (route) => route.abort());
  const link = await makeLink(sia);
  await sam.goto(link);
  await signIn(sam, 'sharee');
  await tagFromFilter(sam, 1, 'Bobcat');
  const failed = sam.waitForEvent('requestfailed', (r) => drops.test(r.url()));
  await tagFromFilter(sam, 2, 'Coyote');
  await saved(sam);
  await failed;
  await sam.unroute(drops);
  await sam.reload();
  await expect(sam.getByTestId('progress')).toContainText('2 / 2 tagged');
  await expect(async () => {
    await sia.reload();
    await expect(sia.getByRole('button', { name: /^Use .*'s tags on 2 untagged photos$/ })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
});
