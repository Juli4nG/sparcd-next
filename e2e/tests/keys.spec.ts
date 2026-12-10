import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { signIn } from './tagging';

// A person's keys: chosen in the Keys panel, kept however common other species get, the same on another computer,
// and a key pressed again adds one to the count.
test.describe.configure({ mode: 'serial' });

let page: Page;
let folder: Folder;
let href: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  folder = await makeFolder(page, 'owl-canyon', 5, 15);
});

test.afterAll(async () => {
  await page?.close();
  if (folder) rmSync(dirname(folder.dir), { recursive: true, force: true });
});

async function showing(p: Page, n: number) {
  await expect(p.getByText(`Photo ${n} of 5`, { exact: true })).toBeVisible();
  await expect(p.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
}

const keysSaved = (p: Page) => p.waitForResponse((r) => r.url().endsWith('/keys.json') && r.request().method() === 'PUT' && r.ok());

async function choose(p: Page, key: string, species: string) {
  const dialog = p.getByRole('dialog', { name: 'Keys' });
  await dialog.getByRole('button', { name: `Change key ${key}` }).click();
  await expect(dialog.getByRole('heading', { name: `Choose a species for key ${key}` })).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Filter species' }).fill(species);
  const saved = keysSaved(p);
  await p.keyboard.press('Enter');
  await saved;
}

const row = (p: Page, list: 'Number keys' | 'Letter keys', n: number) => p.getByRole('dialog', { name: 'Keys' }).getByRole('region', { name: list }).getByRole('listitem').nth(n);

test('uploads a folder', async () => {
  test.setTimeout(120_000);
  await page.goto('/upload/');
  await signIn(page, 'keyer');
  await page.goto('/upload/#send');
  await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await expect(page.getByTestId('found')).toHaveText('5 photos found');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await page.getByRole('button', { name: /^From the folder name/ }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('saved')).toHaveText('All 5 photos are uploaded', { timeout: 60_000 });
  href = (await page.getByRole('link', { name: 'Tag them now' }).getAttribute('href'))!;
});

test('the Keys panel shows what each key tags, and sets a number and a letter key', async () => {
  await page.goto(href);
  await showing(page, 1);
  await page.getByRole('button', { name: 'Keys', exact: true }).click();
  await expect(row(page, 'Number keys', 0)).toContainText('Badger');
  await expect(row(page, 'Number keys', 0)).toContainText('For now');
  await expect(row(page, 'Number keys', 6)).toContainText('0Ghost');
  await expect(row(page, 'Letter keys', 11)).toContainText('LBobcat');

  await choose(page, '1', 'Jaguar');
  await expect(row(page, 'Number keys', 0)).toContainText('Jaguar');
  await expect(row(page, 'Number keys', 0)).not.toContainText('For now');
  await choose(page, 'X', 'Ocelot');
  await expect(row(page, 'Letter keys', 23)).toContainText('XOcelot');
  await expect(row(page, 'Letter keys', 23)).toContainText("Your choice. The lab's is nothing.");
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('group', { name: 'Common species' }).getByRole('button').nth(1)).toContainText('Jaguar');
});

test('a key tags, and pressed again adds one to the count', async () => {
  await page.keyboard.press('1');
  await showing(page, 2);
  await page.keyboard.press('x');
  await showing(page, 3);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await showing(page, 1);
  await page.keyboard.press('1');
  await expect(page.getByTestId('receipt')).toContainText('Jaguar: 2 on photo 1');
  await expect(page.getByRole('textbox', { name: 'Count of Jaguar' })).toHaveValue('2');
  await expect(page.getByText('Photo 1 of 5', { exact: true })).toBeVisible();
});

test('a species tagged more often never takes a key, and fills only a free one', async () => {
  // This session's tags count at once: Ocelot, tagged with X before, already took key 2 and keeps it,
  // so Puma takes the next free key while she tags, however often she tags it.
  const saved = keysSaved(page);
  for (const n of [3, 4, 5]) {
    await page.getByTestId('strip').getByRole('button', { name: new RegExp(`^Photo ${n}`) }).click();
    await showing(page, n);
    await page.keyboard.press('/');
    await page.keyboard.type('Puma');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('strip').getByRole('button', { name: `Photo ${n}, tagged` })).toBeVisible();
  }
  await saved;
  await expect(page.locator('[data-save-status="saved"]')).toBeVisible();
  await page.reload();
  await showing(page, 1);
  await page.getByRole('button', { name: 'Keys', exact: true }).click();
  await expect(row(page, 'Number keys', 0)).toContainText('Jaguar');
  await expect(row(page, 'Number keys', 1)).toContainText('Ocelot');
  await expect(row(page, 'Number keys', 2)).toContainText('Puma');
  await expect(row(page, 'Number keys', 2)).not.toContainText('For now');
  await page.getByRole('button', { name: 'Done' }).click();
});

test('the keys are the same on another computer', async ({ browser }) => {
  const other = await browser.newContext();
  const there = await other.newPage();
  await there.route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  await there.goto(href);
  await signIn(there, 'keyer');
  await showing(there, 1);
  await there.getByRole('button', { name: 'Keys', exact: true }).click();
  await expect(row(there, 'Number keys', 0)).toContainText('Jaguar');
  await expect(row(there, 'Number keys', 1)).toContainText('Ocelot');
  await expect(row(there, 'Number keys', 2)).toContainText('Puma');
  await expect(row(there, 'Letter keys', 23)).toContainText('XOcelot');
  await other.close();
});
