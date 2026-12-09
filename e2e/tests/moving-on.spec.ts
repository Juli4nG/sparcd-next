import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { addVideoAt, makeFolder, type Folder } from './photos';
import { signIn } from './tagging';

// Moving from photo to photo while tagging: after tagging a whole upload at once, and in an upload of photos and videos.
test.describe.configure({ mode: 'serial' });

let page: Page;
let photos: Folder;
let mixed: Folder;
let photosHref: string;
let mixedHref: string;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.context().route(/^https:\/\/arizona\.box\.com\//, (route) => route.abort());
  photos = await makeFolder(page, 'owl-canyon', 6, 30);
  // Photos at 06:00, 06:03, 06:06 and 06:09; a video after the second and one after the third.
  mixed = await makeFolder(page, 'owl-canyon', 4, 25);
  addVideoAt(mixed, 'VID_0005.MP4', 4);
  addVideoAt(mixed, 'VID_0006.MP4', 7);
});

test.afterAll(async () => {
  await page?.close();
  for (const f of [photos, mixed]) if (f) rmSync(dirname(f.dir), { recursive: true, force: true });
});

async function upload(folder: Folder, found: string, saved: string): Promise<string> {
  // Through the start page, so a flow left on its done screen at #send starts fresh.
  await page.goto('/upload/');
  await page.goto('/upload/#send');
  await page.locator('input[aria-label="Folder of photos"]').setInputFiles(folder.dir);
  await expect(page.getByTestId('found')).toHaveText(found);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('list', { name: 'Sites' }).getByRole('button').first().click();
  await page.getByRole('button', { name: /^From the folder name/ }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByTestId('saved')).toHaveText(saved, { timeout: 60_000 });
  return (await page.getByRole('link', { name: 'Tag them now' }).getAttribute('href'))!;
}

/** The item `name` ("Photo 3", "Video 2") is on screen and takes answers. */
async function showing(name: string, of: number) {
  await expect(page.getByText(`${name} of ${of}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Photo' })).toHaveAttribute('data-shown', 'true');
}

test('uploads a folder of photos and one of photos and videos', async () => {
  test.setTimeout(120_000);
  await page.goto('/upload/');
  await signIn(page, 'volunteer');
  await expect(page.getByRole('link', { name: 'Upload photos' })).toBeVisible();
  photosHref = await upload(photos, '6 photos found', 'All 6 photos are uploaded');
  mixedHref = await upload(mixed, '4 photos and 2 videos found', 'All 4 photos and 2 videos are uploaded');
});

test('the line under the photo that confirms a tag shows only on that photo', async () => {
  await page.goto(photosHref);
  await showing('Photo 1', 6);
  await page.keyboard.press('/');
  await page.keyboard.type('Bobcat');
  await page.keyboard.press('Enter');
  await showing('Photo 2', 6);
  const receipt = page.getByTestId('receipt');
  await expect(receipt).toBeEmpty();
  await page.keyboard.press('ArrowLeft');
  await showing('Photo 1', 6);
  await expect(receipt).toContainText('Bobcat on photo 1');
});

test('after tagging every photo Blank at once, a photo opened from the grid is the one shown, and tags move on through the upload', async () => {
  await page.goto(photosHref);
  await showing('Photo 1', 6);
  await page.getByRole('button', { name: 'All photos' }).click();
  const grid = page.getByRole('list', { name: 'All photos' });
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('button', { name: 'Select all 6' }).click();
  await page.getByRole('button', { name: /^Tag selected/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Blank/ }).click();
  await expect(page.getByTestId('progress')).toContainText('6 / 6 tagged');

  await grid.getByRole('button', { name: 'Photo 3, Blank' }).click();
  await showing('Photo 3', 6);
  await page.getByRole('button', { name: 'Next photo' }).click();
  await showing('Photo 4', 6);

  // A photo marked Blank that has an animal after all: the species takes Blank's place, and the next photo comes up.
  await page.keyboard.press('/');
  await page.keyboard.type('Bobcat');
  await page.keyboard.press('Enter');
  await showing('Photo 5', 6);
  // Blank again on a Blank photo says it is right, and moves on too.
  await page.keyboard.press('0');
  await showing('Photo 6', 6);
  await page.keyboard.press('ArrowLeft');
  await showing('Photo 5', 6);
  await page.keyboard.press('ArrowLeft');
  await showing('Photo 4', 6);
  await expect(page.getByRole('button', { name: 'Remove Bobcat from this photo' })).toBeVisible();
});
