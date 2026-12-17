import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { signIn } from './tagging';

// A person's keys: set from the species in the Keys dialog by pressing the key, never moved by tagging, the same
// on another computer, and a key pressed again adds one to the count.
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

const keysSaved = (p: Page) => p.waitForResponse((r) => r.url().endsWith('/tagger-keys.json') && r.request().method() === 'PUT' && r.ok());
const dialog = (p: Page) => p.getByRole('dialog', { name: 'Keys' });
const row = (p: Page, species: string) => dialog(p).getByRole('listitem').filter({ has: p.getByText(species, { exact: true }) });
const caps = (p: Page, species: string) => row(p, species).locator('kbd');

async function setKey(p: Page, species: string, key: string) {
  await dialog(p).getByRole('textbox', { name: 'Filter species' }).fill(species);
  await dialog(p).getByRole('button', { name: `Set key for ${species}` }).click();
  await expect(row(p, species)).toContainText('Press a letter, a number from 1 to 9, or Shift.');
  const saved = keysSaved(p);
  await p.keyboard.press(key);
  await saved;
}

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

test('the Keys dialog lists each species with its key, and Set key takes the next key pressed', async () => {
  await page.goto(href);
  await showing(page, 1);
  await page.getByRole('button', { name: 'Keys', exact: true }).click();
  await expect(caps(page, 'Bobcat')).toHaveText(['L']);
  await expect(caps(page, 'Ghost')).toHaveText(['0', 'G']);
  await expect(row(page, 'Jaguar')).toContainText('No key');

  await setKey(page, 'Jaguar', '1');
  await expect(caps(page, 'Jaguar')).toHaveText(['1']);
  await setKey(page, 'Ocelot', 'x');
  await expect(caps(page, 'Ocelot')).toHaveText(['X']);
  await page.getByRole('button', { name: 'Done' }).click();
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

test('tagging a species often never gives it a key or moves one', async () => {
  for (const n of [3, 4, 5]) {
    await page.getByTestId('strip').getByRole('button', { name: new RegExp(`^Photo ${n}`) }).click();
    await showing(page, n);
    await page.keyboard.press('/');
    await page.keyboard.type('Puma');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('strip').getByRole('button', { name: `Photo ${n}, tagged` })).toBeVisible();
  }
  await expect(page.locator('[data-save-status="saved"]')).toBeVisible();
  await page.reload();
  await showing(page, 1);
  await page.getByRole('button', { name: 'Keys', exact: true }).click();
  await expect(dialog(page).getByRole('region', { name: 'Tagged most often' }).getByRole('listitem').first()).toContainText('Puma');
  await expect(caps(page, 'Puma')).toHaveText(['P']);
  await expect(caps(page, 'Jaguar')).toHaveText(['1']);
  await expect(caps(page, 'Ocelot')).toHaveText(['X']);
  await expect(dialog(page).locator('kbd', { hasText: /^[2-9]$/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
});

test('Shift on its own tags the species put on it; held for a capital or a click it tags nothing', async () => {
  await page.getByRole('button', { name: 'Keys', exact: true }).click();
  await setKey(page, 'Opossum', 'Shift');
  await expect(caps(page, 'Opossum')).toHaveText(['Shift']);
  await page.getByRole('button', { name: 'Done' }).click();
  await showing(page, 1);
  const receipt = page.getByTestId('receipt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('P');
  await page.keyboard.up('Shift');
  await expect(receipt).toContainText('Puma on photo 1');
  await page.keyboard.down('Shift');
  await page.getByRole('button', { name: 'Brighten the photo: off' }).click();
  await page.keyboard.up('Shift');
  await expect(receipt).toContainText('Puma on photo 1');
  await page.keyboard.press('Shift');
  await expect(receipt).toContainText('Opossum on photo 1');
  // → held, and Shift pressed before → repeats: the photo moved to isn't tagged.
  await page.keyboard.down('ArrowRight');
  await page.keyboard.press('Shift');
  await page.keyboard.up('ArrowRight');
  await expect(receipt).not.toContainText('photo 2');
});

test('the keys are the same on another computer', async ({ browser }) => {
  const other = await browser.newContext();
  const there = await other.newPage();
  await there.route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  await there.goto(href);
  await signIn(there, 'keyer');
  await showing(there, 1);
  await there.getByRole('button', { name: 'Keys', exact: true }).click();
  await expect(caps(there, 'Jaguar')).toHaveText(['1']);
  await expect(caps(there, 'Ocelot')).toHaveText(['X']);
  await expect(caps(there, 'Puma')).toHaveText(['P']);
  await expect(caps(there, 'Opossum')).toHaveText(['Shift']);
  await other.close();
});
