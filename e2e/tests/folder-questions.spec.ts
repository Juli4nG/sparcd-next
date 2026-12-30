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

test('Back to the folder and Next again keeps the answers, and choosing a folder starts them afresh', async () => {
  await choose();
  const next = page.getByRole('button', { name: 'Next' });
  await next.click();
  await site('Mesquite Tank').click();
  await page.getByLabel('Another day:').fill('2025-11-17');
  await next.click();
  const notes = page.getByRole('textbox', { name: /^Notes/ });
  await notes.fill('strap was broken');
  const back = async () => {
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '← Back' }).click();
  };
  await back();
  await next.click();
  await expect(page.getByRole('list', { name: 'Sites' }).getByRole('button').first()).toContainText('Mesquite Tank');
  await site('Mesquite Tank').click();
  await expect(page.getByLabel('Another day:')).toHaveValue('2025-11-17');
  await next.click();
  await expect(notes).toHaveValue('strap was broken');

  await back();
  await choose();
  await next.click();
  await site('Mesquite Tank').click();
  await expect(page.getByLabel('Another day:')).toHaveValue('');
  await page.getByRole('button', { name: /^Yesterday/ }).click();
  await expect(notes).toHaveValue('');
});
