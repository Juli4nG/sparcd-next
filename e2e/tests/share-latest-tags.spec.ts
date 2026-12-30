import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { makeLink, photoShown, signIn, tagFromFilter, uploadFolder } from './tagging';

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

test("a photo tagged Human just before Create link isn't in the link", async () => {
  folder = await makeFolder(sia, 'owl-canyon', 2, 12);
  await uploadFolder(sia, 'sharer', folder);
  await tagFromFilter(sia, 1, 'Human');
  await sam.goto(await makeLink(sia));
  await signIn(sam, 'sharee');
  await expect(sam.getByTestId('progress')).toContainText('0 / 1 tagged');
});

test("there is no link while the latest tags can't be saved", async () => {
  folder = await makeFolder(sia, 'owl-canyon', 2, 8);
  await uploadFolder(sia, 'sharer', folder);
  await sia.route(/\/sparcd-next-[a-z0-9]+\/observations\.csv/, (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
  await tagFromFilter(sia, 1, 'Human');
  await sia.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = sia.getByRole('dialog', { name: 'Share for tagging' });
  await dialog.getByRole('button', { name: 'Create link' }).click();
  // The save is tried again for up to 15 s first.
  await expect(dialog.getByRole('alert')).toHaveText("We couldn't save your latest tags yet, so we didn't create a link. Try again once they're saved.", { timeout: 25_000 });
  await expect(dialog.getByRole('textbox', { name: 'Share link' })).toHaveCount(0);
});

test('a photo tagged in another tab since is asked about before there is a link, which then leaves out the Human one', async () => {
  folder = await makeFolder(sia, 'owl-canyon', 2, 7);
  await uploadFolder(sia, 'sharer', folder);
  const other = await sia.context().newPage();
  await other.goto(sia.url());
  await photoShown(other, 1);
  await sia.bringToFront();
  await tagFromFilter(sia, 1, 'Bobcat');
  await expect(sia.locator('[data-save-status=saved]').first()).toBeAttached();

  await other.bringToFront();
  await tagFromFilter(other, 1, 'Human');
  await other.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = other.getByRole('dialog', { name: 'Share for tagging' });
  await dialog.getByRole('button', { name: 'Create link' }).click();
  await other.getByRole('dialog', { name: 'Which tags are right?' }).getByRole('button', { name: "Use this computer's" }).click();
  await expect(dialog.getByRole('textbox', { name: 'Share link' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Create link' }).click();
  await expect(dialog).toContainText('New link. Works until');
  await sam.goto(await dialog.getByRole('textbox', { name: 'Share link' }).inputValue());
  await signIn(sam, 'sharee');
  await expect(sam.getByTestId('progress')).toContainText('0 / 1 tagged');
});
