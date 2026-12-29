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
  await page.getByRole('dialog').getByRole('button', { name: /^Ghost( \(|$)/ }).click();
  await expect(page.getByTestId('progress')).toContainText('6 / 6 tagged');

  await grid.getByRole('button', { name: 'Photo 3, Ghost' }).click();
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

test('Space plays a video, and never presses again the button clicked last', async () => {
  await page.goto(mixedHref);
  await page.reload();
  await showing('Photo 1', 6);
  const next = page.getByRole('button', { name: 'Next photo' });
  await next.click();
  await showing('Photo 2', 6);
  await next.click();
  await showing('Video 3', 6);
  const video = page.locator('video');
  await video.evaluate((v: HTMLVideoElement) => (v.muted = true));
  await page.keyboard.press(' ');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);
  await expect(page.getByText('Video 3 of 6', { exact: true })).toBeVisible();
  await page.keyboard.press(' ');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Video 3 of 6', { exact: true })).toBeVisible();

  // A species clicked on photo 2 moves on to the video; Space there plays it, and tags nothing.
  await page.keyboard.press('ArrowLeft');
  await showing('Photo 2', 6);
  await page.getByRole('button', { name: 'Ghost', exact: true }).click();
  await showing('Video 3', 6);
  await page.locator('video').evaluate((v: HTMLVideoElement) => (v.muted = true));
  await page.keyboard.press(' ');
  await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Video 3 of 6', { exact: true })).toBeVisible();
  await expect(page.getByTestId('progress')).toContainText('1 / 6 tagged');
});

test('a video takes a tag while it plays, and the tag shows at once', async () => {
  await page.goto(mixedHref);
  await page.reload();
  await showing('Photo 1', 6);
  await page.getByTestId('strip').getByRole('button', { name: 'Video 3', exact: true }).click();
  await showing('Video 3', 6);
  await page.getByRole('checkbox', { name: 'Next photo after tagging' }).uncheck();
  const video = page.locator('video');
  // Play with a click on the video, as a person does; Chromium's controls start it.
  await video.evaluate((v: HTMLVideoElement) => (v.muted = true));
  await video.click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
  await page.keyboard.press('l');
  await expect(page.getByRole('button', { name: 'Remove Bobcat from this video' })).toBeVisible();
  await expect(page.getByTestId('receipt')).toContainText('Bobcat on video 3');
  await page.getByRole('checkbox', { name: 'Next photo after tagging' }).check();
});

test('an upload of photos and videos is in time order, and the arrows step through each, videos included', async () => {
  const order = ['Photo 1', 'Photo 2', 'Video 3', 'Photo 4', 'Video 5', 'Photo 6'];
  const strip = page.getByTestId('strip').getByRole('button');
  expect((await strip.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).map((n) => n!.replace(', tagged', ''))).toEqual(order);
  await page.getByTestId('strip').getByRole('button', { name: /^Photo 1/ }).click();
  for (const name of order) {
    await showing(name, 6);
    await page.keyboard.press('ArrowRight');
  }
  await showing('Photo 6', 6);
});

test('full screen lasts from photo to photo, with a video on top of it, and ends where nothing on screen would leave it', async () => {
  await page.goto(photosHref);
  const photo = page.getByRole('region', { name: 'Photo' });
  const strip = page.getByTestId('strip');
  const header = page.getByRole('button', { name: 'Logout' });
  const full = () => page.evaluate(() => document.fullscreenElement?.tagName ?? null);
  await expect(photo).toHaveAttribute('data-shown', 'true');
  await expect(strip).toBeVisible();
  const before = (await photo.locator('> div').first().boundingBox())!;

  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect(page.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
  expect(await full()).toBe('HTML');
  await expect(header).toBeHidden();
  await expect(strip).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Species' })).toBeVisible();
  // The photo starts at the top of the screen and takes all of it beside the species but one row under it.
  const [frame, screen] = [(await photo.locator('> div').first().boundingBox())!, page.viewportSize()!];
  expect(frame.y).toBe(0);
  expect(frame.height).toBeGreaterThan(Math.max(before.height + 100, screen.height - 50));
  expect(frame.width).toBeGreaterThan(Math.max(before.width, screen.width - 345));
  await expect(page.getByTestId('progress')).toBeVisible();

  // A dialog opens over it, and the arrows and the grid keep it.
  await page.getByRole('button', { name: 'Keys', exact: true }).click();
  await page.getByRole('dialog', { name: 'Keys' }).getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('ArrowRight');
  await showing('Photo 2', 6);
  expect(await full()).toBe('HTML');
  await page.getByRole('button', { name: 'All photos' }).click();
  await page.getByRole('list', { name: 'All photos' }).getByRole('button', { name: /^Photo 1\b/ }).click();
  await showing('Photo 1', 6);
  expect(await full()).toBe('HTML');

  // So does another upload opened in place. Its video goes on top, and leaving that goes back to the page.
  await page.evaluate((hash) => void (location.hash = hash), mixedHref.slice(mixedHref.indexOf('#')));
  await page.getByRole('button', { name: 'All photos' }).click();
  await page.getByRole('list', { name: 'All photos' }).getByRole('button', { name: /^Video/ }).first().click();
  const player = photo.getByRole('group').filter({ has: page.locator('video') });
  await player.getByRole('button', { name: 'Full screen' }).click();
  await expect.poll(full).toBe('DIV');
  await player.getByRole('button', { name: 'Exit full screen' }).click();
  await expect.poll(full).toBe('HTML');

  // An upload that can't open, and the uploads list, have no button to leave it.
  const open = (hash: string) => page.evaluate((h) => void (location.hash = h), hash);
  await open('#card=gone_2026-01-01');
  await expect(page.getByText("These photos aren't here.")).toBeVisible();
  await expect(header).toBeVisible();
  expect(await full()).toBeNull();
  await open(photosHref.slice(photosHref.indexOf('#')));
  await page.getByRole('button', { name: 'Full screen' }).click();
  await expect(header).toBeHidden();
  await page.getByRole('link', { name: 'Back to uploads' }).first().click();
  await expect(header).toBeVisible();
  expect(await full()).toBeNull();
});
