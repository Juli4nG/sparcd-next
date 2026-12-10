import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { makeFolder, type Folder } from './photos';
import { signIn } from './tagging';

// Adjust goes back to normal on the next photo unless kept, and All photos has a Brighten of its own.
test.describe.configure({ mode: 'serial' });

let page: Page;
let folder: Folder;
let href: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  folder = await makeFolder(page, 'owl-canyon', 3, 20);
});

test.afterAll(async () => {
  await page?.close();
  if (folder) rmSync(dirname(folder.dir), { recursive: true, force: true });
});

async function showing(n: number) {
  await expect(page.getByText(`Photo ${n} of 3`, { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
}

const layer = () => page.getByTestId('photo-layer');
const brightness = () => page.getByRole('slider', { name: 'Brightness' });

test('uploads a folder', async () => {
  test.setTimeout(120_000);
  await page.goto('/upload/');
  await signIn(page, 'brightener');
  await page.goto('/upload/#send');
  await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await expect(page.getByTestId('found')).toHaveText('3 photos found');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await page.getByRole('button', { name: /^From the folder name/ }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('saved')).toHaveText('All 3 photos are uploaded', { timeout: 60_000 });
  href = (await page.getByRole('link', { name: 'Tag them now' }).getAttribute('href'))!;
});

test('Adjust goes back to normal on the next photo', async () => {
  await page.goto(href);
  await showing(1);
  await page.getByRole('button', { name: 'Adjust the photo' }).click();
  await brightness().fill('150');
  await expect(layer()).toHaveAttribute('style', /brightness\(150%\)/);
  await page.getByRole('button', { name: 'Next photo' }).click();
  await showing(2);
  await expect(brightness()).toHaveValue('100');
  await expect(layer()).not.toHaveAttribute('style', /brightness/);
});

test('Keep for every photo keeps it from photo to photo, and in this browser', async () => {
  const keep = page.getByRole('switch', { name: 'Keep for every photo' });
  await expect(keep).not.toBeChecked();
  await keep.check();
  await brightness().fill('150');
  await page.getByRole('button', { name: 'Next photo' }).click();
  await showing(3);
  await expect(brightness()).toHaveValue('150');
  await expect(layer()).toHaveAttribute('style', /brightness\(150%\)/);

  await page.reload();
  await showing(1);
  await expect(layer()).toHaveAttribute('style', /brightness\(150%\)/);
  await page.getByRole('button', { name: 'Adjust the photo' }).click();
  await expect(keep).toBeChecked();
  await keep.uncheck();
  await page.getByRole('button', { name: 'Next photo' }).click();
  await showing(2);
  await expect(layer()).not.toHaveAttribute('style', /brightness/);
});

test('All photos brightens every photo at once, and the browser remembers it', async () => {
  await page.getByRole('button', { name: 'All photos' }).click();
  const grid = page.getByRole('list', { name: 'All photos' });
  const button = page.getByRole('button', { name: /^Brighten every photo/ });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await expect(button).toHaveText('Brighter');
  await expect(grid.locator('img')).toHaveCount(3);
  for (const img of await grid.locator('img').all()) await expect(img).toHaveAttribute('style', /brighten-1/);

  await page.reload();
  await page.getByRole('button', { name: 'All photos' }).click();
  await expect(button).toHaveText('Brighter');
  await expect(grid.locator('img').first()).toHaveAttribute('style', /brighten-1/);
  // The one-photo view keeps its own Brighten.
  await page.getByRole('button', { name: 'Photo', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Brighten the photo/ })).toHaveAttribute('aria-pressed', 'false');
  await expect(layer()).not.toHaveAttribute('style', /brighten/);
});
