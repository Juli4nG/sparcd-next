import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { addVideoAt, makeFolder, type Folder } from './photos';
import { signIn } from './tagging';

// Clicks and keys one after the other, in uploads of photos and videos.
test.describe.configure({ mode: 'serial' });

let page: Page;
const folders: Folder[] = [];

async function upload(videos: [name: string, minute: number, second?: number][], daysAgo: number, photos: number): Promise<string> {
  const folder = await makeFolder(page, 'owl-canyon', photos, daysAgo);
  folders.push(folder);
  for (const v of videos) addVideoAt(folder, ...v);
  await page.goto('/upload/');
  await page.goto('/upload/#send');
  await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await page.getByRole('button', { name: /^From the folder name/ }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('saved')).toHaveText(/^All .* uploaded$/, { timeout: 60_000 });
  return (await page.getByRole('link', { name: 'Tag them now' }).getAttribute('href'))!;
}

async function showing(name: string) {
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  page = await browser.newPage();
  await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  await page.goto('/upload/');
  await signIn(page, 'filmer');
  await expect(page.getByRole('link', { name: 'Upload photos' })).toBeVisible();
  // Photos at 06:00 and 06:03; two videos within the minute after the second make a burst of 2 to 4, and 5 and 6 stand alone.
  const href = await upload([['VID_0011.MP4', 3, 20], ['VID_0012.MP4', 3, 40], ['VID_0013.MP4', 9], ['VID_0014.MP4', 12]], 30, 2);
  await page.goto(href);
  await showing('Photo 1 of 6');
});

test.afterAll(async () => {
  await page?.close();
  for (const f of folders) rmSync(dirname(f.dir), { recursive: true, force: true });
});

test('Shift+click after Select whole burst or Select all adds to it', async () => {
  await page.getByRole('button', { name: 'All photos', exact: true }).click();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  const tile = (n: number) => page.getByRole('list', { name: 'All photos' }).getByRole('button').nth(n - 1);
  const chosen = () => page.getByRole('list', { name: 'All photos' }).getByRole('button').evaluateAll((els) => els.flatMap((e, i) => (e.getAttribute('aria-pressed') === 'true' ? [i + 1] : [])));
  await tile(4).click();
  await page.getByRole('button', { name: 'Select whole burst' }).click();
  expect(await chosen()).toEqual([2, 3, 4]);
  await tile(6).click({ modifiers: ['Shift'] });
  expect(await chosen()).toEqual([2, 3, 4, 5, 6]);
  // The range can still shrink, down to the burst.
  await tile(5).click({ modifiers: ['Shift'] });
  expect(await chosen()).toEqual([2, 3, 4, 5]);
  await page.getByRole('button', { name: /^Select all/ }).click();
  await tile(5).click({ modifiers: ['Shift'] });
  expect(await chosen()).toEqual([1, 2, 3, 4, 5, 6]);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await showing('Photo 1 of 6');
});

test('Ctrl+Shift+Z, Redo elsewhere, does not undo another tag', async () => {
  const progress = page.getByTestId('progress');
  await page.keyboard.press('y');
  await showing('Photo 2 of 6');
  await page.keyboard.press('p');
  await showing('Video 3 of 6');
  await page.keyboard.press('Control+z');
  await showing('Photo 2 of 6');
  await expect(progress).toContainText('1 / 6 tagged');
  await page.keyboard.press('Control+Shift+Z');
  await page.keyboard.press('p');
  await showing('Video 3 of 6');
  await expect(progress).toContainText('2 / 6 tagged');

  // In All photos too, where Ctrl+Z works on a selection's tags.
  await page.getByRole('button', { name: 'All photos', exact: true }).click();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.keyboard.press('Control+Shift+Z');
  await expect(progress).toContainText('2 / 6 tagged');
  await page.keyboard.press('Control+z');
  await expect(progress).toContainText('1 / 6 tagged');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

const muted = () => page.locator('video').evaluate((v: HTMLVideoElement) => (v.muted = true));
const playing = () => page.locator('video').evaluate((v: HTMLVideoElement) => !v.paused);

test('Space plays the video after a click on Next photo after tagging, and does not turn that back on', async () => {
  await page.getByTestId('strip').getByRole('button', { name: /^Video 3/ }).click();
  await showing('Video 3 of 6');
  await muted();
  const box = page.getByRole('checkbox', { name: 'Next photo after tagging' });
  await page.getByText('Next photo after tagging').click();
  await expect(box).not.toBeChecked();
  await page.keyboard.press(' ');
  await expect.poll(playing).toBe(true);
  await expect(box).not.toBeChecked();
  // On a photo, or reached with Tab, Space turns it on and off as anywhere.
  await page.getByTestId('strip').getByRole('button', { name: /^Photo 2/ }).click();
  await showing('Photo 2 of 6');
  await box.check();
  await page.keyboard.press(' ');
  await expect(box).not.toBeChecked();
  await box.check();
});

test('Space on the last video of a finished upload plays it; Enter goes on to the next upload', async () => {
  test.setTimeout(90_000);
  await upload([['VID_0021.MP4', 4]], 20, 1);
  await page.goto('/tag/');
  await page.getByRole('link', { name: 'Tag photos' }).click();
  await showing('Photo 1 of 2');
  await page.keyboard.press('y');
  await showing('Video 2 of 2');
  await muted();
  await page.keyboard.press('p');
  const next = page.getByRole('button', { name: /^Next: Owl Canyon/ });
  await expect(next).toBeFocused();
  await page.keyboard.press(' ');
  await expect.poll(playing).toBe(true);
  await expect(next).toBeFocused();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/ of 6$/)).toBeVisible();
});
