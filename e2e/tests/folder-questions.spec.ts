import { cpSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeFolder } from './photos';
import { signIn } from './tagging';

let page: Page;
/** One photo in a folder whose name says neither its site nor its date. */
let dir: string;
const question = (name: string) => page.getByRole('heading', { level: 1, name });
const site = (name: string) => page.getByRole('list', { name: 'Sites' }).getByRole('button', { name });

test.beforeEach(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  const made = await makeFolder(page, 'card', 1, 10);
  dir = join(dirname(made.dir), 'card');
  renameSync(made.dir, dir);
  await page.goto('/upload/');
  await signIn(page, 'answerer');
  await page.goto('/upload/#send');
});
test.afterEach(async () => {
  await page.context().close();
  rmSync(dirname(dir), { recursive: true, force: true });
});
const choose = () => page.locator('input[aria-label="Folder of photos"]').setInputFiles(dir);

test('photos in a trash folder on the card are left out', async () => {
  cpSync(join(dir, 'IMG_0001.JPG'), join(dir, '.Trash-1000', 'files', 'IMG_0900.JPG'));
  await choose();
  await expect(page.getByTestId('found')).toHaveText('1 photo found');
});

test('a double-click answers only the question it was made on', async () => {
  await choose();
  await page.getByRole('button', { name: 'Next' }).dblclick({ delay: 50 });
  await expect(question('Where was the camera?')).toBeVisible();
  // The second click lands on Yesterday.
  await site('Cholla Flat').dblclick({ delay: 50 });
  await expect(question('When were these photos collected?')).toBeVisible();
  await page.getByRole('button', { name: /^Yesterday/ }).click();
  await expect(question('Anything to add?')).toBeVisible();
});
